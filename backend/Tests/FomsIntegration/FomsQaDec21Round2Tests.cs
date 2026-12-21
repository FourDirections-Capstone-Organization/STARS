using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Moq.Protected;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;
using Xunit;

namespace Backend.Tests.FomsIntegration;

/// <summary>
/// STARS ↔ FOMS QA Dec 21 Round 2 — Defect #99: a collection task completed with an outcome consumes every staged
/// FOMS <c>CollectionAlert</c> marker, so the invoice is listed only under "Completed Collection Routes" and never again
/// under "Awaiting STARS Task", unless FOMS pushes a genuinely newer alert afterwards (Defect #102 regression).
/// </summary>
public class FomsQaDec21Round2Tests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    public FomsQaDec21Round2Tests()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsDec21Round2_{Guid.NewGuid()}")
            .Options);
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    // ───────────────────────── helpers ─────────────────────────

    private FomsIntegrationService CreateService(HttpStatusCode fomsResponse = HttpStatusCode.OK)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(fomsResponse) { Content = new StringContent("{\"isSuccess\":true}", Encoding.UTF8, "application/json") });
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName))
            .Returns(() => new HttpClient(handler.Object, disposeHandler: false));
        return new FomsIntegrationService(
            _db, factory.Object, Options.Create(_settings),
            new Mock<INotificationService>().Object, new Mock<IAuditLogService>().Object,
            new Mock<ILogger<FomsIntegrationService>>().Object);
    }

    private FomsIntegrationController CreateController()
    {
        var controller = new FomsIntegrationController(
            CreateService(), _db, Options.Create(_settings), new Mock<IAttachmentService>().Object);
        controller.ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new System.Security.Claims.ClaimsPrincipal(new System.Security.Claims.ClaimsIdentity(
                    new[] { new System.Security.Claims.Claim(System.Security.Claims.ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()) }, "test"))
            }
        };
        return controller;
    }

    private async Task<List<JsonElement>> GetAlertsAsync()
    {
        var ok = Assert.IsType<OkObjectResult>(await CreateController().GetAllCollectionAlerts());
        var json = JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.GetProperty("data").EnumerateArray().Select(e => e.Clone()).ToList();
    }

    private static bool IsAwaitingTask(JsonElement alert, string invoice) =>
        alert.GetProperty("id").GetString()!.StartsWith("pending-ar-") &&
        string.Equals(alert.GetProperty("invoiceNumber").GetString(), invoice, StringComparison.OrdinalIgnoreCase);

    private static bool IsCompletedRoute(JsonElement alert, string invoice, Guid taskId) =>
        string.Equals(alert.GetProperty("invoiceNumber").GetString(), invoice, StringComparison.OrdinalIgnoreCase) &&
        alert.TryGetProperty("starsTaskId", out var id) && id.GetString() == taskId.ToString() &&
        alert.GetProperty("taskStatus").GetString() == nameof(Models.Enums.TaskStatus.Completed);

    private async Task<Models.Task> SeedCollectionTaskAsync(string invoice, Models.Enums.TaskStatus status = Models.Enums.TaskStatus.InProgress)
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
            TaskId = task.Id, InvoiceNumber = invoice, ClientAccountId = "CLI-R2", ClientName = "Round Two Trading",
            AmountDue = 500m, RoutedAt = DateTime.UtcNow.AddDays(-5)
        });
        await _db.SaveChangesAsync();
        return task;
    }

    private static FomsOverdueAlertDTO Alert(string invoice) => new()
    {
        InvoiceNumber = invoice, ClientAccountId = "CLI-R2", ClientName = "Round Two Trading",
        AmountDue = 500m, DaysOverdue = 12, AgingStatus = "1-30"
    };

    /// <summary>A second staged row for the same invoice (e.g. a legacy duplicate or different casing).</summary>
    private async Task AddDuplicateStagedAlertAsync(string invoice)
    {
        _db.FomsClientFinancialStatuses.Add(new FomsClientFinancialStatus
        {
            Id = Guid.NewGuid(), ClientAccountId = "CLI-R2-DUP", ClientName = "Round Two Trading", InvoiceNumber = invoice.ToLowerInvariant(),
            InvoiceStatus = FomsIntegrationService.CollectionAlertInvoiceStatus, CurrentStatus = "Overdue", DueStatus = "Overdue",
            TotalAmount = 500m, OutstandingBalance = 500m, NextDueDate = DateTime.UtcNow.AddDays(-12),
            LastUpdatedFromFoms = DateTime.UtcNow.AddMinutes(-1)
        });
        await _db.SaveChangesAsync();
    }

    private Task<List<FomsClientFinancialStatus>> StatusRowsAsync(string invoice) =>
        _db.FomsClientFinancialStatuses.AsNoTracking()
            .Where(s => s.InvoiceNumber.ToUpper() == invoice.ToUpper())
            .ToListAsync();

    // ───────────────────────── tests ─────────────────────────

    [Theory]
    [InlineData("Settled", "Settled")]
    [InlineData("Promised to Pay", "Overdue")]
    [InlineData("Unreachable", "Overdue")]
    public async Task SendCollectionOutcomeAsync_ConsumesEveryStagedMarker_AndListsInvoiceOnlyUnderCompletedRoutes(string outcome, string expectedInvoiceStatus)
    {
        const string invoice = "INV-R2-COL-1";
        Assert.True((await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice))).IsSuccess);
        await AddDuplicateStagedAlertAsync(invoice);
        Assert.Contains(await GetAlertsAsync(), a => IsAwaitingTask(a, invoice)); // staged alert awaits a STARS task
        var task = await SeedCollectionTaskAsync(invoice);

        var result = await CreateService().SendCollectionOutcomeAsync(task.Id, new SubmitCollectionOutcomeDTO
        {
            Outcome = outcome,
            ActionTaken = outcome == "Settled" ? "Settlement Confirmed" : "Phone Call",
            PromisedPaymentDate = outcome == "Promised to Pay" ? DateTime.UtcNow.Date.AddDays(3) : null,
            Notes = "QA Dec 21 R2"
        }, Guid.NewGuid(), "Coordinator R2");

        Assert.True(result.IsSuccess, result.Message);
        var rows = await StatusRowsAsync(invoice);
        Assert.Equal(2, rows.Count);
        Assert.All(rows, r => Assert.Equal(expectedInvoiceStatus, r.InvoiceStatus));

        var alerts = await GetAlertsAsync();
        Assert.DoesNotContain(alerts, a => IsAwaitingTask(a, invoice));
        var route = Assert.Single(alerts, a => IsCompletedRoute(a, invoice, task.Id));
        Assert.Equal(outcome, route.GetProperty("outcome").GetString());
        Assert.Equal("Synced", route.GetProperty("fomsSyncStatus").GetString());
    }

    [Fact]
    public async Task SendCollectionOutcomeAsync_FomsDown_StillConsumesMarker_AndRecordsFailedSync()
    {
        const string invoice = "INV-R2-COL-2";
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice));
        var task = await SeedCollectionTaskAsync(invoice);

        var result = await CreateService(HttpStatusCode.InternalServerError).SendCollectionOutcomeAsync(task.Id,
            new SubmitCollectionOutcomeDTO { Outcome = "Settled", ActionTaken = "Settlement Confirmed" }, Guid.NewGuid(), "Coordinator R2");

        // Saved in STARS (task Completed, marker consumed) but flagged as not synced to FOMS, never as a false success.
        Assert.False(result.IsSuccess);
        Assert.Equal(FomsIntegrationService.CollectionOutcomeSyncFailedCode, result.Code);
        Assert.Equal("Settled", Assert.Single(await StatusRowsAsync(invoice)).InvoiceStatus);

        var alerts = await GetAlertsAsync();
        Assert.DoesNotContain(alerts, a => IsAwaitingTask(a, invoice));
        var route = Assert.Single(alerts, a => IsCompletedRoute(a, invoice, task.Id));
        Assert.Equal("Failed", route.GetProperty("fomsSyncStatus").GetString());
    }

    [Fact]
    public async Task NewerFomsRePush_AfterCompletedOutcome_SurfacesAgainUnderAwaitingTask()
    {
        const string invoice = "INV-R2-COL-3";
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice));
        var task = await SeedCollectionTaskAsync(invoice);
        Assert.True((await CreateService().SendCollectionOutcomeAsync(task.Id,
            new SubmitCollectionOutcomeDTO { Outcome = "Promised to Pay", ActionTaken = "Phone Call", PromisedPaymentDate = DateTime.UtcNow.Date.AddDays(2) },
            Guid.NewGuid(), "Coordinator R2")).IsSuccess);
        Assert.DoesNotContain(await GetAlertsAsync(), a => IsAwaitingTask(a, invoice));

        // The client still did not pay: FOMS pushes the overdue alert again after the task was completed.
        await Task.Delay(20);
        Assert.True((await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice))).IsSuccess);

        var alerts = await GetAlertsAsync();
        Assert.Single(alerts, a => IsAwaitingTask(a, invoice));
        Assert.Single(alerts, a => IsCompletedRoute(a, invoice, task.Id)); // history of the earlier route is kept
    }

    [Fact]
    public async Task StaleCollectionAlertMarker_OlderThanCompletion_StaysOutOfAwaitingTask()
    {
        // A marker left behind by a task completed before this fix (or by a direct status change) must not show the
        // invoice in both "Awaiting STARS Task" and "Completed Collection Routes".
        const string invoice = "INV-R2-COL-4";
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice));
        var task = await SeedCollectionTaskAsync(invoice);
        var tracked = await _db.Tasks.SingleAsync(t => t.Id == task.Id);
        tracked.Status = Models.Enums.TaskStatus.Completed;
        tracked.UpdatedAt = DateTime.UtcNow.AddMinutes(5);
        await _db.SaveChangesAsync();
        Assert.Equal(FomsIntegrationService.CollectionAlertInvoiceStatus, Assert.Single(await StatusRowsAsync(invoice)).InvoiceStatus);

        var alerts = await GetAlertsAsync();

        Assert.DoesNotContain(alerts, a => IsAwaitingTask(a, invoice));
        Assert.Single(alerts, a => IsCompletedRoute(a, invoice, task.Id));
    }

    [Fact]
    public async Task LinkTaskToCollection_ConsumesEveryStagedMarkerForTheInvoice()
    {
        const string invoice = "INV-R2-COL-5";
        await CreateService().ProcessOverdueAlertWebhookAsync(Alert(invoice));
        await AddDuplicateStagedAlertAsync(invoice);
        var task = await SeedCollectionTaskAsync("INV-R2-COL-5-OTHER");
        Assert.Equal(2, (await StatusRowsAsync(invoice)).Count(r => r.InvoiceStatus == FomsIntegrationService.CollectionAlertInvoiceStatus));

        Assert.IsType<OkObjectResult>(await CreateController().LinkTaskToCollection(new LinkCollectionTaskDTO { TaskId = task.Id, InvoiceNumber = invoice }));

        var rows = await StatusRowsAsync(invoice);
        Assert.Equal(2, rows.Count);
        Assert.All(rows, r => Assert.Equal("Overdue", r.InvoiceStatus));
        Assert.DoesNotContain(await GetAlertsAsync(), a => IsAwaitingTask(a, invoice));
    }
}
