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
/// STARS ↔ FOMS QA Dec 21 — Phase 4 edge cases: the live client pull (GET api/integration/stars/clients)
/// reconciles STARS to FOMS's exact counts (Defect #100) only when the list is complete, and a staged
/// collection alert is cleared with a zero balance once FOMS reports the invoice Paid (Defect #102).
/// </summary>
public class FomsQaDec21Phase4Tests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    public FomsQaDec21Phase4Tests()
    {
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsDec21Phase4_{Guid.NewGuid()}")
            .Options);
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    private FomsIntegrationService CreateService(HttpClient? client = null)
    {
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName)).Returns(client ?? new HttpClient());
        return new FomsIntegrationService(
            _db, factory.Object, Options.Create(_settings),
            new Mock<INotificationService>().Object, new Mock<IAuditLogService>().Object,
            new Mock<ILogger<FomsIntegrationService>>().Object, (IMemoryCache?)null);
    }

    private static HttpClient Client(string body, HttpStatusCode code = HttpStatusCode.OK)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(code) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        return new HttpClient(handler.Object);
    }

    /// <summary>FOMS client pull shape: <c>{ isSuccess, count, data: [FomsClientSyncDto] }</c>.</summary>
    private static string ClientFeed(int? declaredCount, IEnumerable<string> rows)
    {
        var list = rows.ToList();
        var count = declaredCount.HasValue ? $"\"count\":{declaredCount.Value}," : string.Empty;
        return $"{{\"isSuccess\":true,{count}\"data\":[{string.Join(",", list)}]}}";
    }

    private static string ClientRow(string id, string name, string status) =>
        $"{{\"clientAccountId\":\"{id}\",\"clientName\":\"{name}\",\"status\":\"{status}\"}}";

    /// <summary>FOMS's 169 clients: 166 Active and 3 Inactive (archived / deactivated).</summary>
    private static IEnumerable<string> FomsClients169() =>
        Enumerable.Range(1, 169).Select(i => ClientRow($"CLI-{i:D3}", $"Client {i}", i > 166 ? "Inactive" : "Active"));

    private async Task SeedStaleClientRowsAsync()
    {
        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-001", ClientName = "Client 1 (old name)", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "cli-001", ClientName = "Client 1 duplicate", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-167", ClientName = "Client 167", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-LIVE-E2E-11", ClientName = "E2E Client", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-TEST-002", ClientName = "Test Client", Status = "Active" },
            new FomsClientAccount { ClientAccountId = "CLI-DELETED-IN-FOMS", ClientName = "Gone", Status = "Active" });
        await _db.SaveChangesAsync();
    }

    // ───────────────────────── Defect #100: live client pull ─────────────────────────

    [Fact]
    public async Task ClientPull_CompleteList_MatchesFoms169_166Active_3Inactive_AndDropsStaleTestDuplicateRows()
    {
        await SeedStaleClientRowsAsync();

        var result = await CreateService(Client(ClientFeed(169, FomsClients169())))
            .GetClientAccountsAsync(UserRole.Manager, null, includeTestData: true, forceSync: true);

        Assert.True(result.IsSuccess);
        var listed = result.Data!;
        Assert.Equal(169, listed.Count);
        Assert.Equal(166, listed.Count(c => c.Status == "Active"));
        Assert.Equal(3, listed.Count(c => c.Status == "Inactive"));
        // A client STARS still held as Active now mirrors FOMS's Inactive status.
        Assert.Equal("Inactive", listed.Single(c => c.ClientAccountId == "CLI-167").Status);

        var stored = await _db.FomsClientAccounts.AsNoTracking().Select(c => c.ClientAccountId).ToListAsync();
        Assert.Equal(169, stored.Count);
        Assert.DoesNotContain("CLI-LIVE-E2E-11", stored);
        Assert.DoesNotContain("CLI-TEST-002", stored);
        Assert.DoesNotContain("CLI-DELETED-IN-FOMS", stored);
        Assert.Single(stored, id => string.Equals(id, "CLI-001", StringComparison.OrdinalIgnoreCase));
    }

    public static IEnumerable<object[]> IncompleteClientPulls()
    {
        // Declared count does not match the rows FOMS sent (truncated / paged response).
        yield return new object[] { ClientFeed(169, FomsClients169().Take(100)), HttpStatusCode.OK };
        // One malformed row (no id) in an otherwise full list.
        yield return new object[] { ClientFeed(null, FomsClients169().Append("{\"clientName\":\"No id\"}")), HttpStatusCode.OK };
        // FOMS error.
        yield return new object[] { "{\"message\":\"boom\"}", HttpStatusCode.InternalServerError };
        // Empty list.
        yield return new object[] { ClientFeed(0, Array.Empty<string>()), HttpStatusCode.OK };
    }

    [Theory]
    [MemberData(nameof(IncompleteClientPulls))]
    public async Task ClientPull_PartialMalformedFailedOrEmpty_NeverDeletesStarsClients(string body, HttpStatusCode code)
    {
        await SeedStaleClientRowsAsync();
        var before = await _db.FomsClientAccounts.AsNoTracking().Select(c => c.Id).ToListAsync();

        await CreateService(Client(body, code)).GetClientAccountsAsync(UserRole.Manager, null, includeTestData: true, forceSync: true);

        var after = await _db.FomsClientAccounts.AsNoTracking().Select(c => c.Id).ToListAsync();
        Assert.All(before, id => Assert.Contains(id, after));
    }

    // ───────────────────────── Defect #102: staged alert settled in FOMS ─────────────────────────

    [Fact]
    public async Task StagedAlert_FomsReportsPaidWithLeftoverBalance_ClampsToZero_AndClearsAlert()
    {
        await CreateService().ProcessOverdueAlertWebhookAsync(new FomsOverdueAlertDTO
        {
            InvoiceNumber = "INV-OD-PAID-1", ClientAccountId = "CLI-1", ClientName = "Client One",
            AmountDue = 800m, DaysOverdue = 20, AgingStatus = "1-30"
        });
        Assert.Equal(FomsIntegrationService.CollectionAlertInvoiceStatus,
            (await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-PAID-1")).InvoiceStatus);

        // FOMS marks the invoice Paid but its row still carries a stale non-zero balance.
        var feed = "{\"isSuccess\":true,\"count\":1,\"items\":[{\"invoiceNumber\":\"INV-OD-PAID-1\",\"clientCode\":\"CLI-1\","
                   + "\"clientName\":\"Client One\",\"invoiceAmount\":800,\"paidAmount\":800,\"outstandingBalance\":800,"
                   + $"\"status\":\"Paid\",\"paymentStatus\":\"Paid\",\"dueDate\":\"{DateTime.UtcNow.AddDays(-20):yyyy-MM-ddTHH:mm:ssZ}\"}}]}}";
        await CreateService(Client(feed)).GetDashboardFinancialSummaryAsync(null, UserRole.Manager);

        var row = await _db.FomsClientFinancialStatuses.AsNoTracking().SingleAsync(s => s.InvoiceNumber == "INV-OD-PAID-1");
        Assert.Equal(0m, row.OutstandingBalance);
        Assert.NotEqual(FomsIntegrationService.CollectionAlertInvoiceStatus, row.InvoiceStatus);

        var controller = new FomsIntegrationController(CreateService(), _db, Options.Create(_settings), new Mock<IAttachmentService>().Object)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
        var ok = Assert.IsType<OkObjectResult>(await controller.GetAllCollectionAlerts());
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        Assert.DoesNotContain(doc.RootElement.GetProperty("data").EnumerateArray(),
            a => a.GetProperty("invoiceNumber").GetString() == "INV-OD-PAID-1");
    }
}
