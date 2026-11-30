using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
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
}
