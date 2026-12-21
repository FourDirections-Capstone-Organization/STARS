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
/// STARS ↔ FOMS QA Dec 21 — Phase 2 (Defects #98, #100, #102): shared test-record filter, authoritative AR
/// reconciliation and total parity, protected collection alerts, and complete client reconciliation.
/// </summary>
public class FomsQaDec21Phase2Tests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    public FomsQaDec21Phase2Tests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsDec21Phase2_{Guid.NewGuid()}")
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

    private static HttpClient Client(string body, HttpStatusCode code = HttpStatusCode.OK)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        return new HttpClient(handler.Object);
    }

    /// <summary>FOMS AR feed shape: <c>{ isSuccess, count, items }</c>.</summary>
    private static string ArFeed(int? declaredCount, params string[] rows)
    {
        var count = declaredCount.HasValue ? $"\"count\":{declaredCount.Value}," : string.Empty;
        return $"{{\"isSuccess\":true,{count}\"items\":[{string.Join(",", rows)}]}}";
    }

    private static string ArRow(string invoice, decimal amount, decimal balance, string status, int dueInDays, string client = "CLI-1", string name = "Client One") =>
        $"{{\"invoiceNumber\":\"{invoice}\",\"clientCode\":\"{client}\",\"clientName\":\"{name}\",\"invoiceAmount\":{amount},"
        + $"\"paidAmount\":{amount - balance},\"outstandingBalance\":{balance},\"status\":\"{status}\","
        + $"\"dueDate\":\"{DateTime.UtcNow.AddDays(dueInDays):yyyy-MM-ddTHH:mm:ssZ}\"}}";

    private FomsIntegrationController CreateController()
    {
        var controller = new FomsIntegrationController(
            CreateService(), _db, Options.Create(_settings), new Mock<IAttachmentService>().Object);
        var http = new DefaultHttpContext
        {
            User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
                new[] { new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()) }, "test"))
        };
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    private async Task<List<JsonElement>> GetAlertsAsync(FomsIntegrationController controller)
    {
        var ok = Assert.IsType<OkObjectResult>(await controller.GetAllCollectionAlerts());
        var json = JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.GetProperty("data").EnumerateArray().Select(e => e.Clone()).ToList();
    }

    private async Task<Models.Task> SeedCollectionTaskAsync(string invoice, Models.Enums.TaskStatus status)
    {
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = $"TK-{Guid.NewGuid():N}"[..10],
            Title = $"[Collection Follow-up] {invoice}",
            Status = status,
            CreatedById = Guid.NewGuid(),
            CreatedAt = DateTime.UtcNow.AddDays(-5)
        };
        _db.Tasks.Add(task);
        _db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail
        {
            TaskId = task.Id, InvoiceNumber = invoice, ClientAccountId = "CLI-1", ClientName = "Client One",
            AmountDue = 500m, RoutedAt = DateTime.UtcNow.AddDays(-5)
        });
        await _db.SaveChangesAsync();
        return task;
    }

    private static FomsOverdueAlertDTO Alert(string invoice, decimal amount = 500m) => new()
    {
        InvoiceNumber = invoice, ClientAccountId = "CLI-1", ClientName = "Client One",
        AmountDue = amount, DaysOverdue = 12, AgingStatus = "1-30"
    };

    // ───────────────────────── 2.1 test-record filter ─────────────────────────

    [Theory]
    [InlineData(null, null, "INV-2026-LIVE-7577", null)]
    [InlineData(null, null, "inv-live-12", null)]
    [InlineData(null, null, "LIQ-2026-LIVE-3", null)]
    [InlineData(null, null, "INV-TEST-9", null)]
    [InlineData(null, null, "PROBE-AR-1", null)]
    [InlineData("CLI-TEST-001", null, null, null)]
    [InlineData("CLI-LIVE-E2E-42", null, null, null)]
    [InlineData(null, "[INTEGRATION-TEST] Horizon", null, null)]
    [InlineData(null, null, null, "[Collection Follow-up] INV-2026-LIVE-9 - Acme")]
    public void IsTestMockFomsRecord_MatchesEveryExplicitE2eMarker(string? account, string? name, string? invoice, string? title)
    {
        Assert.True(FomsIntegrationService.IsTestMockFomsRecord(account, name, invoice, title));
    }

    [Theory]
    [InlineData("CLI-001", "Shopee Xpress Official", "INV-2026-0757", "[Collection Follow-up] INV-2026-0757 - Shopee")]
    [InlineData("ACC-LBC", "LBC Express", "INV-DMS-WB-LIVE-938377", null)]
    [InlineData("CLI-PROBE", "Probe Logistics", "INV-PROBE-1", null)]
    public void IsTestMockFomsRecord_KeepsRealRecords(string? account, string? name, string? invoice, string? title)
    {
        Assert.False(FomsIntegrationService.IsTestMockFomsRecord(account, name, invoice, title));
    }

    [Fact]
    public async Task GetPaymentsAsync_HidesLiveE2eInvoices_LikeTheDashboard()
    {
        _db.FomsClientFinancialStatuses.AddRange(
            new FomsClientFinancialStatus { ClientAccountId = "CLI-1", ClientName = "Real", InvoiceNumber = "INV-2026-0001", CurrentStatus = "Unpaid" },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-1", ClientName = "Real", InvoiceNumber = "INV-2026-LIVE-7577", CurrentStatus = "Unpaid" },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-TEST-1", ClientName = "Fixture", InvoiceNumber = "INV-2026-0002", CurrentStatus = "Unpaid" });
        await _db.SaveChangesAsync();

        var hidden = await CreateService().GetPaymentsAsync(null, UserRole.Manager, 1, 50, null, null);
        var all = await CreateService().GetPaymentsAsync(null, UserRole.Manager, 1, 50, null, null, includeTestData: true);

        Assert.Equal("INV-2026-0001", Assert.Single(hidden.Data!.Items).InvoiceNumber);
        Assert.Equal(3, all.Data!.Total);
    }

    // ───────────────────────── 2.1 AR reconciliation & total parity ─────────────────────────

    [Fact]
    public async Task ArSync_CompleteSnapshot_RemovesStaleAndTestRows_KeepsLiveAlert_AndClampsPaid()
    {
        _db.FomsClientFinancialStatuses.AddRange(
            new FomsClientFinancialStatus { ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-A", CurrentStatus = "Sent", OutstandingBalance = 100m },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-9", ClientName = "Seeded", InvoiceNumber = "INV-DMS-ON-2026-1", CurrentStatus = "Sent", OutstandingBalance = 1_000_000m },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-2026-LIVE-1", CurrentStatus = "Sent", OutstandingBalance = 50m },
            new FomsClientFinancialStatus { ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-ALERT", CurrentStatus = "Overdue",
                InvoiceStatus = FomsIntegrationService.CollectionAlertInvoiceStatus, OutstandingBalance = 70m });
        await _db.SaveChangesAsync();

        var feed = ArFeed(2,
            ArRow("INV-A", 300m, 300m, "Sent", 10),
            ArRow("INV-PAID", 400m, 25m, "Paid", -3)); // FOMS row says Paid but still carries a stale balance
        var summary = await CreateService(Client(feed)).GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        var stored = await _db.FomsClientFinancialStatuses.AsNoTracking().ToListAsync();
        Assert.Equal(new[] { "INV-A", "INV-ALERT", "INV-PAID" }, stored.Select(s => s.InvoiceNumber).OrderBy(x => x).ToArray());
        Assert.Equal(0m, stored.Single(s => s.InvoiceNumber == "INV-PAID").OutstandingBalance);
        Assert.Equal(300m + 70m, summary.Data!.TotalOutstandingBalance);
    }

    [Theory]
    [InlineData(5)]     // declared count does not match the rows
    [InlineData(null)]  // no declared count at all
    public async Task ArSync_IncompleteSnapshot_DeletesNothing(int? declaredCount)
    {
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-KEEP", CurrentStatus = "Sent", OutstandingBalance = 10m
        });
        await _db.SaveChangesAsync();

        await CreateService(Client(ArFeed(declaredCount, ArRow("INV-A", 300m, 300m, "Sent", 10))))
            .GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        Assert.True(await _db.FomsClientFinancialStatuses.AnyAsync(s => s.InvoiceNumber == "INV-KEEP"));
    }

    [Fact]
    public async Task ArSync_HttpError_DeletesNothing()
    {
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-KEEP", CurrentStatus = "Sent", OutstandingBalance = 10m
        });
        await _db.SaveChangesAsync();

        var result = await CreateService(Client("boom", HttpStatusCode.InternalServerError)).GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        Assert.True(result.IsSuccess);
        Assert.Equal(10m, result.Data!.TotalOutstandingBalance);
    }

    [Fact]
    public async Task Dashboard_WithLiveArRows_DoesNotAddTaskTableAmountsOnTop()
    {
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-A", CurrentStatus = "Sent", OutstandingBalance = 1_000m
        });
        var task = new Models.Task { Id = Guid.NewGuid(), TaskNumber = "TK-1", Title = "[FOMS Endorsement] INV-B - Other", Status = Models.Enums.TaskStatus.InProgress, Deadline = DateTime.UtcNow.AddDays(-1) };
        _db.Tasks.Add(task);
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail { TaskId = task.Id, InvoiceNumber = "INV-B", ClientName = "Other", InvoiceAmount = 5_000m, EndorsementStatus = "PendingEndorsement", DueDate = DateTime.UtcNow.AddDays(-1) });
        await _db.SaveChangesAsync();
        await SeedCollectionTaskAsync("INV-C", Models.Enums.TaskStatus.InProgress);

        var summary = (await CreateService().GetDashboardFinancialSummaryAsync(null, UserRole.Manager)).Data!;

        Assert.Equal(1_000m, summary.TotalOutstandingBalance);
        Assert.Equal(0m, summary.TotalOverdueBalance);
        Assert.Equal(1, summary.TotalInvoicesTracked);
        Assert.Single(summary.TopOutstandingClients);
    }

    [Fact]
    public async Task Dashboard_WithoutArRows_StillFallsBackToTaskTables()
    {
        var task = new Models.Task { Id = Guid.NewGuid(), TaskNumber = "TK-1", Title = "[FOMS Endorsement] INV-B - Other", Status = Models.Enums.TaskStatus.InProgress, Deadline = DateTime.UtcNow.AddDays(5) };
        _db.Tasks.Add(task);
        _db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail { TaskId = task.Id, InvoiceNumber = "INV-B", ClientName = "Other", InvoiceAmount = 5_000m, EndorsementStatus = "PendingEndorsement", DueDate = DateTime.UtcNow.AddDays(5) });
        await _db.SaveChangesAsync();

        var summary = (await CreateService().GetDashboardFinancialSummaryAsync(null, UserRole.Manager)).Data!;

        Assert.Equal(5_000m, summary.TotalOutstandingBalance);
    }

    // ───────────────────────── 2.2 protected collection alerts (Defect #102) ─────────────────────────

    [Fact]
    public async Task OverdueAlert_SurvivesLiveArPull_AndShowsDespitePriorCompletedTask()
    {
        await SeedCollectionTaskAsync("INV-OD-1", Models.Enums.TaskStatus.Completed);
        var staged = await CreateService().ProcessOverdueAlertWebhookAsync(Alert("INV-OD-1"));
        Assert.True(staged.IsSuccess);

        // FOMS still lists the invoice as Pending Endorsement with a future due date.
        var feed = ArFeed(1, ArRow("INV-OD-1", 500m, 500m, "Pending Endorsement", 20));
        await CreateService(Client(feed)).GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        var row = await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-1");
        Assert.Equal(FomsIntegrationService.CollectionAlertInvoiceStatus, row.InvoiceStatus);
        Assert.Equal("Overdue", row.CurrentStatus);
        Assert.Equal("Overdue", row.DueStatus);
        Assert.True(row.NextDueDate < DateTime.UtcNow);

        var alerts = await GetAlertsAsync(CreateController());
        var pending = Assert.Single(alerts, a => a.GetProperty("id").GetString()!.StartsWith("pending-ar-"));
        Assert.Equal("INV-OD-1", pending.GetProperty("invoiceNumber").GetString());
        Assert.Equal("Awaiting Task", pending.GetProperty("taskStatus").GetString());
        Assert.True(pending.GetProperty("daysOverdue").GetInt32() > 0);
    }

    [Fact]
    public async Task OverdueAlert_ClearedWhenFomsReportsInvoicePaid()
    {
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert("INV-OD-2"));

        await CreateService(Client(ArFeed(1, ArRow("INV-OD-2", 500m, 0m, "Paid", -10))))
            .GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        var row = await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-2");
        Assert.NotEqual(FomsIntegrationService.CollectionAlertInvoiceStatus, row.InvoiceStatus);
        Assert.Equal(0m, row.OutstandingBalance);
        Assert.DoesNotContain(await GetAlertsAsync(CreateController()), a => a.GetProperty("id").GetString()!.StartsWith("pending-ar-"));
    }

    [Fact]
    public async Task CollectionAlerts_ActiveTaskShadowsPendingRow_AndLinkConsumesAlertMarker()
    {
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert("INV-OD-3"));
        var task = await SeedCollectionTaskAsync("INV-OD-3-OTHER", Models.Enums.TaskStatus.InProgress);
        var controller = CreateController();

        Assert.IsType<OkObjectResult>(await controller.LinkTaskToCollection(new LinkCollectionTaskDTO { TaskId = task.Id, InvoiceNumber = "INV-OD-3" }));

        var row = await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-3");
        Assert.Equal("Overdue", row.InvoiceStatus);
        var alerts = await GetAlertsAsync(controller);
        Assert.DoesNotContain(alerts, a => a.GetProperty("id").GetString()!.StartsWith("pending-ar-"));
        Assert.Contains(alerts, a => a.GetProperty("invoiceNumber").GetString() == "INV-OD-3" && a.GetProperty("starsTaskId").GetString() == task.Id.ToString());

        // After that task completes, the plain overdue row stays hidden (no resurfacing) ...
        var tracked = await _db.Tasks.SingleAsync(t => t.Id == task.Id);
        tracked.Status = Models.Enums.TaskStatus.Completed;
        await _db.SaveChangesAsync();
        Assert.DoesNotContain(await GetAlertsAsync(controller), a => a.GetProperty("id").GetString()!.StartsWith("pending-ar-"));

        // ... until FOMS pushes a fresh alert, which is never shadowed by the completed task.
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert("INV-OD-3"));
        Assert.Contains(await GetAlertsAsync(controller), a => a.GetProperty("id").GetString()!.StartsWith("pending-ar-"));
    }

    [Fact]
    public async Task PaymentWebhook_UnpaidUpdate_KeepsStagedAlertMarker()
    {
        var service = CreateService();
        await service.ProcessOverdueAlertWebhookAsync(Alert("INV-OD-4"));

        await service.ProcessPaymentStatusWebhookAsync(new FomsPaymentStatusDTO
        {
            ClientAccountId = "CLI-1", ClientName = "Client One", InvoiceNumber = "INV-OD-4", InvoiceStatus = "Sent",
            PaymentStatus = "PartiallyPaid", CurrentStatus = "PartiallyPaid", TotalAmount = 500m, AmountPaid = 100m, OutstandingBalance = 400m
        });

        var row = await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-4");
        Assert.Equal(FomsIntegrationService.CollectionAlertInvoiceStatus, row.InvoiceStatus);
        Assert.Equal(400m, row.OutstandingBalance);
    }

    // ───────────────────────── 2.3 client reconciliation (Defect #100) ─────────────────────────

    [Fact]
    public async Task BatchClientSync_169Clients_MatchesFomsCounts_AndDropsTestAndRedundantRows()
    {
        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-001", ClientName = "Client 1", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "cli-001", ClientName = "Client 1 dup", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-LIVE-E2E-7", ClientName = "E2E Client", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "[INTEGRATION-TEST]-3", ClientName = "Fixture", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-LEGACY-9", ClientName = "Legacy", Status = "Active" });
        await _db.SaveChangesAsync();

        var batch = Enumerable.Range(1, 169).Select(i => new FomsClientSyncDTO
        {
            ClientAccountId = $"CLI-{i:D3}", ClientName = $"Client {i}", Status = i > 166 ? "Inactive" : "Active"
        }).ToList();

        var result = await CreateService().ProcessClientBatchSyncWebhookAsync(new FomsClientBatchSyncDTO { Clients = batch });
        var listed = (await CreateService().GetClientAccountsAsync(UserRole.Manager, null, includeTestData: true)).Data!;

        Assert.True(result.IsSuccess);
        Assert.Equal(169, listed.Count);
        Assert.Equal(166, listed.Count(c => c.Status == "Active"));
        Assert.Equal(3, listed.Count(c => c.Status == "Inactive"));
    }

    [Fact]
    public async Task BatchClientSync_WithMalformedRow_UpsertsButDeletesNothing()
    {
        _db.FomsClientAccounts.Add(new FomsClientAccount { ClientAccountId = "CLI-KEEP", ClientName = "Keep", Status = "Active" });
        await _db.SaveChangesAsync();

        await CreateService().ProcessClientBatchSyncWebhookAsync(new FomsClientBatchSyncDTO
        {
            Clients = new()
            {
                new FomsClientSyncDTO { ClientAccountId = "CLI-NEW", ClientName = "New", Status = "Active" },
                new FomsClientSyncDTO { ClientAccountId = "", ClientName = "No id" }
            }
        });

        var ids = await _db.FomsClientAccounts.AsNoTracking().Select(c => c.ClientAccountId).ToListAsync();
        Assert.Contains("CLI-KEEP", ids);
        Assert.Contains("CLI-NEW", ids);
    }
}
