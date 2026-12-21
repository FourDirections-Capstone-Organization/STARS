using System.Net;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
using Moq.Protected;
using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;
using Xunit;

namespace Backend.Tests.FomsIntegration;

/// <summary>
/// Defect #98 ("remove all test data"): STARS totals are built only from real integration data. Test invoices in
/// the FOMS AR feed are never stored, and leftover E2E / probe rows are deleted from the FOMS mirror tables.
/// </summary>
public class FomsTestDataCleanupTests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    private static readonly DateTime Old = DateTime.UtcNow.AddDays(-2);

    public FomsTestDataCleanupTests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsTestDataCleanup_{Guid.NewGuid()}")
            .Options;
        _db = new AppDbContext(options);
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
            new Mock<ILogger<FomsIntegrationService>>().Object);
    }

    private static HttpClient Client(string body)
    {
        var handler = new Mock<HttpMessageHandler>();
        handler.Protected()
            .Setup<Task<HttpResponseMessage>>("SendAsync", ItExpr.IsAny<HttpRequestMessage>(), ItExpr.IsAny<CancellationToken>())
            .ReturnsAsync(() => new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") });
        return new HttpClient(handler.Object);
    }

    private static string ArRow(string invoice, decimal balance, string client = "CLI-1", string name = "Client One") =>
        $"{{\"invoiceNumber\":\"{invoice}\",\"clientCode\":\"{client}\",\"clientName\":\"{name}\",\"invoiceAmount\":{balance},"
        + $"\"paidAmount\":0,\"outstandingBalance\":{balance},\"status\":\"Sent\","
        + $"\"dueDate\":\"{DateTime.UtcNow.AddDays(10):yyyy-MM-ddTHH:mm:ssZ}\"}}";

    private static FomsClientFinancialStatus Ar(string invoice, decimal balance, DateTime updated, string client = "CLI-1", string name = "Client One") => new()
    {
        Id = Guid.NewGuid(), ClientAccountId = client, ClientName = name, InvoiceNumber = invoice,
        CurrentStatus = "Sent", PaymentStatus = "Unpaid", DueStatus = "Current", AgingBucket = string.Empty,
        TotalAmount = balance, OutstandingBalance = balance, NextDueDate = DateTime.UtcNow.AddDays(10),
        LastUpdatedFromFoms = updated
    };

    private async Task SeedMixedDataAsync()
    {
        _db.FomsClientFinancialStatuses.AddRange(
            Ar("INV-2026-0001", 100m, Old),
            Ar("INV-DMS-WB-LIVE-938377", 50m, Old),           // real id that only contains "LIVE"
            Ar("INV-PROBE-1", 25m, Old),                      // real id: PROBE- is not its prefix
            Ar("INV-2026-LIVE-7577", 1_000_000m, Old),         // E2E invoice
            Ar("PROBE-AR-1", 10m, Old),
            Ar("INV-0042", 5m, Old, "CLI-LIVE-E2E-9", "E2E Client"),
            Ar("INV-2026-LIVE-9999", 7m, DateTime.UtcNow));   // test, but inside the grace window

        _db.FomsClientAccounts.AddRange(
            new FomsClientAccount { ClientAccountId = "CLI-REAL-1", ClientName = "Real Client", UpdatedAt = Old },
            new FomsClientAccount { ClientAccountId = "CLI-TEST-1", ClientName = "Test Client", UpdatedAt = Old },
            new FomsClientAccount { ClientAccountId = "CLI-9", ClientName = "[INTEGRATION-TEST] Corp", UpdatedAt = Old });

        _db.TaskFomsInvoiceDetails.AddRange(
            new TaskFomsInvoiceDetail { TaskId = Guid.NewGuid(), InvoiceNumber = "INV-2026-0001", ClientName = "Client One", CreatedAt = Old },
            new TaskFomsInvoiceDetail { TaskId = Guid.NewGuid(), InvoiceNumber = "INV-2026-LIVE-8423", ClientName = "Client One", CreatedAt = Old });

        _db.TaskFomsCollectionDetails.AddRange(
            new TaskFomsCollectionDetail { TaskId = Guid.NewGuid(), InvoiceNumber = "INV-2026-0001", ClientAccountId = "CLI-1", ClientName = "Client One", RoutedAt = Old },
            new TaskFomsCollectionDetail { TaskId = Guid.NewGuid(), InvoiceNumber = "INV-LIVE-1", ClientAccountId = "CLI-1", ClientName = "Client One", RoutedAt = Old });

        _db.TaskFomsLiquidationDetails.AddRange(
            new TaskFomsLiquidationDetail { TaskId = Guid.NewGuid(), RequestId = "LIQ-2026-0001", Requester = "Juan Dela Cruz", CreatedAt = Old },
            new TaskFomsLiquidationDetail { TaskId = Guid.NewGuid(), RequestId = "LIQ-2026-LIVE-1", Requester = "Juan Dela Cruz", CreatedAt = Old });

        await _db.SaveChangesAsync();
    }

    [Fact]
    public async Task Purge_DeletesOnlyOldTestRows_AcrossAllFomsMirrorTables()
    {
        await SeedMixedDataAsync();

        var result = await CreateService().PurgeTestFomsRecordsAsync();

        Assert.Equal(new FomsTestDataPurgeResult(3, 2, 1, 1, 1), result);
        Assert.Equal(
            new[] { "INV-2026-0001", "INV-2026-LIVE-9999", "INV-DMS-WB-LIVE-938377", "INV-PROBE-1" },
            await _db.FomsClientFinancialStatuses.Select(r => r.InvoiceNumber).OrderBy(n => n).ToArrayAsync());
        Assert.Equal("CLI-REAL-1", Assert.Single(await _db.FomsClientAccounts.ToListAsync()).ClientAccountId);
        Assert.Equal("INV-2026-0001", Assert.Single(await _db.TaskFomsInvoiceDetails.ToListAsync()).InvoiceNumber);
        Assert.Equal("INV-2026-0001", Assert.Single(await _db.TaskFomsCollectionDetails.ToListAsync()).InvoiceNumber);
        Assert.Equal("LIQ-2026-0001", Assert.Single(await _db.TaskFomsLiquidationDetails.ToListAsync()).RequestId);
    }

    [Fact]
    public async Task Purge_IsIdempotent_AndRemovesGraceRowsOnceTheyAge()
    {
        await SeedMixedDataAsync();
        var service = CreateService();
        await service.PurgeTestFomsRecordsAsync();

        Assert.Equal(0, (await service.PurgeTestFomsRecordsAsync()).Total);

        var later = await service.PurgeTestFomsRecordsAsync(DateTime.UtcNow.AddHours(2));
        Assert.Equal(new FomsTestDataPurgeResult(1, 0, 0, 0, 0), later);
        Assert.False(await _db.FomsClientFinancialStatuses.AnyAsync(r => r.InvoiceNumber == "INV-2026-LIVE-9999"));
    }

    [Fact]
    public async Task Dashboard_NeverStoresTestInvoicesFromTheFeed_AndDeletesLeftovers()
    {
        _db.FomsClientFinancialStatuses.Add(Ar("INV-2026-LIVE-7577", 1_000_000m, Old));
        await _db.SaveChangesAsync();

        var feed = $"{{\"isSuccess\":true,\"count\":3,\"items\":[{ArRow("INV-2026-0001", 300m)},{ArRow("INV-2026-0002", 70m)},{ArRow("INV-2026-LIVE-7577", 1_000_000m)}]}}";
        var summary = await CreateService(Client(feed)).GetDashboardFinancialSummaryAsync(null, UserRole.Manager, includeTestData: true);

        Assert.True(summary.IsSuccess);
        Assert.Equal(370m, summary.Data!.TotalOutstandingBalance);
        Assert.Equal(2, summary.Data.TotalInvoicesTracked);
        Assert.Equal(
            new[] { "INV-2026-0001", "INV-2026-0002" },
            await _db.FomsClientFinancialStatuses.Select(r => r.InvoiceNumber).OrderBy(n => n).ToArrayAsync());
    }
}
