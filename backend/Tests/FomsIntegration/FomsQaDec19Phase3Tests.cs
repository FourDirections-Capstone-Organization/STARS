using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Moq.Protected;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;
using Xunit;

namespace Backend.Tests.FomsIntegration;

/// <summary>
/// STARS ↔ FOMS QA Dec 19 — Phase 3 (Defects #97–#101): proof upload endpoint, live payment sync,
/// completed collection routes, authoritative client reconciliation and liquidation remarks forwarding.
/// </summary>
public class FomsQaDec19Phase3Tests : IDisposable
{
    private const string ArCooldownKey = "foms_ar_sync_cooldown";

    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    public FomsQaDec19Phase3Tests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsPhase3_{Guid.NewGuid()}")
            .Options;
        _db = new AppDbContext(options);
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    // ───────────────────────── helpers ─────────────────────────

    private FomsIntegrationService CreateService(HttpClient? client = null, IMemoryCache? cache = null)
    {
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName)).Returns(client ?? new HttpClient());
        return new FomsIntegrationService(
            _db, factory.Object, Options.Create(_settings),
            new Mock<INotificationService>().Object, new Mock<IAuditLogService>().Object,
            new Mock<ILogger<FomsIntegrationService>>().Object, cache);
    }

    private static HttpClient Client(Func<HttpRequestMessage, string> body, List<(string Url, string? Body)>? captured = null)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync((HttpRequestMessage req, CancellationToken _) =>
            {
                captured?.Add((req.RequestUri!.ToString(), req.Content?.ReadAsStringAsync().GetAwaiter().GetResult()));
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body(req), Encoding.UTF8, "application/json") };
            });
        return new HttpClient(handler.Object);
    }

    private static User NewUser(UserRole role, bool active = true) => new()
    {
        Id = Guid.NewGuid(),
        Email = $"{Guid.NewGuid():N}@test.local",
        PasswordHash = "hash",
        FirstName = "Test",
        LastName = role.ToString(),
        Username = $"u{Guid.NewGuid():N}"[..12],
        Role = role,
        EmploymentStatus = "Active",
        IsActive = active,
        IsDeactivated = !active
    };

    private static FormFile Pdf(string name = "proof.pdf", long? declaredLength = null)
    {
        var bytes = Encoding.ASCII.GetBytes("%PDF-1.4 test");
        return new FormFile(new MemoryStream(bytes), 0, declaredLength ?? bytes.Length, "file", name);
    }

    private (FomsIntegrationController Controller, Mock<IAttachmentService> Attachments) CreateController(Guid? userId)
    {
        var attachments = new Mock<IAttachmentService>();
        attachments
            .Setup(a => a.UploadAsync(It.IsAny<Guid>(), It.IsAny<IFormFile>(), It.IsAny<string?>(), It.IsAny<Guid>(), It.IsAny<string?>()))
            .ReturnsAsync((Guid taskId, IFormFile f, string? _, Guid uploader, string? _) =>
                ApiResponseDTO<TaskAttachmentResponseDTO>.Success(new TaskAttachmentResponseDTO
                {
                    Id = Guid.NewGuid(), TaskId = taskId, FileName = f.FileName, UploadedById = uploader
                }));

        var controller = new FomsIntegrationController(
            CreateService(), _db, Options.Create(_settings), attachments.Object);
        var http = new DefaultHttpContext();
        if (userId.HasValue)
        {
            http.User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
                new[] { new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, userId.Value.ToString()) }, "test"));
        }
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return (controller, attachments);
    }

    private async Task<Models.Task> SeedTaskAsync(Guid? creatorId = null, params Guid[] assignees)
    {
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = $"TK-{Guid.NewGuid():N}"[..10],
            Title = "[FOMS Endorsement] Phase 3",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedById = creatorId ?? Guid.NewGuid(),
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);
        foreach (var a in assignees)
            _db.TaskAssignments.Add(new TaskAssignment { TaskId = task.Id, AssignedUserId = a });
        await _db.SaveChangesAsync();
        return task;
    }

    private static string Json(object? value) =>
        JsonSerializer.Serialize(value, new JsonSerializerOptions(JsonSerializerDefaults.Web));

    // ───────────────────────── 3.1 upload-proof (Defects #97 / #101) ─────────────────────────

    [Fact]
    public async Task UploadProof_AssignedOperationalEmployee_GetsSignedUrl()
    {
        var courier = NewUser(UserRole.Courier);
        _db.Users.Add(courier);
        var task = await SeedTaskAsync(null, courier.Id);
        var (controller, attachments) = CreateController(courier.Id);

        var result = await controller.UploadProof(task.Id, Pdf());

        var ok = Assert.IsType<OkObjectResult>(result);
        var json = Json(ok.Value);
        Assert.Contains("\"attachmentId\"", json);
        Assert.Contains("\"signedUrl\"", json);
        Assert.Contains("/api/foms-integration/attachments/", json);
        Assert.Contains("sig=", json);
        attachments.Verify(a => a.UploadAsync(task.Id, It.IsAny<IFormFile>(), It.IsAny<string?>(), courier.Id, It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task UploadProof_CoordinatorNotAssigned_IsAllowed()
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync();
        var (controller, _) = CreateController(coordinator.Id);

        Assert.IsType<OkObjectResult>(await controller.UploadProof(task.Id, Pdf("scan.PNG")));
    }

    [Fact]
    public async Task UploadProof_TaskCreator_IsAllowed()
    {
        var creator = NewUser(UserRole.Encoder);
        _db.Users.Add(creator);
        var task = await SeedTaskAsync(creator.Id);
        var (controller, _) = CreateController(creator.Id);

        Assert.IsType<OkObjectResult>(await controller.UploadProof(task.Id, Pdf()));
    }

    [Fact]
    public async Task UploadProof_UnrelatedNonPrivilegedUser_Returns403_AndNeverUploads()
    {
        var stranger = NewUser(UserRole.Courier);
        _db.Users.Add(stranger);
        var task = await SeedTaskAsync(null, Guid.NewGuid());
        var (controller, attachments) = CreateController(stranger.Id);

        var result = await controller.UploadProof(task.Id, Pdf());

        Assert.Equal(403, Assert.IsType<ObjectResult>(result).StatusCode);
        attachments.Verify(a => a.UploadAsync(It.IsAny<Guid>(), It.IsAny<IFormFile>(), It.IsAny<string?>(), It.IsAny<Guid>(), It.IsAny<string?>()), Times.Never);
    }

    [Fact]
    public async Task UploadProof_DeactivatedAssignee_Returns403()
    {
        var gone = NewUser(UserRole.Coordinator, active: false);
        _db.Users.Add(gone);
        var task = await SeedTaskAsync(null, gone.Id);
        var (controller, _) = CreateController(gone.Id);

        Assert.Equal(403, Assert.IsType<ObjectResult>(await controller.UploadProof(task.Id, Pdf())).StatusCode);
    }

    [Theory]
    [InlineData("malware.exe")]
    [InlineData("script.sh")]
    [InlineData("noextension")]
    public async Task UploadProof_DisallowedExtension_ReturnsBadRequest(string fileName)
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync();
        var (controller, attachments) = CreateController(coordinator.Id);

        Assert.IsType<BadRequestObjectResult>(await controller.UploadProof(task.Id, Pdf(fileName)));
        attachments.Verify(a => a.UploadAsync(It.IsAny<Guid>(), It.IsAny<IFormFile>(), It.IsAny<string?>(), It.IsAny<Guid>(), It.IsAny<string?>()), Times.Never);
    }

    [Fact]
    public async Task UploadProof_FileOverTenMegabytes_ReturnsBadRequest()
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync();
        var (controller, _) = CreateController(coordinator.Id);

        Assert.IsType<BadRequestObjectResult>(await controller.UploadProof(task.Id, Pdf(declaredLength: 10L * 1024 * 1024 + 1)));
    }

    [Fact]
    public async Task UploadProof_MissingTask_Returns404_AndNoFile_Returns400()
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        await _db.SaveChangesAsync();
        var (controller, _) = CreateController(coordinator.Id);

        Assert.IsType<NotFoundObjectResult>(await controller.UploadProof(Guid.NewGuid(), Pdf()));
        Assert.IsType<BadRequestObjectResult>(await controller.UploadProof(Guid.NewGuid(), null));
    }

    // ───────────────────────── 3.2 live payments sync (Defect #98) ─────────────────────────

    [Fact]
    public async Task ProcessPaymentStatusWebhookAsync_InvalidatesArSyncCooldown()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        cache.Set(ArCooldownKey, true, TimeSpan.FromMinutes(5));
        var service = CreateService(cache: cache);

        var result = await service.ProcessPaymentStatusWebhookAsync(new FomsPaymentStatusDTO
        {
            ClientAccountId = "CLI-001",
            ClientName = "Acme",
            InvoiceNumber = "INV-P3-1",
            PaymentStatus = "Paid",
            CurrentStatus = "Paid",
            TotalAmount = 100m,
            AmountPaid = 100m,
            OutstandingBalance = 0m
        });

        Assert.True(result.IsSuccess);
        Assert.False(cache.TryGetValue(ArCooldownKey, out _));
    }

    [Fact]
    public async Task GetPaymentsAsync_Coordinator_SeesSyncedPayments_ButNotClientsAssignedToAnotherCoordinator()
    {
        var me = Guid.NewGuid();
        _db.FomsClientFinancialStatuses.AddRange(
            new FomsClientFinancialStatus { ClientAccountId = "CLI-FREE", ClientName = "Free", InvoiceNumber = "INV-FREE", CurrentStatus = "Unpaid" },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-MINE", ClientName = "Mine", InvoiceNumber = "INV-MINE", CurrentStatus = "Unpaid" },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-OTHER", ClientName = "Other", InvoiceNumber = "INV-OTHER", CurrentStatus = "Unpaid" });
        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-MINE", ClientName = "Mine", AssignedCoordinatorId = me },
            new FomsClientAccount { ClientAccountId = "CLI-OTHER", ClientName = "Other", AssignedCoordinatorId = Guid.NewGuid() });
        await _db.SaveChangesAsync();

        var coordinator = await CreateService().GetPaymentsAsync(me, UserRole.Coordinator, 1, 50, null, null);
        var manager = await CreateService().GetPaymentsAsync(Guid.NewGuid(), UserRole.Manager, 1, 50, null, null);

        Assert.True(coordinator.IsSuccess);
        Assert.Equal(new[] { "INV-FREE", "INV-MINE" }, coordinator.Data!.Items.Select(i => i.InvoiceNumber).OrderBy(x => x).ToArray());
        Assert.Equal(3, manager.Data!.Total);
    }

    [Fact]
    public async Task GetPaymentsAsync_ColdCooldown_PullsLiveArOnce_ThenHonoursCooldown()
    {
        var captured = new List<(string Url, string? Body)>();
        var client = Client(_ => """
            {"isSuccess":true,"data":[{"invoiceNumber":"INV-2026-0101","clientCode":"CLI-77","clientName":"Live Co",
              "invoiceAmount":500,"paidAmount":500,"outstandingBalance":0,"paymentStatus":"Paid","status":"Paid"}]}
            """, captured);
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = CreateService(client, cache);

        var first = await service.GetPaymentsAsync(Guid.NewGuid(), UserRole.Manager, 1, 20, null, null);
        var second = await service.GetPaymentsAsync(Guid.NewGuid(), UserRole.Manager, 1, 20, null, null);

        Assert.Equal("INV-2026-0101", Assert.Single(first.Data!.Items).InvoiceNumber);
        Assert.Single(second.Data!.Items);
        var call = Assert.Single(captured);
        Assert.EndsWith("/api/integration/stars/accounts-receivable", call.Url);
    }

    // ───────────────────────── 3.3 completed collection routes (Defect #99) ─────────────────────────

    [Fact]
    public async Task GetAllCollectionAlerts_CompletedRoute_ReturnsOutcomeFromTaskComment()
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync(coordinator.Id, coordinator.Id);
        task.Title = "[Collection Follow-up] INV-COLL-1";
        task.Status = Models.Enums.TaskStatus.Completed;
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            TaskId = task.Id, InvoiceNumber = "INV-COLL-1", ClientAccountId = "CLI-9", ClientName = "Collect Co", AmountDue = 900m
        });
        var now = DateTime.UtcNow;
        _db.TaskComments.AddRange(
            new TaskComment { TaskId = task.Id, AuthorId = coordinator.Id, CreatedAt = now.AddHours(-2),
                Content = "[Collection Outcome] Recorded outcome: No Answer. Action: Phone Call." },
            new TaskComment { TaskId = task.Id, AuthorId = coordinator.Id, CreatedAt = now,
                Content = "[Collection Outcome] Recorded outcome: Promised to Pay. Action: Client Contact. Promised settlement date: 2026-12-30. Notes: Client agreed. Will pay in full." });
        await _db.SaveChangesAsync();
        var (controller, _) = CreateController(coordinator.Id);

        var ok = Assert.IsType<OkObjectResult>(await controller.GetAllCollectionAlerts());

        using var doc = JsonDocument.Parse(Json(ok.Value));
        var item = doc.RootElement.GetProperty("data").EnumerateArray()
            .Single(e => e.GetProperty("starsTaskId").GetString() == task.Id.ToString());
        Assert.Equal("Completed", item.GetProperty("taskStatus").GetString());
        Assert.Equal("Promised to Pay", item.GetProperty("outcome").GetString());
        Assert.Equal("Client Contact", item.GetProperty("actionTaken").GetString());
        Assert.StartsWith("2026-12-30", item.GetProperty("promisedPaymentDate").GetString());
        Assert.Equal("Client agreed. Will pay in full.", item.GetProperty("outcomeNotes").GetString());
        Assert.NotEqual(JsonValueKind.Null, item.GetProperty("completedAt").ValueKind);
    }

    [Fact]
    public async Task GetAllCollectionAlerts_ActiveRoute_HasNoOutcomeAndNoCompletedAt()
    {
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync(coordinator.Id, coordinator.Id);
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            TaskId = task.Id, InvoiceNumber = "INV-COLL-2", ClientAccountId = "CLI-9", ClientName = "Collect Co", AmountDue = 10m
        });
        await _db.SaveChangesAsync();
        var (controller, _) = CreateController(coordinator.Id);

        var ok = Assert.IsType<OkObjectResult>(await controller.GetAllCollectionAlerts());

        using var doc = JsonDocument.Parse(Json(ok.Value));
        var item = doc.RootElement.GetProperty("data").EnumerateArray()
            .Single(e => e.GetProperty("starsTaskId").GetString() == task.Id.ToString());
        Assert.Equal(JsonValueKind.Null, item.GetProperty("outcome").ValueKind);
        Assert.Equal(JsonValueKind.Null, item.GetProperty("completedAt").ValueKind);
    }

    [Fact]
    public async Task CollectionSyncStatus_FailedSync_IsExposedWithTheSavedOutcome()
    {
        // Round 2, Defect #99: a stored failed FOMS sync is visible in the feed and in the per-task endpoint,
        // together with the saved outcome so the UI can resend it after a refresh.
        var coordinator = NewUser(UserRole.Coordinator);
        _db.Users.Add(coordinator);
        var task = await SeedTaskAsync(coordinator.Id, coordinator.Id);
        task.Title = "[Collection Follow-up] INV-COLL-3";
        task.Status = Models.Enums.TaskStatus.Completed;
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            TaskId = task.Id, InvoiceNumber = "INV-COLL-3", ClientAccountId = "CLI-9", ClientName = "Collect Co", AmountDue = 500m,
            FomsSyncStatus = "Failed", LastSyncError = "FOMS returned HTTP 503: down"
        });
        _db.TaskComments.Add(new TaskComment
        {
            TaskId = task.Id, AuthorId = coordinator.Id, CreatedAt = DateTime.UtcNow,
            Content = "[Collection Outcome] Recorded outcome: Settled. Action: Settlement Confirmed. Notes: Marked as settled in STARS."
        });
        await _db.SaveChangesAsync();
        var (controller, _) = CreateController(coordinator.Id);

        var feed = Assert.IsType<OkObjectResult>(await controller.GetAllCollectionAlerts());
        using (var doc = JsonDocument.Parse(Json(feed.Value)))
        {
            var item = doc.RootElement.GetProperty("data").EnumerateArray()
                .Single(e => e.GetProperty("starsTaskId").GetString() == task.Id.ToString());
            Assert.Equal("Failed", item.GetProperty("fomsSyncStatus").GetString());
            Assert.Equal("FOMS returned HTTP 503: down", item.GetProperty("lastSyncError").GetString());
        }

        var single = Assert.IsType<OkObjectResult>(await controller.GetCollectionSyncStatus(task.Id));
        using (var doc = JsonDocument.Parse(Json(single.Value)))
        {
            var data = doc.RootElement.GetProperty("data");
            Assert.Equal("Failed", data.GetProperty("fomsSyncStatus").GetString());
            Assert.Equal("FOMS returned HTTP 503: down", data.GetProperty("lastSyncError").GetString());
            Assert.Equal("Settled", data.GetProperty("outcome").GetString());
            Assert.Equal("Settlement Confirmed", data.GetProperty("actionTaken").GetString());
            Assert.Equal("Marked as settled in STARS.", data.GetProperty("outcomeNotes").GetString());
        }

        Assert.IsType<NotFoundObjectResult>(await controller.GetCollectionSyncStatus(Guid.NewGuid()));
    }

    // ───────────────────────── 3.4 client reconciliation (Defect #100) ─────────────────────────

    private static string ClientsPayload(int declaredCount, params string[] rows) =>
        $"{{\"isSuccess\":true,\"count\":{declaredCount},\"data\":[{string.Join(",", rows)}]}}";

    [Fact]
    public async Task GetClientAccountsAsync_FullPull_RemovesStaleAndPhantomClients_AndKeepsFomsStatusAndHandler()
    {
        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-A", ClientName = "Alpha (old name)", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "OLD-1", ClientName = "Superseded", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "[INTEGRATION-TEST]-1", ClientName = "Test Fixture", Status = "Active" });
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            ClientAccountId = "CLI-PHANTOM", ClientName = "Phantom AR Client", InvoiceNumber = "INV-PH", CurrentStatus = "Unpaid"
        });
        await _db.SaveChangesAsync();

        var client = Client(_ => ClientsPayload(2,
            """{"clientAccountId":"CLI-A","clientName":"Alpha","status":"Active","accountHandler":"EMP-100"}""",
            """{"clientAccountId":"CLI-B","clientName":"Beta","status":"Inactive","accountHandler":"Jane Handler"}"""));
        var service = CreateService(client);

        var result = await service.GetClientAccountsAsync(UserRole.Manager, Guid.NewGuid(), includeTestData: true, forceSync: true);

        Assert.True(result.IsSuccess);
        var ids = result.Data!.Select(c => c.ClientAccountId).OrderBy(x => x, StringComparer.Ordinal).ToArray();
        Assert.Equal(new[] { "CLI-A", "CLI-B" }, ids); // no OLD-1, no phantom, no test row absent from FOMS (QA Dec 21)
        var alpha = result.Data!.Single(c => c.ClientAccountId == "CLI-A");
        var beta = result.Data!.Single(c => c.ClientAccountId == "CLI-B");
        Assert.Equal("Alpha", alpha.ClientName);
        Assert.Equal("Active", alpha.Status);
        Assert.Equal("Inactive", beta.Status);
        Assert.Equal("Jane Handler", beta.AccountHandlerName);   // raw FOMS handler when no STARS user matches
        Assert.Equal("EMP-100", alpha.AccountHandlerName);
    }

    [Fact]
    public async Task GetClientAccountsAsync_IncompletePull_DoesNotDeleteAnything()
    {
        _db.FomsClientAccounts.Add(new FomsClientAccount { ClientAccountId = "CLI-KEEP", ClientName = "Keep", Status = "Active" });
        await _db.SaveChangesAsync();

        // FOMS says 5 clients but the body only carries 1 -> treat as partial, never reconcile.
        var client = Client(_ => ClientsPayload(5, """{"clientAccountId":"CLI-X","clientName":"X","status":"Active"}"""));
        var result = await CreateService(client).GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);

        Assert.Contains(result.Data!, c => c.ClientAccountId == "CLI-KEEP");
        Assert.Contains(result.Data!, c => c.ClientAccountId == "CLI-X");
    }

    [Fact]
    public async Task GetClientAccountsAsync_MalformedRow_SkipsReconcile()
    {
        _db.FomsClientAccounts.Add(new FomsClientAccount { ClientAccountId = "CLI-KEEP", ClientName = "Keep", Status = "Active" });
        await _db.SaveChangesAsync();

        var client = Client(_ => ClientsPayload(2,
            """{"clientAccountId":"CLI-X","clientName":"X","status":"Active"}""",
            """{"clientName":"No id"}"""));
        var result = await CreateService(client).GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);

        Assert.Contains(result.Data!, c => c.ClientAccountId == "CLI-KEEP");
    }

    [Fact]
    public async Task ProcessClientBatchSyncWebhookAsync_ReconcilesStaleClients_AndTestRowsAbsentFromFoms()
    {
        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-A", ClientName = "Alpha", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "OLD-1", ClientName = "Superseded", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "[INTEGRATION-TEST]-2", ClientName = "Fixture", Status = "Active" });
        await _db.SaveChangesAsync();

        var result = await CreateService().ProcessClientBatchSyncWebhookAsync(new FomsClientBatchSyncDTO
        {
            Clients = new()
            {
                new FomsClientSyncDTO { ClientAccountId = "cli-a", ClientName = "Alpha", Status = "Active", AccountHandler = "EMP-1" },
                new FomsClientSyncDTO { ClientAccountId = "CLI-C", ClientName = "Gamma", Status = "Inactive" }
            }
        });

        Assert.True(result.IsSuccess);
        Assert.Equal(2, result.Data);
        var stored = (await _db.FomsClientAccounts.AsNoTracking().Select(c => c.ClientAccountId).ToListAsync())
            .OrderBy(x => x, StringComparer.Ordinal).ToArray();
        // QA Dec 21 (Defect #100): test rows FOMS does not send are not FOMS clients either, so they go too.
        Assert.Equal(new[] { "CLI-A", "CLI-C" }, stored);
        Assert.Equal("Inactive", (await _db.FomsClientAccounts.AsNoTracking().SingleAsync(c => c.ClientAccountId == "CLI-C")).Status);
    }

    [Fact]
    public async Task GetClientAccountByIdAsync_Coordinator_CanOpenUnassignedSynchronizedClient()
    {
        _db.FomsClientAccounts.Add(new FomsClientAccount { ClientAccountId = "CLI-U", ClientName = "Unassigned Co", AccountHandlerEmployeeNumber = "EMP-7" });
        await _db.SaveChangesAsync();

        var result = await CreateService().GetClientAccountByIdAsync("cli-u", UserRole.Coordinator, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Equal("EMP-7", result.Data!.AccountHandlerName);
    }

    // ───────────────────────── 3.5 liquidation remarks (Defect #101) ─────────────────────────

    private async Task<(Models.Task Task, TaskFomsLiquidationDetail Detail)> SeedLiquidationAsync(string? resolutionRemarks)
    {
        var task = await SeedTaskAsync();
        task.Status = Models.Enums.TaskStatus.DonePendingReview;
        var detail = new TaskFomsLiquidationDetail
        {
            TaskId = task.Id,
            RequestId = "LIQ-P3-1",
            LiquidationId = 42,
            Requester = "Juan",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing receipt",
            CorrectedReceiptsUrl = "https://stars.test/api/foms-integration/attachments/x/receipt.pdf?sig=abc",
            ResolutionRemarks = resolutionRemarks,
            CorrectionStatus = "Corrected",
            FomsSyncStatus = "Pending"
        };
        _db.TaskFomsLiquidationDetails.Add(detail);
        await _db.SaveChangesAsync();
        return (task, detail);
    }

    private static string CallbackRemarks(List<(string Url, string? Body)> captured)
    {
        var call = Assert.Single(captured);
        using var doc = JsonDocument.Parse(call.Body!);
        return doc.RootElement.GetProperty("remarks").GetString()!;
    }

    [Fact]
    public async Task Callback_ForwardsResolutionRemarksFromExplicitSubmission_UsingEitherFieldName()
    {
        var (task, _) = await SeedLiquidationAsync(null);
        var captured = new List<(string Url, string? Body)>();
        var service = CreateService(Client(_ => """{"isSuccess":true}""", captured));

        var result = await service.SendLiquidationCorrectionCallbackAsync(task.Id, Guid.NewGuid(),
            new SubmitLiquidationCorrectionDTO { ResolutionRemarks = "  Re-issued OR no. 4411 with correct TIN  " });

        Assert.True(result.IsSuccess);
        Assert.Equal("Re-issued OR no. 4411 with correct TIN", CallbackRemarks(captured));
    }

    [Fact]
    public async Task Callback_WithoutResolutionRemarks_UsesLatestUserTaskComment_NotBoilerplate()
    {
        var (task, _) = await SeedLiquidationAsync(null);
        var author = Guid.NewGuid();
        var now = DateTime.UtcNow;
        _db.TaskComments.AddRange(
            new TaskComment { TaskId = task.Id, AuthorId = author, CreatedAt = now.AddMinutes(-30), Content = "Older note" },
            new TaskComment { TaskId = task.Id, AuthorId = author, CreatedAt = now.AddMinutes(-10), Content = "Receipts re-scanned and signed by the requester." },
            new TaskComment { TaskId = task.Id, AuthorId = author, CreatedAt = now, Content = "[Liquidation Correction Submitted] Corrected receipts attached: x." });
        await _db.SaveChangesAsync();
        var captured = new List<(string Url, string? Body)>();

        var result = await CreateService(Client(_ => """{"isSuccess":true}""", captured))
            .SendLiquidationCorrectionCallbackAsync(task.Id, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Equal("Receipts re-scanned and signed by the requester.", CallbackRemarks(captured));
    }

    [Fact]
    public async Task Callback_StoredResolutionRemarks_WinOverComments()
    {
        var (task, _) = await SeedLiquidationAsync("Stored resolution remarks");
        _db.TaskComments.Add(new TaskComment { TaskId = task.Id, AuthorId = Guid.NewGuid(), Content = "A comment" });
        await _db.SaveChangesAsync();
        var captured = new List<(string Url, string? Body)>();

        await CreateService(Client(_ => """{"isSuccess":true}""", captured))
            .SendLiquidationCorrectionCallbackAsync(task.Id, Guid.NewGuid());

        Assert.Equal("Stored resolution remarks", CallbackRemarks(captured));
    }

    [Fact]
    public async Task Callback_NoRemarksAndNoComments_FallsBackToGenericText()
    {
        var (task, _) = await SeedLiquidationAsync(null);
        var captured = new List<(string Url, string? Body)>();

        await CreateService(Client(_ => """{"isSuccess":true}""", captured))
            .SendLiquidationCorrectionCallbackAsync(task.Id, Guid.NewGuid());

        Assert.StartsWith("Liquidation correction verified and completed in STARS by", CallbackRemarks(captured));
    }

    [Fact]
    public async Task SubmitLiquidationCorrectionAsync_AcceptsResolutionRemarksAlias()
    {
        var task = await SeedTaskAsync();
        task.Status = Models.Enums.TaskStatus.InProgress;
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            TaskId = task.Id, RequestId = "LIQ-P3-2", Requester = "Ana", CorrectionReason = "Late"
        });
        await _db.SaveChangesAsync();

        var result = await CreateService().SubmitLiquidationCorrectionAsync(task.Id,
            new SubmitLiquidationCorrectionDTO { CorrectedReceiptsUrl = "https://stars.test/r.pdf", ResolutionRemarks = "Fixed the OR number" },
            Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Equal("Fixed the OR number", result.Data!.ResolutionRemarks);
        Assert.Contains(await _db.TaskComments.AsNoTracking().Where(c => c.TaskId == task.Id).Select(c => c.Content).ToListAsync(),
            c => c.Contains("Remarks: Fixed the OR number"));
    }
}
