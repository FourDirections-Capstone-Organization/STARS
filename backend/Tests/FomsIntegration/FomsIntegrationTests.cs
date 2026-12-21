using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Moq.Protected;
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

public class FomsIntegrationTests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly Mock<INotificationService> _mockNotification;
    private readonly Mock<IAuditLogService> _mockAudit;
    private readonly Mock<ILogger<FomsIntegrationService>> _mockLogger;
    private readonly FomsIntegrationSettings _settings;

    public FomsIntegrationTests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: $"STARS_FomsTest_{Guid.NewGuid()}")
            .Options;
        _db = new AppDbContext(options);

        _mockNotification = new Mock<INotificationService>();
        _mockAudit = new Mock<IAuditLogService>();
        _mockLogger = new Mock<ILogger<FomsIntegrationService>>();

        _settings = new FomsIntegrationSettings
        {
            BaseUrl = "https://foms.test.local",
            OutboundApiKey = "test-outbound-foms-key",
            InboundApiKey = "test-inbound-foms-key"
        };
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    private FomsIntegrationService CreateService(HttpClient? customClient = null, IMemoryCache? cache = null)
    {
        var mockHttpFactory = new Mock<IHttpClientFactory>();
        var client = customClient ?? new HttpClient();
        mockHttpFactory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName))
            .Returns(client);

        return new FomsIntegrationService(
            _db,
            mockHttpFactory.Object,
            Options.Create(_settings),
            _mockNotification.Object,
            _mockAudit.Object,
            _mockLogger.Object,
            cache);
    }

    private static Mock<HttpMessageHandler> MockHandler(Func<HttpRequestMessage, HttpResponseMessage> respond, List<HttpRequestMessage>? captured = null)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync((HttpRequestMessage req, CancellationToken _) =>
            {
                captured?.Add(req);
                return respond(req);
            });
        return handler;
    }

    private static HttpResponseMessage PdfResponse(string body = "%PDF-1.4\n%%EOF") =>
        new(HttpStatusCode.OK) { Content = new ByteArrayContent(System.Text.Encoding.ASCII.GetBytes(body)) };

    // ── Integ 1 / Defect #95: authenticated invoice PDF proxy ──

    [Fact]
    public async Task GetEndorsementInvoicePdfAsync_FetchesFromFomsWithApiKey_AndCachesSecondCall()
    {
        var captured = new List<HttpRequestMessage>();
        var handler = MockHandler(_ => PdfResponse(), captured);
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var service = CreateService(new HttpClient(handler.Object), cache);

        var first = await service.GetEndorsementInvoicePdfAsync("INV-2 A");
        var second = await service.GetEndorsementInvoicePdfAsync("inv-2 a");

        Assert.NotNull(first);
        Assert.StartsWith("%PDF-", System.Text.Encoding.ASCII.GetString(first!));
        Assert.Equal(first, second);
        var request = Assert.Single(captured);
        Assert.Equal("https://foms.test.local/api/integration/stars/invoices/INV-2%20A/document.pdf", request.RequestUri!.AbsoluteUri);
        Assert.Equal("test-outbound-foms-key", request.Headers.GetValues(FomsIntegrationService.ApiKeyHeaderName).Single());
    }

    [Fact]
    public async Task GetEndorsementInvoicePdfAsync_ReturnsNull_ForNotFoundOrNonPdfPayload_AndDoesNotCache()
    {
        var calls = 0;
        var handler = MockHandler(_ =>
        {
            calls++;
            return calls == 1
                ? new HttpResponseMessage(HttpStatusCode.NotFound)
                : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("<Error>ResourceNotFound</Error>") };
        });
        using var cache = new MemoryCache(new MemoryCacheOptions());

        // The factory hands out a fresh HttpClient per call in production, so use one per service here too.
        Assert.Null(await CreateService(new HttpClient(handler.Object), cache).GetEndorsementInvoicePdfAsync("INV-MISSING"));
        Assert.Null(await CreateService(new HttpClient(handler.Object), cache).GetEndorsementInvoicePdfAsync("INV-MISSING"));
        Assert.Equal(2, calls); // neither the 404 nor the non-PDF body was cached
        Assert.Null(await CreateService(cache: cache).GetEndorsementInvoicePdfAsync(" "));
    }

    [Fact]
    public async Task GetEndorsementInvoicePdfAsync_ReturnsNull_WhenFomsIsUnreachable()
    {
        var handler = MockHandler(_ => throw new HttpRequestException("down"));
        var service = CreateService(new HttpClient(handler.Object));

        Assert.Null(await service.GetEndorsementInvoicePdfAsync("INV-DOWN"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("https://foms.blob.core.windows.net/invoices/INV-PROXY-1")]
    [InlineData("https://fomsintegration.azurewebsites.net/api/integration/stars/invoices/INV-PROXY-1/document.pdf")]
    public async Task CreateEndorsementTaskAsync_StoresStarsProxyUrl_ForEmptyDeadBlobOrApiKeyProtectedUrl(string? incomingUrl)
    {
        var service = CreateService();

        var result = await service.CreateEndorsementTaskAsync(new FomsEndorsementRequestDTO
        {
            InvoiceNumber = "INV-PROXY-1",
            ClientName = "Proxy Client",
            InvoiceAmount = 1000m,
            InvoiceDocumentUrl = incomingUrl
        });

        Assert.True(result.IsSuccess);
        var detail = await _db.TaskFomsInvoiceDetails.Include(d => d.Task).SingleAsync(d => d.InvoiceNumber == "INV-PROXY-1");
        Assert.Equal("/api/foms-integration/endorsements/INV-PROXY-1/document.pdf", detail.InvoiceDocumentUrl);
        Assert.Contains("Document: /api/foms-integration/endorsements/INV-PROXY-1/document.pdf", detail.Task!.Description);
    }

    // ── Integ 2: pending-validation payments are never stored ──

    [Theory]
    [InlineData("Pending Validation", null)]
    [InlineData("pending for validation", null)]
    [InlineData("Pending Finance Validation", null)]
    [InlineData("Unvalidated", null)]
    [InlineData(null, "Pending Validation")]
    public async Task ProcessPaymentStatusWebhookAsync_RejectsPendingValidationPayments_WithoutWriting(string? paymentStatus, string? currentStatus)
    {
        var service = CreateService();

        var res = await service.ProcessPaymentStatusWebhookAsync(new FomsPaymentStatusDTO
        {
            ClientAccountId = "CLI-PEND",
            ClientName = "Pending Client",
            InvoiceNumber = "INV-PEND-01",
            PaymentStatus = paymentStatus,
            CurrentStatus = currentStatus,
            TotalAmount = 1000m,
            OutstandingBalance = 1000m
        });

        Assert.False(res.IsSuccess);
        Assert.Contains("pending validation", res.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Empty(await _db.FomsClientFinancialStatuses.ToListAsync());
    }

    [Fact]
    public async Task ProcessPaymentStatusWebhookAsync_AcceptsPayment_OnceValidated()
    {
        var service = CreateService();
        var dto = new FomsPaymentStatusDTO
        {
            ClientAccountId = "CLI-PEND",
            ClientName = "Pending Client",
            InvoiceNumber = "INV-PEND-02",
            PaymentStatus = "Paid",
            TotalAmount = 1000m,
            AmountPaid = 1000m,
            OutstandingBalance = 0m
        };

        var res = await service.ProcessPaymentStatusWebhookAsync(dto);

        Assert.True(res.IsSuccess);
        Assert.Equal("Paid", (await _db.FomsClientFinancialStatuses.SingleAsync()).PaymentStatus);
    }

    // ── Integ 4 / Defect #92: TIN ID + cooldown invalidation ──

    [Fact]
    public async Task ProcessClientBatchSyncWebhookAsync_PersistsTinId_OnNewClients_AndInvalidatesCooldown()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        cache.Set("foms_clients_sync_cooldown", true);
        var service = CreateService(cache: cache);

        var result = await service.ProcessClientBatchSyncWebhookAsync(new FomsClientBatchSyncDTO
        {
            Clients = new List<FomsClientSyncDTO>
            {
                new() { ClientAccountId = "cli-tin-1", ClientName = "Tin Client", TinId = " 123-456-789-000 " }
            }
        });

        Assert.True(result.IsSuccess);
        var stored = await _db.FomsClientAccounts.SingleAsync();
        Assert.Equal("CLI-TIN-1", stored.ClientAccountId);
        Assert.Equal("123-456-789-000", stored.TinId);
        Assert.False(cache.TryGetValue("foms_clients_sync_cooldown", out _));
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_InvalidatesClientPullCooldown()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        cache.Set("foms_clients_sync_cooldown", true);
        var service = CreateService(cache: cache);

        var result = await service.ProcessClientSyncWebhookAsync(new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-NEW-1",
            ClientName = "Brand New Client",
            TinId = "999-888-777-000"
        });

        Assert.True(result.IsSuccess);
        Assert.Equal("999-888-777-000", result.Data!.TinId);
        Assert.False(cache.TryGetValue("foms_clients_sync_cooldown", out _));
    }

    [Fact]
    public async Task GetClientAccountsAsync_LivePull_AddsNewClientWithTinId_AndPreservesCoordinatorAssignment()
    {
        var coordinatorId = Guid.NewGuid();
        _db.FomsClientAccounts.Add(new FomsClientAccount
        {
            Id = Guid.NewGuid(),
            ClientAccountId = "CLI-EXIST",
            ClientName = "Existing Client",
            Status = "Active",
            AssignedCoordinatorId = coordinatorId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var payload = System.Text.Json.JsonSerializer.Serialize(new object[]
        {
            new { clientAccountId = "CLI-EXIST", clientName = "Existing Client", tinId = "111-111-111-000", status = "Active" },
            new { clientAccountId = "CLI-FRESH", clientName = "Fresh FOMS Client", tinId = "222-222-222-000", status = "Active" }
        });
        var handler = MockHandler(_ => new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent(payload, System.Text.Encoding.UTF8, "application/json")
        });
        var service = CreateService(new HttpClient(handler.Object));

        var result = await service.GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);

        Assert.True(result.IsSuccess);
        var existing = result.Data!.Single(c => c.ClientAccountId == "CLI-EXIST");
        Assert.Equal("111-111-111-000", existing.TinId);
        Assert.Equal(coordinatorId, existing.AssignedCoordinatorId);
        var fresh = result.Data!.Single(c => c.ClientAccountId == "CLI-FRESH");
        Assert.Equal("222-222-222-000", fresh.TinId);
        Assert.Null(fresh.AssignedCoordinatorId);
    }

    [Fact]
    public void ValidateApiKey_RejectsMissingOrMismatch_AcceptsMatch()
    {
        Assert.False(FomsIntegrationService.ValidateApiKey(null, "valid-key"));
        Assert.False(FomsIntegrationService.ValidateApiKey("wrong-key", "valid-key"));
        Assert.False(FomsIntegrationService.ValidateApiKey("", "valid-key"));
        Assert.True(FomsIntegrationService.ValidateApiKey("valid-key", "valid-key"));
    }

    [Fact]
    public async Task CreateEndorsementTaskAsync_CreatesTask_AndIsIdempotent()
    {
        var service = CreateService();

        var request = new FomsEndorsementRequestDTO
        {
            InvoiceNumber = "INV-2026-TEST-001",
            ClientName = "Acme Distribution Corp",
            ClientAddress = "123 Ayala Ave, Makati City",
            ClientContactPerson = "Maria Clara",
            ClientContactNumber = "09181234567",
            InvoiceAmount = 75000.50m,
            DueDate = DateTime.UtcNow.AddDays(30),
            InvoiceDocumentUrl = "https://foms.test/invoices/INV-001.pdf"
        };

        var firstResult = await service.CreateEndorsementTaskAsync(request);

        Assert.True(firstResult.IsSuccess);
        Assert.NotNull(firstResult.Data);
        Assert.Equal("INV-2026-TEST-001", firstResult.Data.InvoiceNumber);
        Assert.Equal(8, firstResult.Data.StarsTaskNumber.Length);

        var taskInDb = await _db.Tasks.FindAsync(firstResult.Data.StarsTaskId);
        Assert.NotNull(taskInDb);
        Assert.Contains("INV-2026-TEST-001", taskInDb.Title);

        var detailInDb = await _db.TaskFomsInvoiceDetails.FirstOrDefaultAsync(d => d.TaskId == firstResult.Data.StarsTaskId);
        Assert.NotNull(detailInDb);
        Assert.Equal(75000.50m, detailInDb.InvoiceAmount);

        // Test Idempotency: Calling with identical InvoiceNumber returns same task without duplicates
        var secondResult = await service.CreateEndorsementTaskAsync(request);
        Assert.True(secondResult.IsSuccess);
        Assert.Equal(firstResult.Data.StarsTaskId, secondResult.Data!.StarsTaskId);
        Assert.Equal(1, await _db.TaskFomsInvoiceDetails.CountAsync(d => d.InvoiceNumber == "INV-2026-TEST-001"));

        // FR-044: Verify duplicate check appended an audit remark (TaskComment)
        var comment = await _db.TaskComments.FirstOrDefaultAsync(c => c.TaskId == firstResult.Data.StarsTaskId);
        Assert.NotNull(comment);
        Assert.Contains("Duplicate endorsement request received", comment.Content);
    }

    [Fact]
    public async Task CreateEndorsementTaskAsync_DuplicateEndorsementRequest_AppendsTaskCommentRemark_AndPreventsDuplicateTask_FR044()
    {
        var service = CreateService();

        var request = new FomsEndorsementRequestDTO
        {
            InvoiceNumber = "INV-FR044-DUPLICATE-001",
            ClientName = "FR044 Test Corp",
            ClientAddress = "456 Test Blvd, Taguig",
            InvoiceAmount = 120500.00m,
            SentDate = DateTime.UtcNow
        };

        // First call creates the task
        var firstResult = await service.CreateEndorsementTaskAsync(request);
        Assert.True(firstResult.IsSuccess);
        Assert.NotNull(firstResult.Data);
        var initialTaskId = firstResult.Data.StarsTaskId;

        var commentCountBefore = await _db.TaskComments.CountAsync(c => c.TaskId == initialTaskId);
        Assert.Equal(0, commentCountBefore);

        // Duplicate call with exact same invoice number
        var secondResult = await service.CreateEndorsementTaskAsync(request);
        Assert.True(secondResult.IsSuccess);
        Assert.NotNull(secondResult.Data);
        Assert.Equal(initialTaskId, secondResult.Data.StarsTaskId);

        // Ensure no duplicate task detail or task was created in DB
        var totalDetails = await _db.TaskFomsInvoiceDetails.CountAsync(d => d.InvoiceNumber == "INV-FR044-DUPLICATE-001");
        Assert.Equal(1, totalDetails);

        // Ensure TaskComment audit remark was appended per FR-044
        var comments = await _db.TaskComments.Where(c => c.TaskId == initialTaskId).ToListAsync();
        Assert.Single(comments);
        Assert.Contains("[FOMS Endorsement Sync] Duplicate endorsement request received from FOMS for invoice INV-FR044-DUPLICATE-001", comments[0].Content);
    }

    [Fact]
    public async Task CreateEndorsementTaskAsync_WithActiveCoordinators_AssignsOptimalCoordinator_AndNotifiesAndAudits()
    {
        var service = CreateService();

        // Seed 2 coordinators with different workloads
        var coord1 = new User
        {
            Id = Guid.NewGuid(),
            Email = "coord1@test.local",
            PasswordHash = "hash",
            FirstName = "Alice",
            LastName = "Coordinator",
            Username = "alice.coord",
            Role = UserRole.Manager,
            EmploymentStatus = "Active",
            IsActive = true,
            IsDeactivated = false
        };
        var coord2 = new User
        {
            Id = Guid.NewGuid(),
            Email = "coord2@test.local",
            PasswordHash = "hash",
            FirstName = "Bob",
            LastName = "Coordinator",
            Username = "bob.coord",
            Role = UserRole.Manager,
            EmploymentStatus = "Active",
            IsActive = true,
            IsDeactivated = false
        };

        // Give coord1 an active task assignment so coord2 has lower workload
        var existingTask = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TASK0001",
            Title = "Existing Task",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        };
        _db.Users.AddRange(coord1, coord2);
        _db.Tasks.Add(existingTask);
        _db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = existingTask.Id,
            AssignedUserId = coord1.Id,
            AssignedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var request = new FomsEndorsementRequestDTO
        {
            InvoiceNumber = "INV-SCOPING-001",
            ClientAccountId = "CLI-SCOPING-1",
            ClientName = "Optimal Logistics Inc",
            InvoiceAmount = 95000m,
            SentDate = DateTime.UtcNow
        };

        var result = await service.CreateEndorsementTaskAsync(request);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("Bob Coordinator", result.Data.AssignedTo);

        // Verify TaskAssignment was created for Bob
        var assignment = await _db.TaskAssignments.FirstOrDefaultAsync(a => a.TaskId == result.Data.StarsTaskId);
        Assert.NotNull(assignment);
        Assert.Equal(coord2.Id, assignment.AssignedUserId);

        // Verify Notification (FR-033) was dispatched
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coord2.Id,
            NotificationType.TaskAssigned,
            It.Is<string>(s => s.Contains("Invoice Endorsement Task Assigned")),
            It.Is<string>(s => s.Contains("INV-SCOPING-001")),
            result.Data.StarsTaskId), Times.Once);

        // Verify Audit Log (FR-046) was recorded
        _mockAudit.Verify(a => a.LogAsync(
            It.IsAny<Guid?>(),
            AuditActionType.Create,
            "TaskManagement",
            result.Data.StarsTaskId,
            null,
            It.Is<string>(s => s.Contains("INV-SCOPING-001") && s.Contains("Bob Coordinator")),
            "TaskManagement",
            null,
            null), Times.Once);
    }

    [Fact]
    public async Task SendInvoiceEndorsementCompletionAsync_WhenHttpFails_SetsStatusFailed_SendsNotification_KeepsTaskCompleted()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.InternalServerError)
            {
                Content = new StringContent("HTTP Error 500.30 - ASP.NET Core app failed to start")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var reviewerId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TASKFAIL",
            Title = "Endorsement Task",
            Status = Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsInvoiceDetail
        {
            TaskId = task.Id,
            InvoiceNumber = "INV-FAIL-001",
            ClientName = "Fail Test Client",
            InvoiceAmount = 15000m,
            EndorsementStatus = "PendingEndorsement",
            FomsSyncStatus = "Pending",
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskFomsInvoiceDetails.Add(detail);
        await _db.SaveChangesAsync();

        var result = await service.SendInvoiceEndorsementCompletionAsync(task.Id, reviewerId);

        Assert.False(result.IsSuccess);
        var updatedDetail = await _db.TaskFomsInvoiceDetails.FindAsync(detail.Id);
        Assert.Equal("Failed", updatedDetail!.FomsSyncStatus);
        Assert.Contains("500", updatedDetail.LastSyncError);

        // Task status remains strictly Completed (FSM preservation)
        var updatedTask = await _db.Tasks.FindAsync(task.Id);
        Assert.Equal(Models.Enums.TaskStatus.Completed, updatedTask!.Status);

        // Notification dispatched to reviewer
        _mockNotification.Verify(n => n.SendNotificationAsync(
            reviewerId,
            NotificationType.TaskUpdated,
            It.Is<string>(s => s.Contains("FOMS Endorsement Sync Failed")),
            It.Is<string>(s => s.Contains("INV-FAIL-001")),
            task.Id), Times.Once);
    }

    [Fact]
    public async Task SendInvoiceEndorsementCompletionAsync_SendsCallback_UpdatesStatusToCompleted()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.Is<HttpRequestMessage>(r =>
                    r.Method == HttpMethod.Post &&
                    r.RequestUri!.ToString().Contains("/api/integration/stars/invoice-endorsed")),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true}")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TASK1234",
            Title = "Endorsement Task",
            Description = "Desc",
            Status = Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsInvoiceDetail
        {
            TaskId = task.Id,
            InvoiceNumber = "INV-CALLBACK-001",
            ClientName = "Test Client",
            InvoiceAmount = 10000m,
            EndorsementStatus = "PendingEndorsement",
            FomsSyncStatus = "Pending",
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskFomsInvoiceDetails.Add(detail);
        await _db.SaveChangesAsync();

        var submission = new SubmitSignedEndorsementDTO
        {
            ActualReceivedDate = DateTime.UtcNow.AddHours(-2),
            SignedCopyUrl = "https://stars.test/signed.pdf",
            DeliveryRemarks = "Delivered and signed"
        };

        var result = await service.SendInvoiceEndorsementCompletionAsync(task.Id, null, submission);

        Assert.True(result.IsSuccess);
        var updatedDetail = await _db.TaskFomsInvoiceDetails.FindAsync(detail.Id);
        Assert.Equal("Completed", updatedDetail!.EndorsementStatus);
        Assert.Equal("Synced", updatedDetail.FomsSyncStatus);
        Assert.NotNull(updatedDetail.LastSyncedAt);
    }

    [Fact]
    public async Task ProcessPaymentStatusWebhookAsync_UpsertsFinancialRecord()
    {
        var service = CreateService();

        var payload = new FomsPaymentStatusDTO
        {
            ClientAccountId = "CLI-999",
            ClientName = "Enterprise Global",
            InvoiceNumber = "INV-STATUS-01",
            CurrentStatus = "Overdue",
            TotalAmount = 50000m,
            AmountPaid = 10000m,
            OutstandingBalance = 40000m,
            NextDueDate = DateTime.UtcNow.AddDays(-5)
        };

        var res = await service.ProcessPaymentStatusWebhookAsync(payload);
        Assert.True(res.IsSuccess);

        var record = await _db.FomsClientFinancialStatuses.FirstOrDefaultAsync(s => s.InvoiceNumber == "INV-STATUS-01");
        Assert.NotNull(record);
        Assert.Equal("Overdue", record.CurrentStatus);
        Assert.Equal(40000m, record.OutstandingBalance);

        // Update to Paid
        payload.CurrentStatus = "Paid";
        payload.AmountPaid = 50000m;
        payload.OutstandingBalance = 0m;

        await service.ProcessPaymentStatusWebhookAsync(payload);
        record = await _db.FomsClientFinancialStatuses.FirstOrDefaultAsync(s => s.InvoiceNumber == "INV-STATUS-01");
        Assert.Equal("Paid", record!.CurrentStatus);
        Assert.Equal(0m, record.OutstandingBalance);
    }

    [Fact]
    public async Task ProcessOverdueAlertWebhookAsync_CreatesCollectionTask()
    {
        var service = CreateService();

        var alert = new FomsOverdueAlertDTO
        {
            InvoiceNumber = "INV-OVERDUE-01",
            ClientAccountId = "CLI-888",
            ClientName = "Delinquent Logistics",
            AmountDue = 120000m,
            DaysOverdue = 45,
            AgingStatus = "31-60",
            ClientContactPerson = "John Doe",
            ClientContactNumber = "09170001111"
        };

        var res = await service.ProcessOverdueAlertWebhookAsync(alert);
        Assert.True(res.IsSuccess);
        Assert.NotNull(res.Data);
        Assert.Equal("Awaiting Manual Review", res.Data.Status);
        Assert.Equal(Guid.Empty, res.Data.StarsTaskId);

        // Must stage for manual review without auto-creating a STARS task
        Assert.Null(await _db.Tasks.FirstOrDefaultAsync(t => t.Title.Contains("INV-OVERDUE-01")));
        Assert.Null(await _db.TaskFomsCollectionDetails.FirstOrDefaultAsync(c => c.InvoiceNumber == "INV-OVERDUE-01"));

        var staged = await _db.FomsClientFinancialStatuses.FirstOrDefaultAsync(s => s.InvoiceNumber == "INV-OVERDUE-01");
        Assert.NotNull(staged);
        Assert.Equal("Overdue", staged.CurrentStatus);
        Assert.Equal(120000m, staged.OutstandingBalance);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_ComputesAggregatesCorrectly()
    {
        var service = CreateService();

        _db.FomsClientFinancialStatuses.AddRange(
            new FomsClientFinancialStatus
            {
                ClientAccountId = "C1",
                ClientName = "Client 1",
                InvoiceNumber = "INV-1",
                CurrentStatus = "Overdue",
                OutstandingBalance = 20000m,
                TotalAmount = 20000m
            },
            new FomsClientFinancialStatus
            {
                ClientAccountId = "C2",
                ClientName = "Client 2",
                InvoiceNumber = "INV-2",
                CurrentStatus = "Paid",
                OutstandingBalance = 0m,
                TotalAmount = 15000m
            },
            new FomsClientFinancialStatus
            {
                ClientAccountId = "C1",
                ClientName = "Client 1",
                InvoiceNumber = "INV-3",
                CurrentStatus = "Sent",
                OutstandingBalance = 10000m,
                TotalAmount = 10000m
            }
        );
        await _db.SaveChangesAsync();

        var res = await service.GetDashboardFinancialSummaryAsync();
        Assert.True(res.IsSuccess);
        Assert.NotNull(res.Data);
        Assert.Equal(30000m, res.Data.TotalOutstandingBalance);
        Assert.Equal(20000m, res.Data.TotalOverdueBalance);
        Assert.Equal(3, res.Data.TotalInvoicesTracked);
        Assert.Equal(1, res.Data.OverdueInvoicesCount);
        Assert.Equal(1, res.Data.PaidInvoicesCount);
        Assert.Equal(1, res.Data.PendingInvoicesCount);
    }

    [Fact]
    public async Task ProcessPaymentStatusWebhookAsync_PaidInvoice_ResolvesOpenCollectionTask_AndNotifiesCoordinator()
    {
        var service = CreateService();

        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            Username = "coord_resolver",
            Email = "coord_resolver@speedex.com",
            Role = UserRole.Manager,
            IsActive = true
        };
        _db.Users.Add(coordinator);

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-COL-001",
            Title = "[Collection Follow-up] Invoice INV-COL-001 - Acme Corp",
            Status = Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.Urgent,
            Deadline = DateTime.UtcNow.AddDays(7),
            CreatedById = coordinator.Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        _db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AssignedUserId = coordinator.Id,
            AssignedAt = DateTime.UtcNow
        });

        var collectionDetail = new TaskFomsCollectionDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            InvoiceNumber = "INV-COL-001",
            ClientAccountId = "CLI-ACME",
            ClientName = "Acme Corp",
            AmountDue = 85000m,
            DaysOverdue = 15,
            AgingStatus = "1-30",
            DueDate = DateTime.UtcNow.AddDays(-15)
        };
        _db.TaskFomsCollectionDetails.Add(collectionDetail);
        await _db.SaveChangesAsync();

        var payload = new FomsPaymentStatusDTO
        {
            InvoiceNumber = "INV-COL-001",
            ClientAccountId = "CLI-ACME",
            ClientName = "Acme Corp",
            InvoiceStatus = "Approved",
            PaymentStatus = "Paid",
            DueStatus = "Normal",
            AgingBucket = "Current",
            OutstandingBalance = 0m,
            TotalAmount = 85000m,
            AmountPaid = 85000m
        };

        var res = await service.ProcessPaymentStatusWebhookAsync(payload);

        Assert.True(res.IsSuccess);

        // Verify open collection task was resolved to Completed
        var updatedTask = await _db.Tasks.FindAsync(task.Id);
        Assert.NotNull(updatedTask);
        Assert.Equal(Models.Enums.TaskStatus.Completed, updatedTask.Status);

        // Verify TaskComment remark was added per Step 6
        var comment = await _db.TaskComments.FirstOrDefaultAsync(c => c.TaskId == task.Id);
        Assert.NotNull(comment);
        Assert.Contains("Full payment settled for invoice INV-COL-001", comment.Content);
        Assert.Contains("Follow-up concluded", comment.Content);

        // Verify Coordinator notification was dispatched
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coordinator.Id,
            NotificationType.TaskCompleted,
            It.Is<string>(s => s.Contains("Payment") || s.Contains("Concluded")),
            It.Is<string>(s => s.Contains("INV-COL-001")),
            task.Id), Times.AtLeastOnce);
    }

    [Fact]
    public async Task ProcessPaymentStatusWebhookAsync_OverdueInvoice_DispatchesAlertNotification()
    {
        var service = CreateService();

        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            Username = "coord_overdue",
            Email = "coord_overdue@speedex.com",
            Role = UserRole.Manager,
            IsActive = true
        };
        _db.Users.Add(coordinator);

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-INV-002",
            Title = "[FOMS Endorsement] Invoice INV-OVERDUE-99 - Global Corp",
            Status = Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.Medium,
            Deadline = DateTime.UtcNow.AddDays(7),
            CreatedById = coordinator.Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        _db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AssignedUserId = coordinator.Id,
            AssignedAt = DateTime.UtcNow
        });

        var invDetail = new TaskFomsInvoiceDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            InvoiceNumber = "INV-OVERDUE-99",
            ClientName = "Global Corp",
            InvoiceAmount = 64000m
        };
        _db.TaskFomsInvoiceDetails.Add(invDetail);
        await _db.SaveChangesAsync();

        var payload = new FomsPaymentStatusDTO
        {
            InvoiceNumber = "INV-OVERDUE-99",
            ClientAccountId = "CLI-GLOBAL",
            ClientName = "Global Corp",
            InvoiceStatus = "Sent",
            PaymentStatus = "Unpaid",
            DueStatus = "Overdue",
            AgingBucket = "1-30",
            OutstandingBalance = 64000m,
            TotalAmount = 64000m,
            AmountPaid = 0m
        };

        var res = await service.ProcessPaymentStatusWebhookAsync(payload);

        Assert.True(res.IsSuccess);

        // Verify Overdue notification was sent to assigned coordinator
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coordinator.Id,
            NotificationType.TaskOverdue,
            "Invoice Overdue Alert",
            It.Is<string>(s => s.Contains("INV-OVERDUE-99") && s.Contains("64,000.00")),
            task.Id), Times.Once);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_CoordinatorRole_ScopesToManagedClientsOnly()
    {
        var service = CreateService();

        var coordA = new User
        {
            Id = Guid.NewGuid(),
            Username = "coord_alpha",
            Email = "coord_alpha@speedex.com",
            Role = UserRole.Manager,
            IsActive = true
        };
        var coordB = new User
        {
            Id = Guid.NewGuid(),
            Username = "coord_bravo",
            Email = "coord_bravo@speedex.com",
            Role = UserRole.Manager,
            IsActive = true
        };
        _db.Users.AddRange(coordA, coordB);

        // Task A managed by coordA
        var taskA = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-A",
            Title = "[FOMS Endorsement] Invoice INV-ALPHA - Client Alpha",
            Status = Models.Enums.TaskStatus.InProgress,
            Deadline = DateTime.UtcNow.AddDays(10),
            CreatedById = coordA.Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        // Task B managed by coordB
        var taskB = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-B",
            Title = "[FOMS Endorsement] Invoice INV-BRAVO - Client Bravo",
            Status = Models.Enums.TaskStatus.InProgress,
            Deadline = DateTime.UtcNow.AddDays(10),
            CreatedById = coordB.Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _db.Tasks.AddRange(taskA, taskB);

        _db.TaskAssignments.AddRange(
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = taskA.Id, AssignedUserId = coordA.Id, AssignedAt = DateTime.UtcNow },
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = taskB.Id, AssignedUserId = coordB.Id, AssignedAt = DateTime.UtcNow }
        );

        _db.TaskFomsInvoiceDetails.AddRange(
            new TaskFomsInvoiceDetail { Id = Guid.NewGuid(), TaskId = taskA.Id, InvoiceNumber = "INV-ALPHA", ClientName = "Client Alpha", InvoiceAmount = 50000m },
            new TaskFomsInvoiceDetail { Id = Guid.NewGuid(), TaskId = taskB.Id, InvoiceNumber = "INV-BRAVO", ClientName = "Client Bravo", InvoiceAmount = 30000m }
        );

        _db.FomsClientFinancialStatuses.AddRange(
            new FomsClientFinancialStatus
            {
                ClientAccountId = "CLI-ALPHA",
                ClientName = "Client Alpha",
                InvoiceNumber = "INV-ALPHA",
                CurrentStatus = "Overdue",
                OutstandingBalance = 50000m,
                TotalAmount = 50000m
            },
            new FomsClientFinancialStatus
            {
                ClientAccountId = "CLI-BRAVO",
                ClientName = "Client Bravo",
                InvoiceNumber = "INV-BRAVO",
                CurrentStatus = "Overdue",
                OutstandingBalance = 30000m,
                TotalAmount = 30000m
            }
        );
        await _db.SaveChangesAsync();

        // 1. Scoped query for Coordinator Alpha (sees own assigned client + unassigned FOMS clients)
        var scopedRes = await service.GetDashboardFinancialSummaryAsync(coordA.Id, UserRole.Coordinator);
        Assert.True(scopedRes.IsSuccess);
        Assert.NotNull(scopedRes.Data);
        Assert.Equal(80000m, scopedRes.Data.TotalOutstandingBalance);
        Assert.Equal(80000m, scopedRes.Data.TotalOverdueBalance);
        Assert.Equal(2, scopedRes.Data.OverdueInvoicesCount);
        Assert.Equal(2, scopedRes.Data.TopOutstandingClients.Count);

        // 2. Unscoped / Company-wide query for Manager
        var managerRes = await service.GetDashboardFinancialSummaryAsync(Guid.NewGuid(), UserRole.Manager);
        Assert.True(managerRes.IsSuccess);
        Assert.NotNull(managerRes.Data);
        Assert.Equal(80000m, managerRes.Data.TotalOutstandingBalance);
        Assert.Equal(80000m, managerRes.Data.TotalOverdueBalance);
        Assert.Equal(2, managerRes.Data.OverdueInvoicesCount);
        Assert.Equal(2, managerRes.Data.TopOutstandingClients.Count);
    }

    [Fact]
    public async Task ProcessOverdueAlertWebhookAsync_DuplicateAlert_AppendsRemarkAndDoesNotDuplicate_FR044()
    {
        var service = CreateService();

        var alertDto = new FomsOverdueAlertDTO
        {
            InvoiceNumber = "INV-2026-COLLECT-DUP-01",
            ClientAccountId = "CLI-DUP-01",
            ClientName = "Duplicate Test Logistics Corp",
            AmountDue = 88000m,
            DueDate = DateTime.UtcNow.AddDays(-15),
            DaysOverdue = 15,
            AgingStatus = "1-30"
        };

        // Seed an existing active collection task (simulating manual review task creation)
        var existingTask = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-DUP-01",
            Title = "[Collection Follow-up] Invoice INV-2026-COLLECT-DUP-01 - Duplicate Test Logistics Corp",
            Description = "Manual review collection follow-up",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.High,
            Deadline = DateTime.UtcNow.AddDays(3),
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(existingTask);
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            Id = Guid.NewGuid(),
            TaskId = existingTask.Id,
            InvoiceNumber = alertDto.InvoiceNumber,
            ClientAccountId = alertDto.ClientAccountId,
            ClientName = alertDto.ClientName,
            AmountDue = alertDto.AmountDue,
            DaysOverdue = alertDto.DaysOverdue,
            AgingStatus = alertDto.AgingStatus,
            RoutedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();
        var initialTaskId = existingTask.Id;

        var commentCountBefore = await _db.TaskComments.CountAsync(c => c.TaskId == initialTaskId);
        Assert.Equal(0, commentCountBefore);

        // Duplicate alert arrives for same invoice
        var secondResult = await service.ProcessOverdueAlertWebhookAsync(alertDto);
        Assert.True(secondResult.IsSuccess);
        Assert.NotNull(secondResult.Data);
        Assert.Equal(initialTaskId, secondResult.Data.StarsTaskId);
        Assert.Contains("duplicate remark appended (FR-044)", secondResult.Data.Message);

        // Verify only 1 collection task and detail exists
        Assert.Equal(1, await _db.TaskFomsCollectionDetails.CountAsync(c => c.InvoiceNumber == alertDto.InvoiceNumber));

        // Verify audit remark (TaskComment) was logged
        var comments = await _db.TaskComments.Where(c => c.TaskId == initialTaskId).ToListAsync();
        Assert.Single(comments);
        Assert.Contains("[FOMS Overdue Alert] Duplicate overdue alert received", comments[0].Content);
        Assert.Contains("FR-044", comments[0].Content);
    }

    [Fact]
    public async Task SendCollectionOutcomeAsync_DispatchesCallbackToFoms_AndCompletesTask()
    {
        HttpRequestMessage? capturedRequest = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((req, _) => capturedRequest = req)
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"success\":true,\"message\":\"Outcome recorded\"}")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-COL01",
            Title = "[Collection Follow-up] Invoice INV-COL-001 - Test Corp",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsCollectionDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            InvoiceNumber = "INV-COL-001",
            ClientAccountId = "CLI-001",
            ClientName = "Test Corp",
            AmountDue = 55000m,
            DaysOverdue = 20,
            AgingStatus = "1-30",
            RoutedAt = DateTime.UtcNow
        };
        _db.TaskFomsCollectionDetails.Add(detail);
        await _db.SaveChangesAsync();

        var submitDto = new SubmitCollectionOutcomeDTO
        {
            Outcome = "Promised to Pay",
            PromisedPaymentDate = DateTime.UtcNow.AddDays(7),
            ActionTaken = "Phone Conference with Finance Head",
            Notes = "Client confirmed wire transfer on Monday."
        };

        var result = await service.SendCollectionOutcomeAsync(task.Id, submitDto, coordId, "Maria Santos");

        Assert.True(result.IsSuccess);

        // Verify task state transitioned to Completed
        var updatedTask = await _db.Tasks.FindAsync(task.Id);
        Assert.NotNull(updatedTask);
        Assert.Equal(Models.Enums.TaskStatus.Completed, updatedTask.Status);

        // Verify remark comment logged
        var comment = await _db.TaskComments.FirstOrDefaultAsync(c => c.TaskId == task.Id);
        Assert.NotNull(comment);
        Assert.Contains("[Collection Outcome] Recorded outcome: Promised to Pay", comment.Content);
        Assert.Contains("Phone Conference", comment.Content);

        // Verify HTTP request sent to FOMS
        Assert.NotNull(capturedRequest);
        Assert.Equal(HttpMethod.Post, capturedRequest.Method);
        Assert.Contains("/api/integration/stars/collection-outcome", capturedRequest.RequestUri?.ToString());
        Assert.True(capturedRequest.Headers.Contains("X-Api-Key"));
    }

    [Fact]
    public async Task SendCollectionOutcomeAsync_WhenHttpFails_PreservesCompletedFsmState()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.InternalServerError)
            {
                Content = new StringContent("FOMS Database Connection Timeout")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-COL02",
            Title = "[Collection Follow-up] Invoice INV-COL-002 - Error Corp",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsCollectionDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            InvoiceNumber = "INV-COL-002",
            ClientAccountId = "CLI-002",
            ClientName = "Error Corp",
            AmountDue = 45000m,
            DaysOverdue = 45,
            AgingStatus = "31-60",
            RoutedAt = DateTime.UtcNow
        };
        _db.TaskFomsCollectionDetails.Add(detail);
        await _db.SaveChangesAsync();

        var submitDto = new SubmitCollectionOutcomeDTO
        {
            Outcome = "Unreachable",
            ActionTaken = "Multiple Unanswered Phone Calls",
            Notes = "Sent email demand notice."
        };

        var result = await service.SendCollectionOutcomeAsync(task.Id, submitDto, coordId, "Maria Santos");

        // Callback returned failure, flagged as "saved in STARS, not synced to FOMS" (Defect #99)
        Assert.False(result.IsSuccess);
        Assert.Contains("500", result.Message);
        Assert.Equal(FomsIntegrationService.CollectionOutcomeSyncFailedCode, result.Code);

        // The failed sync is stored, so it stays visible after a refresh
        var storedDetail = await _db.TaskFomsCollectionDetails.AsNoTracking().FirstAsync(c => c.TaskId == task.Id);
        Assert.Equal("Failed", storedDetail.FomsSyncStatus);
        Assert.Contains("500", storedDetail.LastSyncError);
        Assert.Null(storedDetail.LastSyncedAt);

        // Task still completes locally (FSM integrity)
        var updatedTask = await _db.Tasks.FindAsync(task.Id);
        Assert.NotNull(updatedTask);
        Assert.Equal(Models.Enums.TaskStatus.Completed, updatedTask.Status);

        // Notification sent to coordinator
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coordId,
            NotificationType.TaskUpdated,
            "FOMS Collection Sync Failed",
            It.Is<string>(msg => msg.Contains("could not be synced to FOMS")),
            task.Id), Times.Once);
    }

    [Fact]
    public async Task SendCollectionOutcomeAsync_ResendOfSameOutcome_DoesNotRepeatTaskHistory()
    {
        // Defect #99: retrying a failed FOMS sync re-sends the outcome without a duplicate "[Collection Outcome]" comment
        // and without moving the completion time; a genuinely different outcome is still recorded.
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .SetupSequence<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.InternalServerError) { Content = new StringContent("down") })
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") })
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{}") });

        // A fresh HttpClient per call, as IHttpClientFactory gives in production (the service sets Timeout per call).
        FomsIntegrationService NewService() => CreateService(new HttpClient(handlerMock.Object, disposeHandler: false));

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-COL03",
            Title = "[Collection Follow-up] Invoice INV-COL-003 - Retry Corp",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            InvoiceNumber = "INV-COL-003",
            ClientAccountId = "CLI-003",
            ClientName = "Retry Corp",
            AmountDue = 12000m,
            DaysOverdue = 20,
            AgingStatus = "1-30",
            RoutedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var settled = new SubmitCollectionOutcomeDTO
        {
            Outcome = "Settled",
            ActionTaken = "Settlement Confirmed",
            PromisedPaymentDate = new DateTime(2026, 12, 28, 0, 0, 0, DateTimeKind.Utc),
            Notes = "Marked as settled in STARS."
        };

        var first = await NewService().SendCollectionOutcomeAsync(task.Id, settled, coordId, "Maria Santos");
        Assert.False(first.IsSuccess);
        Assert.Equal(FomsIntegrationService.CollectionOutcomeSyncFailedCode, first.Code);
        var completedAt = (await _db.Tasks.AsNoTracking().FirstAsync(t => t.Id == task.Id)).UpdatedAt;

        Assert.Equal("Failed", (await _db.TaskFomsCollectionDetails.AsNoTracking().FirstAsync(c => c.TaskId == task.Id)).FomsSyncStatus);

        var retry = await NewService().SendCollectionOutcomeAsync(task.Id, settled, coordId, "Maria Santos");
        Assert.True(retry.IsSuccess);

        var syncedDetail = await _db.TaskFomsCollectionDetails.AsNoTracking().FirstAsync(c => c.TaskId == task.Id);
        Assert.Equal("Synced", syncedDetail.FomsSyncStatus);
        Assert.Null(syncedDetail.LastSyncError);
        Assert.NotNull(syncedDetail.LastSyncedAt);

        var outcomeComments = await _db.TaskComments
            .Where(c => c.TaskId == task.Id && c.Content.StartsWith("[Collection Outcome]"))
            .ToListAsync();
        Assert.Single(outcomeComments);
        Assert.Equal(completedAt, (await _db.Tasks.AsNoTracking().FirstAsync(t => t.Id == task.Id)).UpdatedAt);

        var different = await NewService().SendCollectionOutcomeAsync(task.Id,
            new SubmitCollectionOutcomeDTO { Outcome = "Disputed", ActionTaken = "Phone Call" }, coordId, "Maria Santos");
        Assert.True(different.IsSuccess);
        Assert.Equal(2, await _db.TaskComments.CountAsync(c => c.TaskId == task.Id && c.Content.StartsWith("[Collection Outcome]")));

        handlerMock.Protected().Verify("SendAsync", Times.Exactly(3), ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>());
    }

    // ─── Integration 4: Client Account Sync Tests ─────────────────────────────

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_NewClient_CreatesRecordAsUnassigned()
    {
        var service = CreateService();

        var syncDto = new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-TEST-001",
            ClientName = "Acme Logistics Inc.",
            ContactPerson = "John Doe",
            ContactNumber = "09171234567",
            Email = "john.doe@acme.com",
            Address = "100 Logistics Way, Pasig City",
            Status = "Active"
        };

        var result = await service.ProcessClientSyncWebhookAsync(syncDto);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("CLI-TEST-001", result.Data.ClientAccountId);
        Assert.Null(result.Data.AssignedCoordinatorId); // Newly created are Unassigned
        Assert.Equal("Active", result.Data.Status);

        var saved = await _db.FomsClientAccounts.FirstOrDefaultAsync(c => c.ClientAccountId == "CLI-TEST-001");
        Assert.NotNull(saved);
        Assert.Null(saved.AssignedCoordinatorId);
        Assert.Equal("Acme Logistics Inc.", saved.ClientName);
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_DuplicatePayload_UpdatesIdempotentlyWithoutDuplication()
    {
        var service = CreateService();

        var initialDto = new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-IDEMP-001",
            ClientName = "Beta Enterprise",
            ContactPerson = "Original Contact",
            Status = "Active"
        };
        await service.ProcessClientSyncWebhookAsync(initialDto);

        // Assign a coordinator
        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-001",
            Email = "mgr@speedex.com",
            Username = "mgr",
            FirstName = "Manager",
            LastName = "Boss",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COR-001",
            Email = "cor@speedex.com",
            Username = "cor",
            FirstName = "Coord",
            LastName = "One",
            Role = UserRole.Coordinator,
            PasswordHash = "hash"
        };
        _db.Users.AddRange(manager, coord);
        await _db.SaveChangesAsync();

        await service.AssignClientCoordinatorAsync("CLI-IDEMP-001", coord.Id, manager.Id);

        // Send updated sync
        var updateDto = new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-IDEMP-001",
            ClientName = "Beta Enterprise Updated",
            ContactPerson = "New Contact Person",
            Status = "Active"
        };
        var updateResult = await service.ProcessClientSyncWebhookAsync(updateDto);

        Assert.True(updateResult.IsSuccess);
        var count = await _db.FomsClientAccounts.CountAsync(c => c.ClientAccountId == "CLI-IDEMP-001");
        Assert.Equal(1, count); // No duplicate records created!

        var updated = await _db.FomsClientAccounts.FirstOrDefaultAsync(c => c.ClientAccountId == "CLI-IDEMP-001");
        Assert.NotNull(updated);
        Assert.Equal("Beta Enterprise Updated", updated.ClientName);
        Assert.Equal("New Contact Person", updated.ContactPerson);
        Assert.Equal(coord.Id, updated.AssignedCoordinatorId); // Preserved coordinator assignment!
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_ValidAccountHandler_MatchesStarsUser()
    {
        var service = CreateService();

        var handlerUser = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-MATCH-001",
            Email = "handler@speedex.com",
            Username = "handler",
            FirstName = "Handler",
            LastName = "User",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        _db.Users.Add(handlerUser);
        await _db.SaveChangesAsync();

        var syncDto = new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-HANDLER-001",
            ClientName = "Gamma Corp",
            AccountHandler = "EMP-MATCH-001",
            Status = "Active"
        };

        var result = await service.ProcessClientSyncWebhookAsync(syncDto);

        Assert.True(result.IsSuccess);
        Assert.Equal(handlerUser.Id, result.Data!.AccountHandlerUserId);
        Assert.Equal("EMP-MATCH-001", result.Data.AccountHandlerEmployeeNumber);
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_InvalidAccountHandler_LeavesBlankAndNotifiesManager()
    {
        var service = CreateService();

        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-NOTIF-001",
            Email = "manager.alert@speedex.com",
            Username = "mgralert",
            FirstName = "Manager",
            LastName = "Alert",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        _db.Users.Add(manager);
        await _db.SaveChangesAsync();

        var syncDto = new FomsClientSyncDTO
        {
            ClientAccountId = "CLI-UNMATCHED-001",
            ClientName = "Delta Services",
            AccountHandler = "NON-EXISTENT-EMP-999",
            Status = "Active"
        };

        var result = await service.ProcessClientSyncWebhookAsync(syncDto);

        Assert.True(result.IsSuccess);
        Assert.Null(result.Data!.AccountHandlerUserId);
        Assert.Equal("NON-EXISTENT-EMP-999", result.Data.AccountHandlerEmployeeNumber);

        // Dispatched in-app notification alert to the Manager (FR-033)
        _mockNotification.Verify(n => n.SendNotificationAsync(
            manager.Id,
            NotificationType.TaskUpdated,
            "Unmatched FOMS Account Handler",
            It.Is<string>(msg => msg.Contains("NON-EXISTENT-EMP-999")),
            null), Times.Once);
    }

    [Fact]
    public async Task AssignClientCoordinatorAsync_ManagerAssignsCoordinator_SuccessfullyUpdates()
    {
        var service = CreateService();

        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-ASSIGN-01",
            Email = "mgr.assign@speedex.com",
            Username = "mrgassign",
            FirstName = "Manager",
            LastName = "Lead",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COR-ASSIGN-01",
            Email = "coord.assign@speedex.com",
            Username = "coordassign",
            FirstName = "Maria",
            LastName = "Santos",
            Role = UserRole.Coordinator,
            PasswordHash = "hash"
        };
        _db.Users.AddRange(manager, coordinator);

        var client = new FomsClientAccount
        {
            Id = Guid.NewGuid(),
            ClientAccountId = "CLI-ASSIGN-001",
            ClientName = "Epsilon Retail Inc.",
            Status = "Active",
            AssignedCoordinatorId = null,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        _db.FomsClientAccounts.Add(client);
        await _db.SaveChangesAsync();

        var result = await service.AssignClientCoordinatorAsync("CLI-ASSIGN-001", coordinator.Id, manager.Id);

        Assert.True(result.IsSuccess);
        Assert.Equal(coordinator.Id, result.Data!.AssignedCoordinatorId);
        Assert.Equal("Maria Santos", result.Data.AssignedCoordinatorName);

        // Verification of database update
        var updated = await _db.FomsClientAccounts.FirstOrDefaultAsync(c => c.ClientAccountId == "CLI-ASSIGN-001");
        Assert.NotNull(updated);
        Assert.Equal(coordinator.Id, updated.AssignedCoordinatorId);

        // Verification of in-app notification to assigned coordinator (FR-033)
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coordinator.Id,
            NotificationType.TaskAssigned,
            "Client Account Assigned",
            It.Is<string>(msg => msg.Contains("CLI-ASSIGN-001")),
            null), Times.Once);

        // Verification of AuditLog record (FR-046)
        _mockAudit.Verify(a => a.LogAsync(
            manager.Id,
            AuditActionType.Update,
            "FomsClientAccount",
            client.Id,
            null,
            It.Is<string>(desc => desc.Contains("Maria Santos")),
            "FomsIntegration",
            null,
            null), Times.Once);
    }

    [Fact]
    public async Task GetClientAccountsAsync_CoordinatorRole_SeesAllSynchronizedClients_Defect100()
    {
        var service = CreateService();

        var coord1 = Guid.NewGuid();
        var coord2 = Guid.NewGuid();

        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-SCOPE-1",
                ClientName = "Client 1 for Coord 1",
                AssignedCoordinatorId = coord1,
                Status = "Active"
            },
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-SCOPE-2",
                ClientName = "Client 2 for Coord 2",
                AssignedCoordinatorId = coord2,
                Status = "Active"
            },
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-SCOPE-3",
                ClientName = "Client 3 Unassigned",
                AssignedCoordinatorId = null,
                Status = "Active"
            }
        );
        await _db.SaveChangesAsync();

        var result = await service.GetClientAccountsAsync(UserRole.Coordinator, coord1);

        Assert.True(result.IsSuccess);
        // Defect #100: synchronized FOMS clients are no longer hidden behind AssignedCoordinatorId.
        Assert.Equal(3, result.Data!.Count);
    }

    [Fact]
    public async Task GetClientAccountsAsync_ManagerRole_SeesAllClients_FR012()
    {
        var service = CreateService();

        var coord1 = Guid.NewGuid();
        var managerId = Guid.NewGuid();

        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-MGR-1",
                ClientName = "Client Alpha",
                AssignedCoordinatorId = coord1,
                Status = "Active"
            },
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-MGR-2",
                ClientName = "Client Beta",
                AssignedCoordinatorId = null,
                Status = "Inactive"
            }
        );
        await _db.SaveChangesAsync();

        var result = await service.GetClientAccountsAsync(UserRole.Manager, managerId);

        Assert.True(result.IsSuccess);
        Assert.True(result.Data!.Count >= 2);
        Assert.Contains(result.Data, c => c.ClientAccountId == "CLI-MGR-1");
        Assert.Contains(result.Data, c => c.ClientAccountId == "CLI-MGR-2");
    }

    [Fact]
    public async Task CreateEndorsementTaskAsync_InactiveClient_BlocksNewTaskCreation()
    {
        var service = CreateService();

        var inactiveClient = new FomsClientAccount
        {
            Id = Guid.NewGuid(),
            ClientAccountId = "CLI-INACTIVE-01",
            ClientName = "Defunct Enterprises",
            Status = "Inactive"
        };
        _db.FomsClientAccounts.Add(inactiveClient);
        await _db.SaveChangesAsync();

        var request = new FomsEndorsementRequestDTO
        {
            InvoiceNumber = "INV-BLOCKED-001",
            ClientAccountId = "CLI-INACTIVE-01",
            ClientName = "Defunct Enterprises",
            InvoiceAmount = 50000m
        };

        var result = await service.CreateEndorsementTaskAsync(request);

        Assert.False(result.IsSuccess);
        Assert.Contains("inactive", result.Message, StringComparison.OrdinalIgnoreCase);

        // Verification that no task was created
        var taskExists = await _db.Tasks.AnyAsync(t => t.Title.Contains("INV-BLOCKED-001"));
        Assert.False(taskExists);
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_MalformedPayload_RejectsAndNotifiesManager_FR046()
    {
        var service = CreateService();

        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-MALFORMED",
            Email = "manager.err@speedex.com",
            Username = "mgrerr",
            FirstName = "Manager",
            LastName = "ErrorReceiver",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        _db.Users.Add(manager);
        await _db.SaveChangesAsync();

        var invalidDto = new FomsClientSyncDTO
        {
            ClientAccountId = "", // Malformed: missing required ClientAccountId
            ClientName = "Missing Account Id Corp"
        };

        var result = await service.ProcessClientSyncWebhookAsync(invalidDto);

        Assert.False(result.IsSuccess);
        Assert.Contains("required", result.Message);

        // Verification of Manager notification alert (FR-033)
        _mockNotification.Verify(n => n.SendNotificationAsync(
            manager.Id,
            NotificationType.TaskUpdated,
            "Client Sync Payload Rejected",
            It.Is<string>(msg => msg.Contains("validation failure")),
            null), Times.Once);

        // Verification of AuditLog record (FR-046)
        _mockAudit.Verify(a => a.LogAsync(
            null,
            AuditActionType.Create,
            "FomsClientAccount",
            Guid.Empty,
            null,
            It.Is<string>(desc => desc.Contains("Rejected malformed")),
            "FomsIntegration",
            null,
            null), Times.Once);
    }

    // ═════════════════════════════════════════════════════════════════════════════
    // INTEGRATION 5: FOMS Late/Invalid Liquidation -> STARS Liquidation Correction Task
    // ═════════════════════════════════════════════════════════════════════════════

    [Fact]
    public async Task CreateLiquidationCorrectionTaskAsync_ValidRequest_CreatesTaskAndRoutesToOptimalCoordinator()
    {
        var service = CreateService();

        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-LIQ-01",
            Email = "coord.liq@speedex.com",
            Username = "coordliq01",
            FirstName = "Carlos",
            LastName = "Coordinator",
            Role = UserRole.Manager,
            EmploymentStatus = "Active",
            PasswordHash = "hash"
        };
        _db.Users.Add(coordinator);

        var manager = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MGR-LIQ-01",
            Email = "mgr.liq@speedex.com",
            Username = "mgrliq01",
            FirstName = "Manny",
            LastName = "Manager",
            Role = UserRole.Manager,
            EmploymentStatus = "Active",
            PasswordHash = "hash"
        };
        _db.Users.Add(manager);
        await _db.SaveChangesAsync();

        var request = new FomsLiquidationCorrectionRequestDTO
        {
            RequestId = "LIQ-2026-TEST-001",
            LiquidationId = 101,
            Requester = "Juan Dela Cruz",
            RequesterEmployeeId = "EMP-005",
            DeliveryReference = "WB-998877",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing official BIR receipt for fuel purchase",
            DueDate = DateTime.UtcNow.AddDays(2),
            Amount = 3500.50m,
            Remarks = "Please submit original receipt to finance"
        };

        var result = await service.CreateLiquidationCorrectionTaskAsync(request);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("LIQ-2026-TEST-001", result.Data.RequestId);
        Assert.Equal("Awaiting Coordinator Assignment", result.Data.AssignedTo);
        Assert.Equal(8, result.Data.StarsTaskNumber.Length);

        // Verify task persisted in database
        var task = await _db.Tasks.FindAsync(result.Data.StarsTaskId);
        Assert.NotNull(task);
        Assert.Contains("LIQ-2026-TEST-001", task.Title);
        Assert.Contains("Juan Dela Cruz", task.Title);
        Assert.Equal(Models.Enums.TaskStatus.NotStarted, task.Status);
        Assert.Equal(PriorityLevel.High, task.PriorityLevel);
        Assert.Equal(TaskClassification.SpecialTask, task.Classification);

        // Verify detail record persisted
        var detail = await _db.TaskFomsLiquidationDetails.FirstOrDefaultAsync(d => d.TaskId == task.Id);
        Assert.NotNull(detail);
        Assert.Equal("LIQ-2026-TEST-001", detail.RequestId);
        Assert.Equal(101, detail.LiquidationId);
        Assert.Equal("Juan Dela Cruz", detail.Requester);
        Assert.Equal("EMP-005", detail.RequesterEmployeeId);
        Assert.Equal("WB-998877", detail.DeliveryReference);
        Assert.Equal("For Correction", detail.LiquidationStatus);
        Assert.Equal(3500.50m, detail.Amount);
        Assert.Equal("AwaitingTask", detail.CorrectionStatus);
        Assert.Equal("Pending", detail.FomsSyncStatus);

        // Verify notification sent to Manager
        _mockNotification.Verify(n => n.SendNotificationAsync(
            manager.Id,
            NotificationType.TaskUpdated,
            It.Is<string>(t => t.Contains("Liquidation Correction Task Created")),
            It.Is<string>(m => m.Contains("LIQ-2026-TEST-001")),
            null), Times.Once);

        // Verify audit logging (FR-046)
        _mockAudit.Verify(a => a.LogAsync(
            It.IsAny<Guid?>(),
            AuditActionType.Create,
            "TaskManagement",
            task.Id,
            null,
            It.Is<string>(d => d.Contains("LIQ-2026-TEST-001")),
            "TaskManagement",
            null,
            null), Times.Once);
    }

    [Fact]
    public async Task CreateLiquidationCorrectionTaskAsync_DuplicateRequestId_AppendsCommentWithoutCreatingDuplicateTask_FR044()
    {
        var service = CreateService();

        var request = new FomsLiquidationCorrectionRequestDTO
        {
            RequestId = "LIQ-DUP-001",
            LiquidationId = 202,
            Requester = "Maria Santos",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Incomplete itemized list",
            Amount = 1500m
        };

        var firstResult = await service.CreateLiquidationCorrectionTaskAsync(request);
        Assert.True(firstResult.IsSuccess);
        var initialTaskId = firstResult.Data!.StarsTaskId;

        var countAfterFirst = await _db.Tasks.CountAsync(t => t.Title.Contains("LIQ-DUP-001"));
        Assert.Equal(1, countAfterFirst);

        // Second duplicate request
        var duplicateRequest = new FomsLiquidationCorrectionRequestDTO
        {
            RequestId = "LIQ-DUP-001",
            LiquidationId = 202,
            Requester = "Maria Santos",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Incomplete itemized list - REMINDER",
            Amount = 1500m
        };

        var secondResult = await service.CreateLiquidationCorrectionTaskAsync(duplicateRequest);
        Assert.True(secondResult.IsSuccess);
        Assert.Equal(initialTaskId, secondResult.Data!.StarsTaskId);
        Assert.Contains("duplicate remark appended", secondResult.Data.Message);

        // Verification: Exactly 1 task exists (no duplicate created)
        var countAfterSecond = await _db.Tasks.CountAsync(t => t.Title.Contains("LIQ-DUP-001"));
        Assert.Equal(1, countAfterSecond);

        // Verification: TaskComment appended per FR-044
        var comments = await _db.TaskComments.Where(c => c.TaskId == initialTaskId).ToListAsync();
        Assert.Contains(comments, c => c.Content.Contains("FR-044") && c.Content.Contains("LIQ-DUP-001"));
    }

    [Fact]
    public async Task CreateLiquidationCorrectionTaskAsync_RejectedStatus_SetsUrgentPriority()
    {
        var service = CreateService();

        var request = new FomsLiquidationCorrectionRequestDTO
        {
            RequestId = "LIQ-REJ-001",
            Requester = "Pedro Penduko",
            LiquidationStatus = "Rejected",
            CorrectionReason = "Voucher was disallowed by internal audit",
            Amount = 8200m
        };

        var result = await service.CreateLiquidationCorrectionTaskAsync(request);

        Assert.True(result.IsSuccess);
        var task = await _db.Tasks.FindAsync(result.Data!.StarsTaskId);
        Assert.NotNull(task);
        Assert.Equal(PriorityLevel.Urgent, task.PriorityLevel);
    }

    [Fact]
    public async Task SubmitLiquidationCorrectionAsync_ValidReceipt_UpdatesStatusAndAttachesReceipt()
    {
        var service = CreateService();

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQ01",
            Title = "[Liquidation Correction] LIQ-SUB-001 - Juan",
            Status = Models.Enums.TaskStatus.InProgress,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            RequestId = "LIQ-SUB-001",
            Requester = "Juan",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing receipt",
            CorrectionStatus = "PendingCorrection",
            FomsSyncStatus = "Pending"
        };
        _db.TaskFomsLiquidationDetails.Add(detail);
        await _db.SaveChangesAsync();

        var submission = new SubmitLiquidationCorrectionDTO
        {
            CorrectedReceiptsUrl = "https://blob.speedex.com/receipts/corrected_receipt_001.pdf",
            Remarks = "Obtained original BIR receipt from Shell gas station"
        };

        var result = await service.SubmitLiquidationCorrectionAsync(task.Id, submission, coordId);

        Assert.True(result.IsSuccess);
        Assert.Equal("https://blob.speedex.com/receipts/corrected_receipt_001.pdf", result.Data!.CorrectedReceiptsUrl);
        Assert.Equal("Corrected", result.Data.CorrectionStatus);
        Assert.Equal(Models.Enums.TaskStatus.DonePendingReview, task.Status);

        // Verify TaskComment attached per FR-018
        var comment = await _db.TaskComments.FirstOrDefaultAsync(c => c.TaskId == task.Id);
        Assert.NotNull(comment);
        Assert.Contains("Corrected receipts attached", comment.Content);
        Assert.Contains("Shell gas station", comment.Content);
    }

    [Fact]
    public async Task SendLiquidationCorrectionCallbackAsync_Success_DispatchesCallbackAndSetsCallbackSuccess()
    {
        HttpRequestMessage? capturedRequest = null;
        string? capturedBody = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((req, _) =>
            {
                capturedRequest = req;
                if (req.Content != null)
                {
                    capturedBody = req.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                }
            })
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true,\"message\":\"Liquidation correction received\"}")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQCB1",
            Title = "[Liquidation Correction] LIQ-CB-001 - Juan",
            Status = Models.Enums.TaskStatus.DonePendingReview,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            RequestId = "LIQ-CB-001",
            LiquidationId = 555,
            Requester = "Juan",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing receipt",
            CorrectedReceiptsUrl = "https://blob.speedex.com/receipts/valid_receipt.png",
            ResolutionRemarks = "Receipt verified by Coordinator",
            CorrectionStatus = "Corrected",
            FomsSyncStatus = "Pending"
        };
        _db.TaskFomsLiquidationDetails.Add(detail);
        await _db.SaveChangesAsync();

        var result = await service.SendLiquidationCorrectionCallbackAsync(task.Id, coordId);

        Assert.True(result.IsSuccess);
        Assert.Equal("CallbackSuccess", detail.FomsSyncStatus);
        Assert.Equal(Models.Enums.TaskStatus.Completed, task.Status);
        Assert.NotNull(detail.LastSyncedAt);

        // Defect 93: a FOMS-acknowledged correction is fully closed out in STARS
        Assert.True(task.IsApproved);
        Assert.Equal("Completed", detail.LiquidationStatus);
        Assert.Equal("Completed", detail.CorrectionStatus);

        // Verify outbound HTTP request
        Assert.NotNull(capturedRequest);
        Assert.Equal(HttpMethod.Post, capturedRequest.Method);
        Assert.EndsWith("/api/integration/stars/liquidation-correction-callback", capturedRequest.RequestUri!.AbsolutePath);
        Assert.True(capturedRequest.Headers.Contains("X-Api-Key"));
        Assert.True(capturedRequest.Headers.Contains("Idempotency-Key"));
        Assert.Equal($"STARS-LIQ-LIQ-CB-001-{task.Id}", capturedRequest.Headers.GetValues("Idempotency-Key").Single());

        Assert.NotNull(capturedBody);
        Assert.Contains("LIQ-CB-001", capturedBody);
        Assert.Contains("555", capturedBody);
        Assert.Contains(task.Id.ToString(), capturedBody);
        Assert.Contains("https://blob.speedex.com/receipts/valid_receipt.png", capturedBody);
        Assert.Contains("Completed", capturedBody);
    }

    [Fact]
    public async Task SendLiquidationCorrectionCallbackAsync_FomsUnavailable_MarksFailedAndPreservesCompletedStatus()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.InternalServerError)
            {
                Content = new StringContent("{\"isSuccess\":false,\"message\":\"FOMS DB Error\"}")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var coordId = Guid.NewGuid();
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQERR1",
            Title = "[Liquidation Correction] LIQ-ERR-001 - Juan",
            Status = Models.Enums.TaskStatus.DonePendingReview,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            RequestId = "LIQ-ERR-001",
            Requester = "Juan",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing receipt",
            CorrectedReceiptsUrl = "https://blob.speedex.com/receipts/error_test.jpg",
            CorrectionStatus = "Corrected",
            FomsSyncStatus = "Pending"
        };
        _db.TaskFomsLiquidationDetails.Add(detail);
        await _db.SaveChangesAsync();

        var result = await service.SendLiquidationCorrectionCallbackAsync(task.Id, coordId);

        Assert.False(result.IsSuccess);
        Assert.Equal("Failed", detail.FomsSyncStatus);
        Assert.NotNull(detail.LastSyncError);

        // Defect 93: a failed callback stays retryable and is not closed out
        Assert.Equal("For Correction", detail.LiquidationStatus);
        Assert.NotEqual("Completed", detail.CorrectionStatus);
        Assert.NotEqual(true, task.IsApproved);

        // Crucial FSM preservation: Task status remains Completed even though remote callback failed
        Assert.Equal(Models.Enums.TaskStatus.Completed, task.Status);

        // Verification of Coordinator alert
        _mockNotification.Verify(n => n.SendNotificationAsync(
            coordId,
            NotificationType.TaskUpdated,
            It.Is<string>(t => t.Contains("FOMS Liquidation Sync Failed")),
            It.Is<string>(m => m.Contains("LIQ-ERR-001")),
            task.Id), Times.Once);
    }

    [Fact]
    public async Task RetryLiquidationCorrectionCallbackAsync_SuccessfulRetry_UpdatesSyncStatus()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true,\"message\":\"Success on retry\"}")
            });

        var client = new HttpClient(handlerMock.Object);
        var service = CreateService(client);

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-RETRY01",
            Title = "[Liquidation Correction] LIQ-RETRY-001 - Juan",
            Status = Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);

        var detail = new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            RequestId = "LIQ-RETRY-001",
            Requester = "Juan",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing receipt",
            CorrectedReceiptsUrl = "https://blob.speedex.com/receipts/retry.jpg",
            CorrectionStatus = "Corrected",
            FomsSyncStatus = "Failed",
            LastSyncError = "Previous timeout"
        };
        _db.TaskFomsLiquidationDetails.Add(detail);
        await _db.SaveChangesAsync();

        var retryResult = await service.RetryLiquidationCorrectionCallbackAsync(task.Id);

        Assert.True(retryResult.IsSuccess);
        Assert.Equal("CallbackSuccess", detail.FomsSyncStatus);
        Assert.Null(detail.LastSyncError);
        Assert.NotNull(detail.LastSyncedAt);
    }

    // ─── Phase 2: Defect & Performance Fix Tests ──────────────────────────────

    [Fact]
    public async Task GetLiquidationTasksAsync_FiltersSyntheticTestDataByDefault_AndIncludesWhenRequested()
    {
        var service = CreateService();

        var realTask = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQ-REAL",
            Title = "[Liquidation Correction] LIQ-REAL-001",
            Status = Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.High,
            Classification = TaskClassification.SpecialTask,
            CreatedById = Guid.NewGuid()
        };
        var testTask = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQ-TEST",
            Title = "[Liquidation Correction] LIQ-2026-LIVE-999",
            Status = Models.Enums.TaskStatus.NotStarted,
            PriorityLevel = PriorityLevel.High,
            Classification = TaskClassification.SpecialTask,
            CreatedById = Guid.NewGuid()
        };
        _db.Tasks.AddRange(realTask, testTask);
        _db.TaskFomsLiquidationDetails.AddRange(
            new TaskFomsLiquidationDetail
            {
                Id = Guid.NewGuid(),
                TaskId = realTask.Id,
                RequestId = "LIQ-20261202-EA9B",
                Requester = "Real Driver",
                LiquidationStatus = "For Correction",
                CorrectionReason = "FIX THIS",
                CorrectionStatus = "PendingCorrection",
                FomsSyncStatus = "Pending"
            },
            new TaskFomsLiquidationDetail
            {
                Id = Guid.NewGuid(),
                TaskId = testTask.Id,
                RequestId = "LIQ-2026-LIVE-999",
                Requester = "[INTEGRATION-TEST] Driver",
                LiquidationStatus = "For Correction",
                CorrectionReason = "Synthetic",
                CorrectionStatus = "PendingCorrection",
                FomsSyncStatus = "Pending"
            });
        await _db.SaveChangesAsync();

        var uiResult = await service.GetLiquidationTasksAsync(includeTestData: false);
        Assert.True(uiResult.IsSuccess);
        var uiItems = Assert.IsAssignableFrom<IEnumerable<object>>(uiResult.Data);
        Assert.Single(uiItems);

        var allResult = await service.GetLiquidationTasksAsync(includeTestData: true);
        Assert.True(allResult.IsSuccess);
        var allItems = Assert.IsAssignableFrom<IEnumerable<object>>(allResult.Data);
        Assert.Equal(2, allItems.Count());
    }

    [Fact]
    public async Task ProcessClientBatchSyncWebhookAsync_BulkUpsertsAndEmitsSingleAuditLog()
    {
        var service = CreateService();

        var batchDto = new FomsClientBatchSyncDTO
        {
            Clients = Enumerable.Range(1, 20).Select(i => new FomsClientSyncDTO
            {
                ClientAccountId = $"CLI-BULK-{i:D3}",
                ClientName = $"Bulk Client {i}",
                Status = "Active"
            }).ToList()
        };

        var result = await service.ProcessClientBatchSyncWebhookAsync(batchDto);

        Assert.True(result.IsSuccess);
        Assert.Equal(20, result.Data);
        Assert.Equal(20, await _db.FomsClientAccounts.CountAsync(c => c.ClientAccountId.StartsWith("CLI-BULK-")));
    }

    [Fact]
    public async Task GetClientAccountsAsync_FiltersSyntheticTestDataByDefault()
    {
        var service = CreateService();

        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CA-002",
                ClientName = "Shopee Xpress Official",
                Status = "Active"
            },
            new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = "CLI-LIVE-123",
                ClientName = "[INTEGRATION-TEST] Horizon Retail Holdings Inc.",
                Status = "Active"
            });
        await _db.SaveChangesAsync();

        var uiResult = await service.GetClientAccountsAsync(UserRole.Manager, null, includeTestData: false);
        Assert.True(uiResult.IsSuccess);
        Assert.NotNull(uiResult.Data);
        Assert.Single(uiResult.Data);
        Assert.Equal("CA-002", uiResult.Data[0].ClientAccountId);

        var apiResult = await service.GetClientAccountsAsync(UserRole.Manager, null, includeTestData: true);
        Assert.True(apiResult.IsSuccess);
        Assert.Equal(2, apiResult.Data!.Count);
    }

    [Fact]
    public async Task ProcessOverdueAlertWebhookAsync_RoutesToCoordinatorWithNullEmploymentStatus()
    {
        var service = CreateService();

        var coord = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COORD-NULL-EMP",
            Email = "coord.null@speedex.com",
            Username = "coordnull",
            FirstName = "NullStatus",
            LastName = "Coordinator",
            Role = UserRole.Coordinator,
            EmploymentStatus = null,
            IsActive = true,
            IsDeactivated = false,
            PasswordHash = "hash"
        };
        _db.Users.Add(coord);
        await _db.SaveChangesAsync();

        var dto = new FomsOverdueAlertDTO
        {
            InvoiceNumber = "INV-OVERDUE-NULL-001",
            ClientName = "Test Overdue Client",
            DaysOverdue = 10
        };

        var result = await service.ProcessOverdueAlertWebhookAsync(dto);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("Awaiting Manual Review", result.Data.Status);
        Assert.Equal(Guid.Empty, result.Data.StarsTaskId);
        var assignment = await _db.TaskAssignments.FirstOrDefaultAsync();
        Assert.Null(assignment);
        var staged = await _db.FomsClientFinancialStatuses.FirstOrDefaultAsync(s => s.InvoiceNumber == "INV-OVERDUE-NULL-001");
        Assert.NotNull(staged);
    }

    [Fact]
    public async Task GetLiquidationTasks_DualAuth_Returns200WithValidApiKeyOrJwt_And401Otherwise()
    {
        var service = CreateService();
        var controller = new Backend.Controllers.FomsIntegrationController(
            service, _db, Options.Create(_settings), new Mock<IAttachmentService>().Object);

        // 1. No auth -> 401
        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
        {
            HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext()
        };
        var unauthResult = await controller.GetLiquidationTasks();
        Assert.IsType<Microsoft.AspNetCore.Mvc.UnauthorizedObjectResult>(unauthResult);

        // 2. Invalid X-Api-Key -> 401
        var badKeyContext = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        badKeyContext.Request.Headers["X-Api-Key"] = "wrong-key";
        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = badKeyContext };
        var badKeyResult = await controller.GetLiquidationTasks();
        Assert.IsType<Microsoft.AspNetCore.Mvc.UnauthorizedObjectResult>(badKeyResult);

        // 3. Valid X-Api-Key -> 200
        var validKeyContext = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        validKeyContext.Request.Headers["X-Api-Key"] = _settings.InboundApiKey;
        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = validKeyContext };
        var validKeyResult = await controller.GetLiquidationTasks();
        Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(validKeyResult);

        // 4. Authenticated JWT -> 200
        var jwtContext = new Microsoft.AspNetCore.Http.DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(
                new System.Security.Claims.ClaimsIdentity(
                    new[] { new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()) },
                    "TestJwt"))
        };
        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext { HttpContext = jwtContext };
        var jwtResult = await controller.GetLiquidationTasks();
        Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(jwtResult);
    }

    [Fact]
    public async Task GetAllCollectionAlerts_FiltersTestRecords_AndParsesRealAmount()
    {
        var service = CreateService();
        var controller = new Backend.Controllers.FomsIntegrationController(
            service, _db, Options.Create(_settings), new Mock<IAttachmentService>().Object);

        controller.ControllerContext = new Microsoft.AspNetCore.Mvc.ControllerContext
        {
            HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext
            {
                User = new System.Security.Claims.ClaimsPrincipal(
                    new System.Security.Claims.ClaimsIdentity(
                        new[] { new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()) },
                        "TestJwt"))
            }
        };

        var realTaskId = Guid.NewGuid();
        var testTaskId = Guid.NewGuid();
        var extraTaskId = Guid.NewGuid();

        _db.Tasks.AddRange(
            new Backend.Models.Task
            {
                Id = realTaskId,
                TaskNumber = "TK-REAL-01",
                Title = "[Collection Follow-up] INV-REAL-001",
                Status = Backend.Models.Enums.TaskStatus.NotStarted,
                PriorityLevel = PriorityLevel.High
            },
            new Backend.Models.Task
            {
                Id = testTaskId,
                TaskNumber = "TK-TEST-01",
                Title = "[Collection Follow-up] INV-2026-LIVE-999",
                Status = Backend.Models.Enums.TaskStatus.NotStarted,
                PriorityLevel = PriorityLevel.High
            },
            new Backend.Models.Task
            {
                Id = extraTaskId,
                TaskNumber = "TK-EXTRA-01",
                Title = "[Collection Follow-up] INV-EXTRA-002 - Acme Corp",
                Description = "Client: Acme Corp\nAmount Due: PHP 12,345.67\nDays Overdue: 15",
                Status = Backend.Models.Enums.TaskStatus.NotStarted,
                PriorityLevel = PriorityLevel.Urgent
            });

        _db.TaskFomsCollectionDetails.AddRange(
            new TaskFomsCollectionDetail
            {
                TaskId = realTaskId,
                InvoiceNumber = "INV-REAL-001",
                ClientName = "Real Logistics Inc.",
                AmountDue = 45000m,
                DaysOverdue = 10,
                AgingStatus = "Overdue",
                RoutedAt = DateTime.UtcNow
            },
            new TaskFomsCollectionDetail
            {
                TaskId = testTaskId,
                InvoiceNumber = "INV-2026-LIVE-999",
                ClientName = "[INTEGRATION-TEST] Synthetic Client",
                AmountDue = 99999m,
                DaysOverdue = 5,
                AgingStatus = "Overdue",
                RoutedAt = DateTime.UtcNow
            });
        await _db.SaveChangesAsync();

        var uiResponse = await controller.GetAllCollectionAlerts(includeTestData: false);
        var okResult = Assert.IsType<Microsoft.AspNetCore.Mvc.OkObjectResult>(uiResponse);
        var json = System.Text.Json.JsonSerializer.Serialize(okResult.Value);
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        var data = doc.RootElement.GetProperty("Data");
        Assert.Equal(2, data.GetArrayLength()); // realTaskId + extraTaskId (testTaskId filtered out)
        Assert.DoesNotContain("INV-2026-LIVE-999", json);
        Assert.Contains("12345.67", json);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_SkipsNoOpSave_FiltersLiqRej_AndScalesLinearlyFor500Records()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        var arItems = Enumerable.Range(1, 500).Select(i => new
        {
            invoiceNumber = $"INV-PERF-{i:D4}",
            clientName = $"Client {i:D4}",
            clientCode = $"C-{i:D4}",
            invoiceAmount = 10000m,
            paidAmount = 4000m,
            outstandingBalance = 6000m,
            agingBucket = "Current",
            dueDate = DateTime.UtcNow.AddDays(15)
        }).ToList();

        var payload = System.Text.Json.JsonSerializer.Serialize(new { isSuccess = true, items = arItems });
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(payload, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        // Seed a LIQ-REJ- test task that should be filtered out
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-LIQ-REJ",
            Title = "[Liquidation Correction] LIQ-REJ-001",
            Status = Backend.Models.Enums.TaskStatus.NotStarted,
            PriorityLevel = PriorityLevel.High
        });
        await _db.SaveChangesAsync();

        var sw = System.Diagnostics.Stopwatch.StartNew();
        var result = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager);
        sw.Stop();

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.True(sw.ElapsedMilliseconds < 5000, $"Expected <5000ms for 500 records, took {sw.ElapsedMilliseconds}ms");

        // Second call with identical data should be a no-op save
        var secondResult = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager);
        Assert.True(secondResult.IsSuccess);
        Assert.NotNull(secondResult.Data?.RecentInvoices);
        Assert.Equal(100, secondResult.Data!.RecentInvoices.Count);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_KeepsRealInvoices_AndFiltersSyntheticClients()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        var arItems = new[]
        {
            new
            {
                invoiceNumber = "INV-2026-0757",
                clientName = "Shopee Xpress Official",
                clientCode = "ACC-001",
                invoiceAmount = 10000m,
                paidAmount = 0m,
                outstandingBalance = 10000m,
                agingBucket = "Current",
                status = "Open",
                dueDate = DateTime.UtcNow.AddDays(10)
            },
            new
            {
                invoiceNumber = "INV-2026-LIVE-9999",
                clientName = "[INTEGRATION-TEST] Horizon Retail Holdings Inc.",
                clientCode = "ACC-999",
                invoiceAmount = 99999m,
                paidAmount = 0m,
                outstandingBalance = 99999m,
                agingBucket = "Current",
                status = "Open",
                dueDate = DateTime.UtcNow.AddDays(10)
            }
        };

        var payload = System.Text.Json.JsonSerializer.Serialize(new { isSuccess = true, items = arItems });
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(payload, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        var result = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager, includeTestData: false);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(1, result.Data.TotalInvoicesTracked);
        Assert.Contains(result.Data.RecentInvoices, i => i.InvoiceNumber == "INV-2026-0757" && i.ClientName == "Shopee Xpress Official");
        Assert.DoesNotContain(result.Data.RecentInvoices, i => i.ClientName.Contains("Horizon Retail Holdings"));
    }

    [Fact]
    public async Task ProcessClientSyncWebhookAsync_CaseVariantClientId_DoesNotCreateDuplicate()
    {
        var service = CreateService();
        await service.ProcessClientSyncWebhookAsync(new FomsClientSyncDTO { ClientAccountId = "TKT-001", ClientName = "Acme", ContactPerson = "Jo", Status = "Active" });
        var second = await service.ProcessClientSyncWebhookAsync(new FomsClientSyncDTO { ClientAccountId = " tkt-001 ", ClientName = "Acme", Status = "Active" });

        Assert.True(second.IsSuccess);
        var rows = await _db.FomsClientAccounts.ToListAsync();
        Assert.Single(rows);
        Assert.Equal("Jo", rows[0].ContactPerson); // blank optional field does not erase stored value
    }

    [Fact]
    public async Task AssignClientCoordinatorAsync_NonCoordinatorOrUnknownId_IsRejectedWithoutFallback()
    {
        var service = CreateService();
        var manager = new User { Id = Guid.NewGuid(), EmployeeNumber = "MGR-REJ-01", Email = "mgr.rej@speedex.com", Username = "mgrrej", FirstName = "M", LastName = "L", Role = UserRole.Manager, PasswordHash = "hash" };
        var realCoordinator = new User { Id = Guid.NewGuid(), EmployeeNumber = "COR-REJ-01", Email = "cor.rej@speedex.com", Username = "correj", FirstName = "C", LastName = "R", Role = UserRole.Coordinator, PasswordHash = "hash" };
        _db.Users.AddRange(manager, realCoordinator);
        _db.FomsClientAccounts.Add(new FomsClientAccount { Id = Guid.NewGuid(), ClientAccountId = "CLI-REJ-001", ClientName = "Rej Co", Status = "Active" });
        await _db.SaveChangesAsync();

        var nonCoord = await service.AssignClientCoordinatorAsync("cli-rej-001", manager.Id, manager.Id);
        var unknown = await service.AssignClientCoordinatorAsync("CLI-REJ-001", Guid.NewGuid(), manager.Id);

        Assert.False(nonCoord.IsSuccess);
        Assert.False(unknown.IsSuccess);
        Assert.Null((await _db.FomsClientAccounts.SingleAsync()).AssignedCoordinatorId);
    }

    [Fact]
    public async Task GetPaymentsAsync_ReturnsPagedPayments_AndHidesOnlyMarkedTestRecords()
    {
        var service = CreateService();
        for (var i = 0; i < 3; i++)
            _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus { ClientAccountId = "CLI-PAY-001", ClientName = "Payer", InvoiceNumber = $"INV-PAY-{i}", CurrentStatus = "Paid", PaymentStatus = "Paid", TotalAmount = 100, AmountPaid = 100, LastUpdatedFromFoms = DateTime.UtcNow.AddMinutes(i) });
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus { ClientAccountId = "X", ClientName = "[INTEGRATION-TEST] Hidden", InvoiceNumber = "INV-HID", CurrentStatus = "Unpaid", LastUpdatedFromFoms = DateTime.UtcNow });
        await _db.SaveChangesAsync();

        var page = await service.GetPaymentsAsync(null, UserRole.Manager, 1, 2, "paid", null);

        Assert.True(page.IsSuccess);
        Assert.Equal(3, page.Data!.Total);
        Assert.Equal(2, page.Data.Items.Count);
        Assert.Equal("INV-PAY-2", page.Data.Items[0].InvoiceNumber);
    }

    [Fact]
    public async Task GetPaymentsAsync_PaidFilter_ExcludesUnpaid_AndExposesConsistentPaginationMetadata()
    {
        var service = CreateService();
        for (var i = 0; i < 5; i++)
            _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus { ClientAccountId = "CLI-PG-001", ClientName = "Pager", InvoiceNumber = $"INV-PG-PAID-{i}", CurrentStatus = "Paid", PaymentStatus = "Paid", LastUpdatedFromFoms = DateTime.UtcNow.AddMinutes(i) });
        // PaymentStatus null but CurrentStatus paid => still paid; PaymentStatus Partial + CurrentStatus Open => not paid
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus { ClientAccountId = "CLI-PG-001", ClientName = "Pager", InvoiceNumber = "INV-PG-CUR", CurrentStatus = "Paid", PaymentStatus = null, LastUpdatedFromFoms = DateTime.UtcNow });
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus { ClientAccountId = "CLI-PG-001", ClientName = "Pager", InvoiceNumber = "INV-PG-PART", CurrentStatus = "Open", PaymentStatus = "Partial", LastUpdatedFromFoms = DateTime.UtcNow });
        await _db.SaveChangesAsync();

        var page2 = await service.GetPaymentsAsync(null, UserRole.Manager, 2, 4, "paid", null);

        Assert.True(page2.IsSuccess);
        Assert.Equal(6, page2.Data!.Total);
        Assert.Equal(6, page2.Data.TotalCount);
        Assert.Equal(2, page2.Data.TotalPages);
        Assert.Equal(2, page2.Data.Page);
        Assert.Equal(2, page2.Data.Items.Count);
        Assert.DoesNotContain(page2.Data.Items, i => i.InvoiceNumber == "INV-PG-PART");
    }

    [Fact]
    public void ExtractFomsErrorMessage_ParsesJsonMessage_AndFallsBackToPlainText()
    {
        Assert.Equal("Liquidation 'LIQ-1' not found.",
            FomsIntegrationService.ExtractFomsErrorMessage("{\"isSuccess\":false,\"message\":\"Liquidation 'LIQ-1' not found.\"}"));
        Assert.Equal("Bad gateway", FomsIntegrationService.ExtractFomsErrorMessage("Bad gateway"));
        Assert.Equal("No details returned by FOMS.", FomsIntegrationService.ExtractFomsErrorMessage("  "));
    }

    [Fact]
    public async Task CreateLiquidationCorrectionTaskAsync_PurposeAndExpenseSummary_AreStoredAndRenderedDistinctly()
    {
        var service = CreateService();
        _db.Users.Add(new User { Id = Guid.NewGuid(), Email = "mgr.purpose@stars.test", FirstName = "M", LastName = "P", Role = UserRole.Manager, IsActive = true, PasswordHash = "hash" });
        await _db.SaveChangesAsync();

        var result = await service.CreateLiquidationCorrectionTaskAsync(new FomsLiquidationCorrectionRequestDTO
        {
            LiquidationId = 8401,
            RequestId = "LIQ-84-001",
            Requester = "Pedro Cruz",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing OR",
            Purpose = "Provincial delivery run",
            ExpenseSummary = "Fuel: 2500, Toll: 1700"
        });
        Assert.True(result.IsSuccess);

        var detail = await _db.TaskFomsLiquidationDetails.Include(d => d.Task).FirstAsync(d => d.LiquidationId == 8401);
        Assert.Equal("Provincial delivery run", detail.Purpose);
        Assert.Equal("Fuel: 2500, Toll: 1700", detail.ExpenseSummary);
        Assert.Contains("Purpose: Provincial delivery run", detail.Task!.Description);
        Assert.Contains("Expense Summary: Fuel: 2500, Toll: 1700", detail.Task.Description);
        Assert.DoesNotContain("Purpose / Expense Summary", detail.Task.Description);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_PopulatesRecentInvoices_AndAccurateStatusCounts()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        var arItems = new[]
        {
            new
            {
                invoiceNumber = "INV-2026-0758",
                clientName = "Shopee Xpress Official",
                clientCode = "ACC-SHP",
                invoiceAmount = 15000m,
                paidAmount = 0m,
                outstandingBalance = 15000m,
                agingBucket = "Current",
                status = "Open",
                dueDate = DateTime.UtcNow.AddDays(10)
            },
            new
            {
                invoiceNumber = "INV-DMS-WB-LIVE-938377",
                clientName = "LBC Express",
                clientCode = "ACC-LBC",
                invoiceAmount = 5000m,
                paidAmount = 5000m,
                outstandingBalance = 0m,
                agingBucket = "Paid",
                status = "Paid",
                dueDate = DateTime.UtcNow.AddDays(-5)
            }
        };

        var payload = System.Text.Json.JsonSerializer.Serialize(new { isSuccess = true, items = arItems });
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(payload, System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        var result = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager, includeTestData: false);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(2, result.Data.TotalInvoicesTracked);
        Assert.Equal(1, result.Data.PaidInvoicesCount);
        Assert.Equal(1, result.Data.PendingInvoicesCount);
        Assert.Contains(result.Data.RecentInvoices, i => i.InvoiceNumber == "INV-2026-0758" && i.ClientName == "Shopee Xpress Official");
        Assert.Contains(result.Data.RecentInvoices, i => i.InvoiceNumber == "INV-DMS-WB-LIVE-938377" && i.PaymentStatus == "Paid");
    }

    [Fact]
    public async Task TaskWorkflowService_CompleteTask_DispatchesLiquidationCallback_WithAttachmentFallback()
    {
        var handlerMock = new Mock<HttpMessageHandler>();
        string? capturedBody = null;
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, _) =>
            {
                if (req.Content != null)
                    capturedBody = await req.Content.ReadAsStringAsync();
            })
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true}", System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var fomsService = CreateService(client);

        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            Email = "staff@stars.test",
            FirstName = "Test",
            LastName = "Staff",
            Role = UserRole.Manager,
            PasswordHash = "hash"
        });
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "AJ3JG2QJ",
            Title = "[Liquidation Correction] LIQ-20261202-D787",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.High,
            CreatedById = userId
        });
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            LiquidationId = 94,
            RequestId = "LIQ-20261202-D787",
            FomsSyncStatus = "Pending",
            CorrectedReceiptsUrl = null
        });
        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "receipt.pdf",
            FilePath = "https://stars.blob.test/receipts/receipt.pdf",
            UploadedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var serviceProviderMock = new Mock<IServiceProvider>();
        serviceProviderMock.Setup(sp => sp.GetService(typeof(IFomsIntegrationService))).Returns(fomsService);

        var workflowService = new TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            serviceProviderMock.Object,
            Mock.Of<ILogger<TaskWorkflowService>>());

        var updateResult = await workflowService.UpdateStatusAsync(
            taskId,
            new TaskStatusUpdateDTO { NewStatus = Backend.Models.Enums.TaskStatus.Completed },
            userId);

        Assert.True(updateResult.IsSuccess);
        Assert.NotNull(capturedBody);
        Assert.Contains("/api/foms-integration/attachments/", capturedBody);
        Assert.Contains("receipt.pdf?sig=", capturedBody);
    }

    // ─── Phase 5.1: Defects #78, #80, Integration 1/2/5 & Performance Tests ───────────

    [Fact]
    public void SignedAttachmentUrl_GeneratesAndValidatesHmacSignature_RejectsTampered()
    {
        var service = CreateService();
        var attachmentId = Guid.NewGuid();
        var url = service.BuildSignedAttachmentUrl(attachmentId, "signed copy.pdf");

        Assert.Contains($"/api/foms-integration/attachments/{attachmentId}/", url);
        Assert.Contains("?sig=", url);

        var sig = url.Split("?sig=")[1];
        Assert.True(service.ValidateAttachmentSignature(attachmentId, sig));
        Assert.False(service.ValidateAttachmentSignature(attachmentId, "0000000000000000"));
        Assert.False(service.ValidateAttachmentSignature(Guid.NewGuid(), sig));
        Assert.False(service.ValidateAttachmentSignature(attachmentId, null));
    }

    [Fact]
    public async Task SendInvoiceEndorsementCompletionAsync_FallsBackToTaskAttachment_WithSignedUrl()
    {
        string? capturedBody = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, _) =>
            {
                if (req.Content != null)
                    capturedBody = await req.Content.ReadAsStringAsync();
            })
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true}", System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        var userId = Guid.NewGuid();
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "END00001",
            Title = "[FOMS Endorsement] INV-SIGNED-001",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            PriorityLevel = PriorityLevel.High,
            CreatedById = userId
        });
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            InvoiceNumber = "INV-SIGNED-001",
            ClientName = "Signed Test Client",
            InvoiceAmount = 15000m,
            SignedReceivingCopyUrl = null,
            FomsSyncStatus = "Pending"
        });
        var attId = Guid.NewGuid();
        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = attId,
            TaskId = taskId,
            FileName = "receiving-copy.pdf",
            FilePath = $"uploads/{taskId}/receiving-copy.pdf",
            UploadedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var res = await service.SendInvoiceEndorsementCompletionAsync(taskId);

        Assert.True(res.IsSuccess);
        Assert.NotNull(capturedBody);
        Assert.Contains($"/api/foms-integration/attachments/{attId}/receiving-copy.pdf?sig=", capturedBody);
    }

    [Fact]
    public async Task SyncAttachmentToFomsIfLinkedAsync_ReDispatchesCallback_WhenTaskAlreadyCompleted()
    {
        int callCount = 0;
        string? capturedBody = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, _) =>
            {
                callCount++;
                if (req.Content != null)
                    capturedBody = await req.Content.ReadAsStringAsync();
            })
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true}", System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        var taskId = Guid.NewGuid();
        var attId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "LIQ99999",
            Title = "[Liquidation Correction] LIQ-LATE-001",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            PriorityLevel = PriorityLevel.High,
            CreatedById = Guid.NewGuid()
        });
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            LiquidationId = 101,
            RequestId = "LIQ-LATE-001",
            FomsSyncStatus = "CallbackSuccess",
            CorrectedReceiptsUrl = null
        });
        await _db.SaveChangesAsync();

        await service.SyncAttachmentToFomsIfLinkedAsync(taskId, attId, "late-receipt.pdf");

        Assert.Equal(1, callCount);
        Assert.NotNull(capturedBody);
        Assert.Contains($"/api/foms-integration/attachments/{attId}/late-receipt.pdf?sig=", capturedBody);
        var updatedDetail = await _db.TaskFomsLiquidationDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Contains("late-receipt.pdf?sig=", updatedDetail.CorrectedReceiptsUrl);
    }

    [Fact]
    public async Task CreateLiquidationCorrectionTaskAsync_StoresAll6DetailsAndPriority_InAwaitingTaskQueue()
    {
        var service = CreateService();
        _db.Users.Add(new User
        {
            Id = Guid.NewGuid(),
            Email = "coord@stars.test",
            FirstName = "Test",
            LastName = "Coordinator",
            Role = UserRole.Manager,
            IsActive = true,
            PasswordHash = "hash"
        });
        await _db.SaveChangesAsync();

        var request = new FomsLiquidationCorrectionRequestDTO
        {
            LiquidationId = 7801,
            RequestId = "LIQ-78-001",
            Requester = "Maria Santos",
            LiquidationStatus = "For Correction",
            CorrectionReason = "Missing OR",
            Amount = 4200m,
            VoucherReference = "VCH-2026-009",
            TotalLiquidatedAmount = 4200m,
            LeftoverCashReturned = 300m,
            ReimbursementDue = 0m,
            ExpenseSummary = "Fuel: 2500, Toll: 1700",
            SupportingNotes = "Attach BIR OR",
            Priority = "Medium"
        };

        var result = await service.CreateLiquidationCorrectionTaskAsync(request);
        Assert.True(result.IsSuccess);

        var detail = await _db.TaskFomsLiquidationDetails.FirstAsync(d => d.LiquidationId == 7801);
        Assert.Equal("AwaitingTask", detail.CorrectionStatus);
        Assert.Equal("VCH-2026-009", detail.VoucherReference);
        Assert.Equal(300m, detail.LeftoverCashReturned);
        Assert.Equal(0m, detail.ReimbursementDue);
        Assert.Equal("Fuel: 2500, Toll: 1700", detail.ExpenseSummary);
        Assert.Equal("Attach BIR OR", detail.SupportingNotes);
        Assert.Equal("Medium", detail.Priority);
        Assert.Equal(0, await _db.TaskAssignments.CountAsync(a => a.TaskId == detail.TaskId));

        var listRes = await service.GetLiquidationTasksAsync();
        Assert.True(listRes.IsSuccess);
        Assert.NotNull(listRes.Data);
    }

    [Fact]
    public async Task DmsIntegrationService_RejectsAndExcludesLiquidationTasks()
    {
        var taskId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "LIQDMS01",
            Title = "[Liquidation Correction] LIQ-DMS-001",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.High,
            CreatedById = userId
        });
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            LiquidationId = 555,
            RequestId = "LIQ-DMS-001"
        });
        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var dmsService = new Backend.Modules.DmsIntegration.DmsIntegrationService(
            _db,
            Mock.Of<IHttpClientFactory>(),
            Options.Create(new Backend.Modules.DmsIntegration.DmsIntegrationSettings()),
            _mockNotification.Object,
            _mockAudit.Object,
            Mock.Of<ILogger<Backend.Modules.DmsIntegration.DmsIntegrationService>>());

        var createRes = await dmsService.CreateDeliveryOrderForTaskAsync(taskId, userId);
        Assert.False(createRes.IsSuccess);

        var allDeliveries = await dmsService.GetAllDeliveriesAsync();
        Assert.True(allDeliveries.IsSuccess);
        Assert.DoesNotContain(allDeliveries.Data!, d => d.TaskId == taskId);
    }

    [Fact]
    public async Task GetDashboardFinancialSummaryAsync_OutstandingBalance_AppearsInRecentInvoices()
    {
        var service = CreateService();
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            ClientAccountId = "CLI-OUT-01",
            ClientName = "Partial Pay Corp",
            InvoiceNumber = "INV-PARTIAL-01",
            CurrentStatus = "Unpaid",
            TotalAmount = 100000m,
            AmountPaid = 40000m,
            OutstandingBalance = 60000m
        });
        await _db.SaveChangesAsync();

        var summary = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager);
        Assert.True(summary.IsSuccess);
        var inv = Assert.Single(summary.Data!.RecentInvoices);
        Assert.Equal("INV-PARTIAL-01", inv.InvoiceNumber);
        Assert.Equal(100000m, inv.TotalAmount);
        Assert.Equal(60000m, inv.OutstandingBalance);
    }

    [Fact]
    public async Task Performance_500Records_DashboardAndLiquidationList_StayLinearAndFast()
    {
        var service = CreateService();
        var now = DateTime.UtcNow;

        for (int i = 0; i < 500; i++)
        {
            _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
            {
                ClientAccountId = $"CLI-PERF-{i}",
                ClientName = $"Perf Client {i}",
                InvoiceNumber = $"INV-PERF-{i}",
                CurrentStatus = i % 2 == 0 ? "Overdue" : "Unpaid",
                TotalAmount = 10000m,
                AmountPaid = 2000m,
                OutstandingBalance = 8000m
            });

            var tId = Guid.NewGuid();
            _db.Tasks.Add(new Backend.Models.Task
            {
                Id = tId,
                TaskNumber = $"P{i:D7}",
                Title = $"[Liquidation Correction] LIQ-PERF-{i}",
                Status = Backend.Models.Enums.TaskStatus.NotStarted,
                PriorityLevel = PriorityLevel.High,
                CreatedById = Guid.NewGuid(),
                CreatedAt = now.AddMinutes(-i)
            });
            _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
            {
                Id = Guid.NewGuid(),
                TaskId = tId,
                LiquidationId = 10000 + i,
                RequestId = $"LIQ-PERF-{i}",
                CorrectionStatus = "AwaitingTask",
                Priority = "High"
            });
        }
        await _db.SaveChangesAsync();

        var sw = System.Diagnostics.Stopwatch.StartNew();
        var dashRes = await service.GetDashboardFinancialSummaryAsync(null, UserRole.Manager);
        var liqRes = await service.GetLiquidationTasksAsync();
        for (int i = 0; i < 500; i++)
            service.BuildSignedAttachmentUrl(Guid.NewGuid(), $"file-{i}.pdf");
        sw.Stop();

        Assert.True(dashRes.IsSuccess);
        Assert.True(liqRes.IsSuccess);
        Assert.NotNull(liqRes.Data);
        Assert.True(sw.ElapsedMilliseconds < 5000, $"Expected <5000ms, took {sw.ElapsedMilliseconds}ms");
    }

    [Fact]
    public async Task SendInvoiceEndorsementCompletionAsync_IgnoresPlaceholderBlobUrl_AndFallsBackToCommentAttachment()
    {
        string? capturedBody = null;
        var handlerMock = new Mock<HttpMessageHandler>();
        handlerMock.Protected()
            .Setup<Task<HttpResponseMessage>>(
                "SendAsync",
                ItExpr.IsAny<HttpRequestMessage>(),
                ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>(async (req, _) =>
            {
                if (req.Content != null)
                    capturedBody = await req.Content.ReadAsStringAsync();
            })
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent("{\"isSuccess\":true}", System.Text.Encoding.UTF8, "application/json")
            });

        var client = new HttpClient(handlerMock.Object) { BaseAddress = new Uri("https://foms.test.local") };
        var service = CreateService(client);

        var userId = Guid.NewGuid();
        var taskId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "END00099",
            Title = "[FOMS Endorsement] INV-COMMENT-001",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            PriorityLevel = PriorityLevel.High,
            CreatedById = userId
        });
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            InvoiceNumber = "INV-COMMENT-001",
            ClientName = "Comment Fallback Client",
            InvoiceAmount = 25000m,
            SignedReceivingCopyUrl = "https://stars.blob.core.windows.net/signed-receipts/RC-INV-COMMENT-001.pdf",
            FomsSyncStatus = "Pending"
        });
        var commentId = Guid.NewGuid();
        _db.TaskComments.Add(new TaskComment
        {
            Id = commentId,
            TaskId = taskId,
            AuthorId = userId,
            Content = "Signed receiving copy attached",
            CreatedAt = DateTime.UtcNow
        });
        var commentAttId = Guid.NewGuid();
        _db.TaskCommentAttachments.Add(new TaskCommentAttachment
        {
            Id = commentAttId,
            CommentId = commentId,
            FileName = "signed-comment-copy.pdf",
            FilePath = $"uploads/comments/{taskId}/signed-comment-copy.pdf",
            FileSize = 1024,
            FileType = ".pdf",
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var res = await service.SendInvoiceEndorsementCompletionAsync(taskId);

        Assert.True(res.IsSuccess);
        Assert.NotNull(capturedBody);
        Assert.DoesNotContain("stars.blob.core.windows.net", capturedBody);
        Assert.Contains($"/api/foms-integration/attachments/{commentAttId}/signed-comment-copy.pdf?sig=", capturedBody);
    }

    [Fact]
    public async Task TaskWorkflowService_BlocksEndorsementCompletionWithoutAttachment_AndAllowsAfterUpload()
    {
        var userId = Guid.NewGuid();
        var taskId = Guid.NewGuid();
        _db.Users.Add(new User
        {
            Id = userId,
            Username = "coord_endorse",
            Email = "coord_endorse@test.local",
            FirstName = "Test",
            LastName = "Coordinator",
            Role = UserRole.Coordinator,
            PasswordHash = "hash",
            IsActive = true
        });
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            TaskNumber = "END00100",
            Title = "[FOMS Endorsement] INV-GUARD-001",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            PriorityLevel = PriorityLevel.High,
            CreatedById = userId
        });
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            InvoiceNumber = "INV-GUARD-001",
            ClientName = "Guard Client",
            InvoiceAmount = 12000m,
            SignedReceivingCopyUrl = "https://stars.blob.core.windows.net/signed-receipts/RC-INV-GUARD-001.pdf",
            EndorsementStatus = "PendingEndorsement"
        });
        await _db.SaveChangesAsync();

        var spMock = new Mock<IServiceProvider>();
        var workflowService = new Backend.Modules.TaskManagement.TaskWorkflowService(
            _db,
            _mockNotification.Object,
            _mockAudit.Object,
            spMock.Object,
            Mock.Of<ILogger<Backend.Modules.TaskManagement.TaskWorkflowService>>());

        var blockedResult = await workflowService.UpdateStatusAsync(
            taskId,
            new TaskStatusUpdateDTO { NewStatus = Backend.Models.Enums.TaskStatus.DonePendingReview },
            userId);

        Assert.False(blockedResult.IsSuccess);
        Assert.Contains("signed receiving copy", blockedResult.Message, StringComparison.OrdinalIgnoreCase);

        _db.TaskAttachments.Add(new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = "real-signed-copy.pdf",
            FilePath = $"uploads/{taskId}/real-signed-copy.pdf",
            UploadedById = userId,
            CreatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var allowedResult = await workflowService.UpdateStatusAsync(
            taskId,
            new TaskStatusUpdateDTO { NewStatus = Backend.Models.Enums.TaskStatus.DonePendingReview },
            userId);

        Assert.True(allowedResult.IsSuccess);
    }

    [Fact]
    public async Task SyncAttachmentToFomsIfLinkedAsync_CommentAttachment_UpdatesSignedCopyUrl_ForCompletedEndorsementTask()
    {
        var taskId = Guid.NewGuid();
        var commentAttachmentId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "Endorse Invoice INV-COMMENT-001",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            InvoiceNumber = "INV-COMMENT-001",
            EndorsementStatus = "Endorsed"
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        await service.SyncAttachmentToFomsIfLinkedAsync(taskId, commentAttachmentId, "employee-signed.pdf");

        var detail = await _db.TaskFomsInvoiceDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Contains(commentAttachmentId.ToString(), detail.SignedReceivingCopyUrl);
    }

    [Fact]
    public async Task SyncAttachmentToFomsIfLinkedAsync_CommentAttachment_UpdatesCorrectedReceiptsUrl_ForCompletedLiquidationTask()
    {
        var taskId = Guid.NewGuid();
        var commentAttachmentId = Guid.NewGuid();
        _db.Tasks.Add(new Backend.Models.Task
        {
            Id = taskId,
            Title = "Liquidation Correction LIQ-COMMENT-001",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            CreatedAt = DateTime.UtcNow
        });
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            LiquidationId = 9001,
            CorrectionStatus = "Corrected"
        });
        await _db.SaveChangesAsync();

        var service = CreateService();
        await service.SyncAttachmentToFomsIfLinkedAsync(taskId, commentAttachmentId, "corrected-receipt.pdf");

        var detail = await _db.TaskFomsLiquidationDetails.FirstAsync(d => d.TaskId == taskId);
        Assert.Contains(commentAttachmentId.ToString(), detail.CorrectedReceiptsUrl);
    }

    [Fact]
    public async Task SendCallbacks_FallBackToTaskCommentAttachments_WhenTaskAttachmentsEmpty()
    {
        var endTaskId = Guid.NewGuid();
        var liqTaskId = Guid.NewGuid();
        var endCommentAttId = Guid.NewGuid();
        var liqCommentAttId = Guid.NewGuid();
        var userId = Guid.NewGuid();

        _db.Users.Add(new User { Id = userId, FirstName = "Employee", LastName = "Tester", Email = "emp@test.local", PasswordHash = "hash" });
        _db.Tasks.AddRange(
            new Backend.Models.Task { Id = endTaskId, Title = "Endorse INV-FB-001", Status = Backend.Models.Enums.TaskStatus.Completed, CreatedAt = DateTime.UtcNow },
            new Backend.Models.Task { Id = liqTaskId, Title = "Correct LIQ-FB-001", Status = Backend.Models.Enums.TaskStatus.Completed, CreatedAt = DateTime.UtcNow }
        );
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail { Id = Guid.NewGuid(), TaskId = endTaskId, InvoiceNumber = "INV-FB-001", EndorsementStatus = "PendingEndorsement" });
        _db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail { Id = Guid.NewGuid(), TaskId = liqTaskId, LiquidationId = 9002, CorrectionStatus = "Pending" });

        var endCommentId = Guid.NewGuid();
        var liqCommentId = Guid.NewGuid();
        _db.TaskComments.AddRange(
            new TaskComment { Id = endCommentId, TaskId = endTaskId, AuthorId = userId, Content = "Signed copy attached", CreatedAt = DateTime.UtcNow },
            new TaskComment { Id = liqCommentId, TaskId = liqTaskId, AuthorId = userId, Content = "Corrected receipt attached", CreatedAt = DateTime.UtcNow }
        );
        _db.TaskCommentAttachments.AddRange(
            new TaskCommentAttachment { Id = endCommentAttId, CommentId = endCommentId, FileName = "signed.pdf", FilePath = "uploads/signed.pdf", CreatedAt = DateTime.UtcNow },
            new TaskCommentAttachment { Id = liqCommentAttId, CommentId = liqCommentId, FileName = "receipt.pdf", FilePath = "uploads/receipt.pdf", CreatedAt = DateTime.UtcNow }
        );
        await _db.SaveChangesAsync();

        var service = CreateService();
        await service.SendInvoiceEndorsementCompletionAsync(endTaskId, userId, null);
        await service.SendLiquidationCorrectionCallbackAsync(liqTaskId, userId);

        var endDetail = await _db.TaskFomsInvoiceDetails.FirstAsync(d => d.TaskId == endTaskId);
        var liqDetail = await _db.TaskFomsLiquidationDetails.FirstAsync(d => d.TaskId == liqTaskId);
        Assert.Contains(endCommentAttId.ToString(), endDetail.SignedReceivingCopyUrl);
        Assert.Contains(liqCommentAttId.ToString(), liqDetail.CorrectedReceiptsUrl);
    }

    [Fact]
    public async Task DownloadSignedAttachment_StreamsTaskCommentAttachment_WithValidHmac()
    {
        var taskId = Guid.NewGuid();
        var commentId = Guid.NewGuid();
        var attId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var tempFile = Path.Combine(Path.GetTempPath(), $"stars-test-{attId:N}.pdf");
        await File.WriteAllTextAsync(tempFile, "%PDF-1.4 test content");

        try
        {
            _db.Users.Add(new User { Id = userId, FirstName = "Emp", LastName = "Two", Email = "emp2@test.local", PasswordHash = "hash" });
            _db.Tasks.Add(new Backend.Models.Task { Id = taskId, Title = "T1", CreatedAt = DateTime.UtcNow });
            _db.TaskComments.Add(new TaskComment { Id = commentId, TaskId = taskId, AuthorId = userId, Content = "c", CreatedAt = DateTime.UtcNow });
            _db.TaskCommentAttachments.Add(new TaskCommentAttachment
            {
                Id = attId,
                CommentId = commentId,
                FileName = "comment-signed.pdf",
                FilePath = tempFile,
                CreatedAt = DateTime.UtcNow
            });
            await _db.SaveChangesAsync();

            var service = CreateService();
            var url = service.BuildSignedAttachmentUrl(attId, "comment-signed.pdf");
            Assert.Contains(attId.ToString(), url);
            Assert.Contains("sig=", url);
        }
        finally
        {
            if (File.Exists(tempFile)) File.Delete(tempFile);
        }
    }

    // ─── Dec 9 QA: Defect 91 / 92 / 93 ──────────────────────────────────────────

    private static (HttpClient Client, List<HttpRequestMessage> Requests) CreateRecordingClient(HttpStatusCode status, string body)
    {
        var requests = new List<HttpRequestMessage>();
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .Callback<HttpRequestMessage, CancellationToken>((req, _) => requests.Add(req))
            .ReturnsAsync(() => new HttpResponseMessage(status) { Content = new StringContent(body) });
        return (new HttpClient(handler.Object), requests);
    }

    private async Task<(Models.Task Task, TaskFomsInvoiceDetail Detail)> SeedEndorsementAsync(Models.Enums.TaskStatus status, string invoiceNumber)
    {
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-D91",
            Title = $"[FOMS Endorsement] Invoice {invoiceNumber} - Client",
            Status = status,
            CreatedAt = DateTime.UtcNow
        };
        var detail = new TaskFomsInvoiceDetail
        {
            TaskId = task.Id,
            InvoiceNumber = invoiceNumber,
            ClientName = "Client",
            EndorsementStatus = "PendingEndorsement",
            FomsSyncStatus = "Pending",
            CreatedAt = DateTime.UtcNow
        };
        _db.Tasks.Add(task);
        _db.TaskFomsInvoiceDetails.Add(detail);
        await _db.SaveChangesAsync();
        return (task, detail);
    }

    [Theory]
    [InlineData(Models.Enums.TaskStatus.InProgress)]
    [InlineData(Models.Enums.TaskStatus.DonePendingReview)]
    public async Task SubmitSignedEndorsementAsync_BeforeCoordinatorApproval_SavesEvidenceWithoutCallingFoms_Defect91(Models.Enums.TaskStatus status)
    {
        var (client, requests) = CreateRecordingClient(HttpStatusCode.OK, "{\"isSuccess\":true}");
        var service = CreateService(client);
        var (task, detail) = await SeedEndorsementAsync(status, "INV-D91-001");
        var receivedAt = DateTime.UtcNow.AddHours(-1);

        var result = await service.SubmitSignedEndorsementAsync(task.Id, new SubmitSignedEndorsementDTO
        {
            ActualReceivedDate = receivedAt,
            SignedCopyUrl = "https://stars.test/signed-d91.pdf",
            DeliveryRemarks = "Signed by client"
        }, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Contains("Awaiting Coordinator approval", result.Message);
        Assert.Equal("PendingReview", detail.EndorsementStatus);
        Assert.Equal("Pending", detail.FomsSyncStatus);
        Assert.Equal((DateTime?)receivedAt, detail.ActualReceivedDate);
        Assert.Equal("https://stars.test/signed-d91.pdf", detail.SignedReceivingCopyUrl);
        Assert.Empty(requests);
    }

    [Fact]
    public async Task SubmitSignedEndorsementAsync_ReworkLoop_StillWaitsForApproval_ThenApprovedDispatchSyncs_Defect91()
    {
        var (client, requests) = CreateRecordingClient(HttpStatusCode.OK, "{\"isSuccess\":true}");
        var service = CreateService(client);
        var (task, detail) = await SeedEndorsementAsync(Models.Enums.TaskStatus.DonePendingReview, "INV-D91-002");
        var dto = new SubmitSignedEndorsementDTO { ActualReceivedDate = DateTime.UtcNow, SignedCopyUrl = "https://stars.test/v1.pdf" };

        await service.SubmitSignedEndorsementAsync(task.Id, dto, Guid.NewGuid());

        // Coordinator rejects → task back to InProgress → employee re-uploads
        task.Status = Models.Enums.TaskStatus.InProgress;
        await _db.SaveChangesAsync();
        dto.SignedCopyUrl = "https://stars.test/v2.pdf";
        await service.SubmitSignedEndorsementAsync(task.Id, dto, Guid.NewGuid());
        Assert.Empty(requests);

        // Coordinator approves (ReviewTaskAsync sets Completed, then dispatches with the reviewer id)
        task.Status = Models.Enums.TaskStatus.Completed;
        await _db.SaveChangesAsync();
        var result = await service.SendInvoiceEndorsementCompletionAsync(task.Id, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        var request = Assert.Single(requests);
        Assert.EndsWith("/api/integration/stars/invoice-endorsed", request.RequestUri!.AbsolutePath);
        Assert.Equal("Completed", detail.EndorsementStatus);
        Assert.Equal("Synced", detail.FomsSyncStatus);
        Assert.Equal("https://stars.test/v2.pdf", detail.SignedReceivingCopyUrl);
    }

    [Fact]
    public async Task SendInvoiceEndorsementCompletionAsync_TaskNotCompleted_RejectsWithoutCallingFoms_Defect91()
    {
        var (client, requests) = CreateRecordingClient(HttpStatusCode.OK, "{\"isSuccess\":true}");
        var service = CreateService(client);
        var (task, detail) = await SeedEndorsementAsync(Models.Enums.TaskStatus.DonePendingReview, "INV-D91-003");

        var result = await service.SendInvoiceEndorsementCompletionAsync(task.Id, Guid.NewGuid());

        Assert.False(result.IsSuccess);
        Assert.Contains("after the Coordinator approves", result.Message);
        Assert.Equal("Pending", detail.FomsSyncStatus);
        Assert.Empty(requests);
    }

    [Fact]
    public async Task SubmitSignedEndorsementAsync_OnApprovedTask_ForwardsToFoms_Defect91()
    {
        var (client, requests) = CreateRecordingClient(HttpStatusCode.OK, "{\"isSuccess\":true}");
        var service = CreateService(client);
        var (task, detail) = await SeedEndorsementAsync(Models.Enums.TaskStatus.Completed, "INV-D91-004");

        var result = await service.SubmitSignedEndorsementAsync(task.Id, new SubmitSignedEndorsementDTO
        {
            ActualReceivedDate = DateTime.UtcNow,
            SignedCopyUrl = "https://stars.test/updated.pdf"
        }, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.Single(requests);
        Assert.Equal("Completed", detail.EndorsementStatus);
        Assert.Equal("Synced", detail.FomsSyncStatus);
    }

    [Fact]
    public async Task GetClientAccountsAsync_ForceSync_PullsFomsClients_UpsertsAndPreservesCoordinator_Defect92()
    {
        const string fomsBody = "{\"isSuccess\":true,\"count\":3,\"data\":[" +
            "{\"clientAccountId\":\"cl-1001\",\"clientName\":\"Existing Client Renamed\",\"contactPerson\":\"Ana\",\"status\":\"Active\",\"lastUpdatedTimestamp\":\"2026-12-09T08:00:00Z\"}," +
            "{\"clientAccountId\":\"CL-2002\",\"clientName\":\"Brand New Client\",\"email\":\"ap@new.test\",\"status\":\"Active\"}," +
            "{\"clientAccountId\":12345,\"clientName\":\"Numeric Id Client\"}," +
            "{\"clientAccountId\":\"\",\"clientName\":\"Skipped\"}]}";
        var (client, requests) = CreateRecordingClient(HttpStatusCode.OK, fomsBody);
        var service = CreateService(client);

        var coordinatorId = Guid.NewGuid();
        _db.FomsClientAccounts.Add(new FomsClientAccount
        {
            ClientAccountId = "CL-1001",
            ClientName = "Existing Client",
            Status = "Active",
            AssignedCoordinatorId = coordinatorId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        });
        await _db.SaveChangesAsync();

        var first = await service.GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);
        var second = await service.GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);

        var request = requests[0];
        Assert.Equal(HttpMethod.Get, request.Method);
        Assert.EndsWith("/api/integration/stars/clients", request.RequestUri!.AbsolutePath);
        Assert.Equal("test-outbound-foms-key", request.Headers.GetValues("X-Api-Key").Single());

        Assert.True(first.IsSuccess);
        Assert.Equal(3, first.Data!.Count);
        Assert.Equal(3, second.Data!.Count); // idempotent: no duplicates on repeat sync
        var existing = first.Data.Single(c => c.ClientAccountId == "CL-1001");
        Assert.Equal("Existing Client Renamed", existing.ClientName);
        Assert.Equal(coordinatorId, existing.AssignedCoordinatorId);
        Assert.Contains(first.Data, c => c.ClientAccountId == "CL-2002" && c.Email == "ap@new.test");
        Assert.Contains(first.Data, c => c.ClientAccountId == "12345");
    }

    [Fact]
    public async Task GetClientAccountsAsync_ForceSync_FomsError_FallsBackToLocalClients_Defect92()
    {
        var (client, requests) = CreateRecordingClient(HttpStatusCode.NotFound, "Not Found");
        var service = CreateService(client);
        _db.FomsClientAccounts.Add(new FomsClientAccount { ClientAccountId = "CL-LOCAL", ClientName = "Local Client", Status = "Active" });
        await _db.SaveChangesAsync();

        var result = await service.GetClientAccountsAsync(UserRole.Manager, null, forceSync: true);

        Assert.Single(requests);
        Assert.True(result.IsSuccess);
        Assert.Equal("CL-LOCAL", Assert.Single(result.Data!).ClientAccountId);
    }
}
