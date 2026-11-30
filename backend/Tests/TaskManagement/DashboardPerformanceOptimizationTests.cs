using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.TaskManagement;
using Backend.Modules.Notifications;
using Backend.Modules.FomsIntegration;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;
using TaskStatus = Backend.Models.Enums.TaskStatus;
using TaskItem = Backend.Models.Task;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.TaskManagement;

public class DashboardPerformanceOptimizationTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    [Fact]
    public async Task GetDashboardMetricsAsync_ComputesMetricsAndDepartmentWorkload_WithCoordinatorScoping()
    {
        await using var db = CreateInMemoryDb();

        var deptOps = new Department { Id = Guid.NewGuid(), Name = "Operations" };
        var deptFin = new Department { Id = Guid.NewGuid(), Name = "Finance" };
        db.Departments.AddRange(deptOps, deptFin);

        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Cara",
            LastName = "Coord",
            Email = "cara@example.com",
            EmployeeNumber = "EMP-001",
            Role = UserRole.Coordinator,
            DepartmentId = deptOps.Id,
            IsActive = true,
            IsDeactivated = false,
            AvailabilityStatus = AvailabilityStatus.Active
        };
        var employee = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Evan",
            LastName = "Emp",
            Email = "evan@example.com",
            EmployeeNumber = "EMP-002",
            Role = UserRole.Encoder,
            DepartmentId = deptOps.Id,
            IsActive = true,
            IsDeactivated = false,
            AvailabilityStatus = AvailabilityStatus.Active
        };
        var otherManager = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Mina",
            LastName = "Mgr",
            Email = "mina@example.com",
            EmployeeNumber = "EMP-003",
            Role = UserRole.Manager,
            DepartmentId = deptFin.Id,
            IsActive = true,
            IsDeactivated = false,
            AvailabilityStatus = AvailabilityStatus.Active
        };
        db.Users.AddRange(coordinator, employee, otherManager);

        var now = DateTime.UtcNow;
        var coordTask = new TaskItem
        {
            Id = Guid.NewGuid(),
            Title = "Coord Active Overdue",
            Status = TaskStatus.InProgress,
            CreatedById = coordinator.Id,
            AssignedDepartmentId = deptOps.Id,
            Deadline = now.AddDays(-1),
            CreatedAt = now.AddDays(-2)
        };
        var completedTodayTask = new TaskItem
        {
            Id = Guid.NewGuid(),
            Title = "Completed Today",
            Status = TaskStatus.Completed,
            CreatedById = coordinator.Id,
            AssignedDepartmentId = deptOps.Id,
            Deadline = now.AddDays(1),
            CreatedAt = now.AddDays(-1),
            UpdatedAt = now
        };
        var unrelatedTask = new TaskItem
        {
            Id = Guid.NewGuid(),
            Title = "Other Dept Task",
            Status = TaskStatus.NotStarted,
            CreatedById = otherManager.Id,
            AssignedDepartmentId = deptFin.Id,
            Deadline = now.AddDays(2),
            CreatedAt = now.AddDays(-1)
        };
        db.Tasks.AddRange(coordTask, completedTodayTask, unrelatedTask);

        db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = coordTask.Id,
            AssignedUserId = employee.Id,
            CompletionPercentage = 50
        });
        await db.SaveChangesAsync();

        var service = new DashboardService(db);

        // Coordinator sees only their scoped tasks
        var coordResult = await service.GetDashboardMetricsAsync(coordinator.Id, UserRole.Coordinator, null);
        Assert.True(coordResult.IsSuccess);
        Assert.NotNull(coordResult.Data);
        Assert.Equal(1, coordResult.Data!.TotalActiveTasks);
        Assert.Equal(1, coordResult.Data.OverdueTaskCount);
        Assert.Equal(1, coordResult.Data.InProgressCount);
        Assert.Equal(1, coordResult.Data.CompletedTodayCount);
        Assert.Single(coordResult.Data.DepartmentWorkload);
        Assert.Equal("Operations", coordResult.Data.DepartmentWorkload[0].DepartmentName);
        Assert.Single(coordResult.Data.EmployeeWorkload);
        Assert.Equal("Evan Emp", coordResult.Data.EmployeeWorkload[0].EmployeeName);
        Assert.Equal("Operations", coordResult.Data.EmployeeWorkload[0].Department);

        // Manager sees all tasks
        var mgrResult = await service.GetDashboardMetricsAsync(otherManager.Id, UserRole.Manager, null);
        Assert.True(mgrResult.IsSuccess);
        Assert.Equal(2, mgrResult.Data!.TotalActiveTasks);
        Assert.Equal(2, mgrResult.Data.DepartmentWorkload.Count);
    }

    [Fact]
    public async Task GetEmployeeAvailabilityAsync_ReturnsPaginatedActiveUsers()
    {
        await using var db = CreateInMemoryDb();

        var dept = new Department { Id = Guid.NewGuid(), Name = "Logistics" };
        db.Departments.Add(dept);
        db.Users.AddRange(
            new User
            {
                Id = Guid.NewGuid(),
                FirstName = "Alice",
                LastName = "Alpha",
                Email = "a@example.com",
                EmployeeNumber = "E-1",
                Role = UserRole.Encoder,
                DepartmentId = dept.Id,
                IsActive = true,
                IsDeactivated = false,
                AvailabilityStatus = AvailabilityStatus.Active
            },
            new User
            {
                Id = Guid.NewGuid(),
                FirstName = "Bob",
                LastName = "Beta",
                Email = "b@example.com",
                EmployeeNumber = "E-2",
                Role = UserRole.Encoder,
                DepartmentId = dept.Id,
                IsActive = false,
                IsDeactivated = true,
                AvailabilityStatus = AvailabilityStatus.OnLeave
            });
        await db.SaveChangesAsync();

        var service = new DashboardService(db);
        var result = await service.GetEmployeeAvailabilityAsync(1, 10, dept.Id);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, result.Data!.TotalCount);
        Assert.Single(result.Data.Items);
        Assert.Equal("Alice Alpha", result.Data.Items[0].FullName);
        Assert.Equal("Logistics", result.Data.Items[0].Department);
        Assert.True(result.Data.Items[0].IsAvailable);
    }

    [Fact]
    public async Task TaskService_GetAllAsync_ProjectsAttachmentCountAssigneesAndSummaryCounts()
    {
        await using var db = CreateInMemoryDb();

        var dept = new Department { Id = Guid.NewGuid(), Name = "Operations" };
        db.Departments.Add(dept);

        var manager = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Mina",
            LastName = "Mgr",
            Email = "mgr@example.com",
            EmployeeNumber = "M-1",
            Role = UserRole.Manager,
            DepartmentId = dept.Id,
            IsActive = true,
            AvailabilityStatus = AvailabilityStatus.Active
        };
        var encoder = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Ed",
            LastName = "Enc",
            Email = "ed@example.com",
            EmployeeNumber = "E-1",
            Role = UserRole.Encoder,
            DepartmentId = dept.Id,
            IsActive = true,
            AvailabilityStatus = AvailabilityStatus.Active
        };
        db.Users.AddRange(manager, encoder);

        var task = new TaskItem
        {
            Id = Guid.NewGuid(),
            Title = "Projected Task",
            Description = "Details",
            Status = TaskStatus.InProgress,
            CreatedById = manager.Id,
            AssignedDepartmentId = dept.Id,
            Deadline = DateTime.UtcNow.AddDays(2),
            CreatedAt = DateTime.UtcNow
        };
        db.Tasks.Add(task);
        db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AssignedUserId = encoder.Id,
            CompletionPercentage = 75
        });
        db.TaskAttachments.AddRange(
            new TaskAttachment { Id = Guid.NewGuid(), TaskId = task.Id, FileName = "a.pdf", FilePath = "/a.pdf", UploadedById = manager.Id },
            new TaskAttachment { Id = Guid.NewGuid(), TaskId = task.Id, FileName = "b.pdf", FilePath = "/b.pdf", UploadedById = manager.Id }
        );
        await db.SaveChangesAsync();

        var taskService = new TaskService(
            db,
            Mock.Of<INotificationService>(),
            Mock.Of<IDashboardService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<ISlaRiskPredictionService>());

        var mgrResult = await taskService.GetAllAsync(manager.Id, UserRole.Manager, dept.Id);
        Assert.True(mgrResult.IsSuccess);
        Assert.Single(mgrResult.Data!.Items);
        Assert.Equal(2, mgrResult.Data.Items[0].AttachmentCount);
        Assert.Single(mgrResult.Data.Items[0].Assignees);
        Assert.Equal("Operations", mgrResult.Data.Items[0].Assignees[0].Department);
        Assert.Equal(75, mgrResult.Data.Items[0].Assignees[0].CompletionPercentage);
        Assert.Equal(1, mgrResult.Data.InProgressCount);
        Assert.Equal(1, mgrResult.Data.ActiveCount);

        var encResult = await taskService.GetAllAsync(encoder.Id, UserRole.Encoder, dept.Id);
        Assert.True(encResult.IsSuccess);
        Assert.Single(encResult.Data!.Items);
        Assert.Equal(75, encResult.Data.Items[0].MyCompletionPercentage);
    }

    [Fact]
    public async Task AnalyticsBiomarkerController_GetLatestBiomarkerResults_SingleAggregationWorksForEmptyAndPopulated()
    {
        await using var db = CreateInMemoryDb();
        var controller = new AnalyticsBiomarkerController(
            db,
            null!,
            NullLogger<AnalyticsBiomarkerController>.Instance);

        // Empty table edge case
        var emptyAction = await controller.GetLatestBiomarkerResults(new PaginationQueryDTO { PageNumber = 1, PageSize = 10 });
        var emptyOk = Assert.IsType<OkObjectResult>(emptyAction);
        Assert.NotNull(emptyOk.Value);

        // Populated table
        var deptId = Guid.NewGuid();
        db.BiomarkerAlerts.AddRange(
            new BiomarkerAlert { Id = Guid.NewGuid(), DepartmentId = deptId, DepartmentName = "Ops", MetricName = "OnTimeRate", Severity = "Critical", Description = "SLA breach", ScanDateTime = DateTime.UtcNow },
            new BiomarkerAlert { Id = Guid.NewGuid(), DepartmentId = deptId, DepartmentName = "Ops", MetricName = "HighWorkload", Severity = "Warning", Description = "Overload", ScanDateTime = DateTime.UtcNow.AddMinutes(-1) },
            new BiomarkerAlert { Id = Guid.NewGuid(), DepartmentId = deptId, DepartmentName = "Ops", MetricName = "OtherMetric", Severity = "Info", Description = "Flag", ScanDateTime = DateTime.UtcNow.AddMinutes(-2) }
        );
        await db.SaveChangesAsync();

        var filteredAction = await controller.GetLatestBiomarkerResults(
            new PaginationQueryDTO { PageNumber = 1, PageSize = 10 },
            type: "sla_breach");
        var filteredOk = Assert.IsType<OkObjectResult>(filteredAction);
        var json = System.Text.Json.JsonSerializer.Serialize(filteredOk.Value);
        Assert.Contains("\"TotalViolations\":3", json);
        Assert.Contains("\"TotalSlaBreaches\":1", json);
        Assert.Contains("\"TotalWorkloadOverloads\":1", json);
        Assert.Contains("\"TotalCount\":1", json);
    }

    private sealed class CountingHttpMessageHandler : HttpMessageHandler
    {
        public int CallCount { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            CallCount++;
            return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
            {
                Content = new StringContent("[]", System.Text.Encoding.UTF8, "application/json")
            });
        }
    }

    [Fact]
    public async Task FomsIntegrationService_GetDashboardFinancialSummaryAsync_SkipsRedundantHttpCallsWithinCooldown()
    {
        await using var db = CreateInMemoryDb();
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var handler = new CountingHttpMessageHandler();
        var httpClient = new HttpClient(handler);
        var httpFactory = new Mock<IHttpClientFactory>();
        httpFactory.Setup(f => f.CreateClient(FomsIntegrationService.HttpClientName)).Returns(httpClient);

        var settings = Options.Create(new FomsIntegrationSettings
        {
            BaseUrl = "https://foms.example.com",
            OutboundApiKey = "test-key"
        });

        var service = new FomsIntegrationService(
            db,
            httpFactory.Object,
            settings,
            Mock.Of<INotificationService>(),
            Mock.Of<IAuditLogService>(),
            NullLogger<FomsIntegrationService>.Instance,
            cache);

        var first = await service.GetDashboardFinancialSummaryAsync();
        var second = await service.GetDashboardFinancialSummaryAsync();

        Assert.True(first.IsSuccess);
        Assert.True(second.IsSuccess);
        Assert.Equal(1, handler.CallCount);
    }

    [Fact]
    public void DatabaseStartupDdl_ContainsAllSevenDashboardPerformanceIndexes()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;
        var expectedIndexes = new[]
        {
            "IX_TaskAssignments_AssignedUserId_TaskId",
            "IX_BiomarkerAlerts_ScanDateTime",
            "IX_BiomarkerAlerts_DepartmentId_ScanDateTime",
            "IX_BiomarkerAlerts_MetricName_Severity",
            "IX_Notifications_RecipientId_CreatedAt",
            "IX_AuditLogs_UserId_Timestamp",
            "IX_Users_Active_LastName_FirstName"
        };

        foreach (var indexName in expectedIndexes)
        {
            Assert.Contains(indexName, sql);
        }
    }
}
