using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Moq;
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
/// STARS ↔ FOMS QA Dec 21 — Phase 3 (Defect #97): the endorsement list tells the frontend, from backend state
/// alone, whether a STARS user has created the operational task (Pending vs Active), with no duplicate rows.
/// </summary>
public class FomsQaDec21Phase3Tests : IDisposable
{
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings = new()
    {
        BaseUrl = "https://foms.test.local",
        OutboundApiKey = "test-outbound-foms-key",
        InboundApiKey = "test-inbound-foms-key"
    };

    public FomsQaDec21Phase3Tests()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"STARS_FomsDec21Phase3_{Guid.NewGuid()}")
            .Options;
        _db = new AppDbContext(options);
    }

    public void Dispose()
    {
        _db.Database.EnsureDeleted();
        _db.Dispose();
    }

    private FomsIntegrationService CreateService()
    {
        var factory = new Mock<IHttpClientFactory>();
        factory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName)).Returns(new HttpClient());
        return new FomsIntegrationService(
            _db, factory.Object, Options.Create(_settings),
            new Mock<INotificationService>().Object, new Mock<IAuditLogService>().Object,
            new Mock<ILogger<FomsIntegrationService>>().Object);
    }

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

    private async Task<List<JsonElement>> GetEndorsementsAsync()
    {
        var ok = Assert.IsType<OkObjectResult>(await CreateController().GetAllEndorsements());
        var json = JsonSerializer.Serialize(ok.Value, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.GetProperty("data").EnumerateArray().Select(e => e.Clone()).ToList();
    }

    private async Task<User> SeedCoordinatorAsync()
    {
        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "COR-P3-01",
            Email = "coord.p3@speedex.com",
            Username = "coordp3",
            FirstName = "Maria",
            LastName = "Santos",
            Role = UserRole.Coordinator,
            PasswordHash = "hash",
            IsActive = true
        };
        _db.Users.Add(coordinator);
        await _db.SaveChangesAsync();
        return coordinator;
    }

    private async Task StageEndorsementAsync(string invoice)
    {
        var result = await CreateService().CreateEndorsementTaskAsync(new FomsEndorsementRequestDTO
        {
            InvoiceNumber = invoice,
            ClientName = "Horizon Retail Holdings Inc.",
            InvoiceAmount = 89500m
        });
        Assert.True(result.IsSuccess);
    }

    private async Task<Models.Task> CreateUserTaskAsync(string invoice, Guid assigneeId)
    {
        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = "TK-USER-01",
            Title = $"[FOMS Endorsement] Invoice {invoice} - Horizon Retail Holdings Inc.",
            Description = $"Deliver finalized invoice {invoice}.",
            Status = Models.Enums.TaskStatus.NotStarted,
            CreatedById = assigneeId,
            CreatedAt = DateTime.UtcNow.AddSeconds(5),
            Deadline = DateTime.UtcNow.AddDays(30)
        };
        _db.Tasks.Add(task);
        _db.TaskAssignments.Add(new TaskAssignment { Id = Guid.NewGuid(), TaskId = task.Id, AssignedUserId = assigneeId, AssignedAt = DateTime.UtcNow });
        await _db.SaveChangesAsync();
        return task;
    }

    [Fact]
    public async Task WebhookStagedEndorsement_IsNotYetAStarsTask()
    {
        await SeedCoordinatorAsync();
        await StageEndorsementAsync("INV-P3-STAGED");

        var item = Assert.Single(await GetEndorsementsAsync());
        Assert.Equal("INV-P3-STAGED", item.GetProperty("invoiceNumber").GetString());
        Assert.False(item.GetProperty("isStarsTaskCreated").GetBoolean());
    }

    [Fact]
    public async Task LinkedUserTask_IsAStarsTask_WithoutADuplicatePlaceholderRow()
    {
        // The coordinator makes the webhook placeholder keep an assignment, so link-endorsement keeps that task.
        var coordinator = await SeedCoordinatorAsync();
        await StageEndorsementAsync("INV-P3-LINKED");
        var userTask = await CreateUserTaskAsync("INV-P3-LINKED", coordinator.Id);

        var link = await CreateController().LinkTaskToEndorsement(new LinkEndorsementTaskDTO
        {
            TaskId = userTask.Id,
            InvoiceNumber = "INV-P3-LINKED",
            ClientName = "Horizon Retail Holdings Inc.",
            InvoiceAmount = 89500m
        });
        Assert.IsType<OkObjectResult>(link);
        Assert.Equal(2, await _db.Tasks.CountAsync());

        var item = Assert.Single(await GetEndorsementsAsync());
        Assert.Equal(userTask.Id, item.GetProperty("taskId").GetGuid());
        Assert.True(item.GetProperty("isStarsTaskCreated").GetBoolean());
    }

    [Fact]
    public async Task UnlinkedEndorsementTask_WithoutDetail_IsAStarsTask()
    {
        var coordinator = await SeedCoordinatorAsync();
        await CreateUserTaskAsync("INV-P3-MANUAL", coordinator.Id);

        var item = Assert.Single(await GetEndorsementsAsync());
        Assert.Equal("INV-P3-MANUAL", item.GetProperty("invoiceNumber").GetString());
        Assert.True(item.GetProperty("isStarsTaskCreated").GetBoolean());
    }
}
