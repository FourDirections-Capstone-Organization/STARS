using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using BackendTask = Backend.Models.Task;

namespace Backend.Tests.Reporting;

public class ReportServiceOptimizationTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase("ReportServiceOpt_" + Guid.NewGuid())
            .Options;
        return new AppDbContext(options);
    }

    private static IAuditLogService CreateMockAuditLogService() => new Moq.Mock<IAuditLogService>().Object;

    [Fact]
    public async System.Threading.Tasks.Task OperationalSummary_And_DepartmentKpi_ComputeAccurateCountsAndRates()
    {
        await using var db = CreateInMemoryDb();
        var now = DateTime.UtcNow;

        var dept = new Department { Id = Guid.NewGuid(), Name = "Logistics", IsActive = true };
        var emp1 = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Alice",
            LastName = "Driver",
            Email = "alice@stars.local",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            DepartmentId = dept.Id,
            IsActive = true
        };
        var emp2 = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Bob",
            LastName = "Inactive",
            Email = "bob@stars.local",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            DepartmentId = dept.Id,
            IsActive = true,
            IsDeactivated = true
        };

        var t1 = new BackendTask
        {
            Id = Guid.NewGuid(),
            Title = "OnTime",
            Description = "Desc",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            AssignedDepartmentId = dept.Id,
            CreatedById = emp1.Id,
            CreatedAt = now.AddDays(-2),
            UpdatedAt = now.AddDays(-1),
            Deadline = now.AddDays(1),
            IsApproved = true
        };
        var t2 = new BackendTask
        {
            Id = Guid.NewGuid(),
            Title = "Active",
            Description = "Desc",
            Status = Backend.Models.Enums.TaskStatus.InProgress,
            AssignedDepartmentId = dept.Id,
            CreatedById = emp1.Id,
            CreatedAt = now.AddDays(-1),
            Deadline = now.AddDays(2)
        };

        db.Departments.Add(dept);
        db.Users.AddRange(emp1, emp2);
        db.Tasks.AddRange(t1, t2);
        db.TaskAssignments.AddRange(
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = t1.Id, AssignedUserId = emp1.Id, AssignedAt = now.AddDays(-2) },
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = t2.Id, AssignedUserId = emp1.Id, AssignedAt = now.AddDays(-1) }
        );
        await db.SaveChangesAsync();

        var service = new ReportService(db, CreateMockAuditLogService());

        var opSummary = await service.GetOperationalSummaryAsync(
            now.AddDays(-7), now.AddDays(1), null, null, emp1.Id, UserRole.Manager, null);

        Assert.True(opSummary.IsSuccess);
        Assert.NotNull(opSummary.Data);
        Assert.Equal(1, opSummary.Data!.CompletedTasks);
        Assert.Equal(1, opSummary.Data.PendingTasks);
        var deptSummary = Assert.Single(opSummary.Data.DepartmentSummaries);
        Assert.Equal("Logistics", deptSummary.DepartmentName);
        Assert.Equal(1.0, deptSummary.TasksPerMember); // 1 active task / 1 active member (emp2 is deactivated)

        var deptKpi = await service.GetDepartmentKpiAsync(dept.Id, now.AddDays(-7), now.AddDays(1));
        Assert.True(deptKpi.IsSuccess);
        Assert.Equal(1, deptKpi.Data!.TotalEmployees);
        Assert.Equal(1, deptKpi.Data.CompletedTasks);
        Assert.Equal(1, deptKpi.Data.ActiveTasks);
        var empSummary = Assert.Single(deptKpi.Data.EmployeeSummaries);
        Assert.Equal(emp1.Id, empSummary.EmployeeId);
        Assert.Equal(1, empSummary.CompletedTasks);
        Assert.Equal(1, empSummary.OnTimeTasks);
        Assert.Equal(1, empSummary.ActiveTasks);
    }

    [Fact]
    public async System.Threading.Tasks.Task EmployeePerformanceSummary_EnforcesCoordinatorDepartmentIsolation()
    {
        await using var db = CreateInMemoryDb();
        var now = DateTime.UtcNow;

        var deptA = new Department { Id = Guid.NewGuid(), Name = "Dept A", IsActive = true };
        var deptB = new Department { Id = Guid.NewGuid(), Name = "Dept B", IsActive = true };
        var emp = new User
        {
            Id = Guid.NewGuid(),
            FirstName = "Cross",
            LastName = "Worker",
            Email = "cross@stars.local",
            PasswordHash = "hash",
            Role = UserRole.Courier,
            DepartmentId = deptA.Id,
            IsActive = true
        };

        var taskInA = new BackendTask
        {
            Id = Guid.NewGuid(),
            Title = "Task A",
            Description = "Desc",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            AssignedDepartmentId = deptA.Id,
            CreatedById = emp.Id,
            CreatedAt = now.AddDays(-2),
            UpdatedAt = now.AddDays(-1),
            Deadline = now.AddDays(1)
        };
        var taskInB = new BackendTask
        {
            Id = Guid.NewGuid(),
            Title = "Task B",
            Description = "Desc",
            Status = Backend.Models.Enums.TaskStatus.Completed,
            AssignedDepartmentId = deptB.Id,
            CreatedById = emp.Id,
            CreatedAt = now.AddDays(-2),
            UpdatedAt = now.AddDays(-1),
            Deadline = now.AddDays(1)
        };

        db.Departments.AddRange(deptA, deptB);
        db.Users.Add(emp);
        db.Tasks.AddRange(taskInA, taskInB);
        db.TaskAssignments.AddRange(
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = taskInA.Id, AssignedUserId = emp.Id, AssignedAt = now.AddDays(-2) },
            new TaskAssignment { Id = Guid.NewGuid(), TaskId = taskInB.Id, AssignedUserId = emp.Id, AssignedAt = now.AddDays(-2) }
        );
        await db.SaveChangesAsync();

        var service = new ReportService(db, CreateMockAuditLogService());

        var coordResult = await service.GetEmployeePerformanceSummaryAsync(
            emp.Id, null, Guid.NewGuid(), UserRole.Coordinator, deptA.Id);

        Assert.True(coordResult.IsSuccess);
        Assert.Equal(1, coordResult.Data!.TotalCompletedTasks);
    }
}
