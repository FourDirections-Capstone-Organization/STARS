using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.TaskManagement;

public class CoordinatorStatusTransitionTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static TaskWorkflowService CreateService(AppDbContext db)
    {
        var notificationMock = new Mock<INotificationService>();
        var loggerMock = new Mock<Microsoft.Extensions.Logging.ILogger<AuditLogService>>();
        var auditLogService = new AuditLogService(db, loggerMock.Object);
        var serviceProvider = new ServiceCollection().BuildServiceProvider();
        return new TaskWorkflowService(db, notificationMock.Object, auditLogService, serviceProvider);
    }

    private static (User Coordinator, User OtherCoordinator, User Manager, User Encoder, Department Dept) SeedUsers(AppDbContext db)
    {
        var dept = new Department { Id = Guid.NewGuid(), Name = "Operations" };
        var coordinator = new User
        {
            Id = Guid.NewGuid(),
            Email = "coord1@stars.com",
            FirstName = "Coord",
            LastName = "One",
            PasswordHash = "h",
            Role = UserRole.Coordinator
        };
        var otherCoordinator = new User
        {
            Id = Guid.NewGuid(),
            Email = "coord2@stars.com",
            FirstName = "Coord",
            LastName = "Two",
            PasswordHash = "h",
            Role = UserRole.Coordinator
        };
        var manager = new User
        {
            Id = Guid.NewGuid(),
            Email = "mgr@stars.com",
            FirstName = "Mgr",
            LastName = "User",
            PasswordHash = "h",
            Role = UserRole.Manager
        };
        var encoder = new User
        {
            Id = Guid.NewGuid(),
            Email = "enc@stars.com",
            FirstName = "Enc",
            LastName = "User",
            PasswordHash = "h",
            Role = UserRole.Encoder
        };

        db.Departments.Add(dept);
        db.Users.AddRange(coordinator, otherCoordinator, manager, encoder);
        db.SaveChanges();

        return (coordinator, otherCoordinator, manager, encoder, dept);
    }

    private static Backend.Models.Task SeedTask(
        AppDbContext db,
        Guid createdById,
        Guid deptId,
        TaskStatus status,
        Guid? assignedUserId = null)
    {
        var task = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            Title = "Board Task",
            Description = "Board Desc",
            Status = status,
            CreatedById = createdById,
            AssignedDepartmentId = deptId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        db.Tasks.Add(task);

        if (assignedUserId.HasValue)
        {
            db.TaskAssignments.Add(new TaskAssignment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AssignedUserId = assignedUserId.Value,
                AssignedAt = DateTime.UtcNow
            });
        }

        db.SaveChanges();
        return task;
    }

    [Theory]
    [InlineData(TaskStatus.NotStarted, TaskStatus.InProgress)]
    [InlineData(TaskStatus.NotStarted, TaskStatus.Completed)]
    [InlineData(TaskStatus.InProgress, TaskStatus.NotStarted)]
    [InlineData(TaskStatus.InProgress, TaskStatus.DonePendingReview)]
    [InlineData(TaskStatus.InProgress, TaskStatus.Completed)]
    [InlineData(TaskStatus.DonePendingReview, TaskStatus.Completed)]
    public async Task Coordinator_CreatorNotAssigned_CanTransitionAndStageAuditLog(
        TaskStatus fromStatus,
        TaskStatus toStatus)
    {
        using var db = CreateInMemoryDb();
        var (coordinator, _, _, encoder, dept) = SeedUsers(db);
        var task = SeedTask(db, coordinator.Id, dept.Id, fromStatus, assignedUserId: encoder.Id);
        var service = CreateService(db);

        var result = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = toStatus },
            coordinator.Id);

        Assert.True(result.IsSuccess, result.Message);
        Assert.NotNull(result.Data);
        Assert.Equal(toStatus, result.Data!.Status);

        var auditLogs = await db.AuditLogs.Where(a => a.ActionType == AuditActionType.StatusChange).ToListAsync();
        Assert.Single(auditLogs);
        Assert.Equal(AuditActionType.StatusChange, auditLogs[0].ActionType);
        Assert.Equal(fromStatus.ToString(), auditLogs[0].OldValue);
        Assert.Equal(toStatus.ToString(), auditLogs[0].NewValue);
    }

    [Fact]
    public async Task Coordinator_AssignedToOtherUsersTask_CanTransition()
    {
        using var db = CreateInMemoryDb();
        var (coordinator, otherCoordinator, _, _, dept) = SeedUsers(db);
        var task = SeedTask(db, otherCoordinator.Id, dept.Id, TaskStatus.NotStarted, assignedUserId: coordinator.Id);
        var service = CreateService(db);

        var step1 = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            coordinator.Id);
        Assert.True(step1.IsSuccess, step1.Message);
        Assert.Equal(TaskStatus.InProgress, step1.Data!.Status);

        var step2 = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.Completed },
            coordinator.Id);
        Assert.True(step2.IsSuccess, step2.Message);
        Assert.Equal(TaskStatus.Completed, step2.Data!.Status);
    }

    [Fact]
    public async Task Coordinator_HorizontalBola_RejectedWhenNotCreatorOrAssignee()
    {
        using var db = CreateInMemoryDb();
        var (coordinator, otherCoordinator, _, encoder, dept) = SeedUsers(db);
        var task = SeedTask(db, otherCoordinator.Id, dept.Id, TaskStatus.NotStarted, assignedUserId: encoder.Id);
        var service = CreateService(db);

        var result = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            coordinator.Id);

        Assert.False(result.IsSuccess);
        Assert.Contains("permission", result.Message, StringComparison.OrdinalIgnoreCase);

        var unchanged = await db.Tasks.FindAsync(task.Id);
        Assert.Equal(TaskStatus.NotStarted, unchanged!.Status);
    }

    [Fact]
    public async Task Manager_FullAccess_CanTransitionAnyTask()
    {
        using var db = CreateInMemoryDb();
        var (_, otherCoordinator, manager, encoder, dept) = SeedUsers(db);
        var task = SeedTask(db, otherCoordinator.Id, dept.Id, TaskStatus.NotStarted, assignedUserId: encoder.Id);
        var service = CreateService(db);

        var step1 = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            manager.Id);
        Assert.True(step1.IsSuccess, step1.Message);

        var step2 = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.Completed },
            manager.Id);
        Assert.True(step2.IsSuccess, step2.Message);
        Assert.Equal(TaskStatus.Completed, step2.Data!.Status);
    }

    [Fact]
    public async Task OperationalRole_Regression_CannotSkipToCompletedOrApproveOrUpdateUnassigned()
    {
        using var db = CreateInMemoryDb();
        var (coordinator, _, _, encoder, dept) = SeedUsers(db);
        var assignedTask = SeedTask(db, coordinator.Id, dept.Id, TaskStatus.NotStarted, assignedUserId: encoder.Id);
        var unassignedTask = SeedTask(db, coordinator.Id, dept.Id, TaskStatus.NotStarted, assignedUserId: null);
        var reviewTask = SeedTask(db, coordinator.Id, dept.Id, TaskStatus.DonePendingReview, assignedUserId: encoder.Id);
        var service = CreateService(db);

        var skipResult = await service.UpdateStatusAsync(
            assignedTask.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.Completed },
            encoder.Id);
        Assert.False(skipResult.IsSuccess);

        var unassignedResult = await service.UpdateStatusAsync(
            unassignedTask.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            encoder.Id);
        Assert.False(unassignedResult.IsSuccess);

        var approveResult = await service.UpdateStatusAsync(
            reviewTask.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.Completed },
            encoder.Id);
        Assert.False(approveResult.IsSuccess);
    }

    [Theory]
    [InlineData(TaskStatus.Completed)]
    [InlineData(TaskStatus.Cancelled)]
    [InlineData(TaskStatus.OnHold)]
    public async Task TerminalAndHoldTasks_RemainImmutable_ForCoordinatorAndManager(TaskStatus terminalStatus)
    {
        using var db = CreateInMemoryDb();
        var (coordinator, _, manager, _, dept) = SeedUsers(db);
        var task = SeedTask(db, coordinator.Id, dept.Id, terminalStatus, assignedUserId: coordinator.Id);
        var service = CreateService(db);

        var coordResult = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            coordinator.Id);
        Assert.False(coordResult.IsSuccess);

        var mgrResult = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            manager.Id);
        Assert.False(mgrResult.IsSuccess);
    }

    [Fact]
    public async Task Coordinator_CompletedSetsIsApproved_AndSameStatusIsIdempotent()
    {
        using var db = CreateInMemoryDb();
        var (coordinator, _, _, _, dept) = SeedUsers(db);
        var task = SeedTask(db, coordinator.Id, dept.Id, TaskStatus.InProgress);
        var service = CreateService(db);

        var sameStatusResult = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.InProgress },
            coordinator.Id);
        Assert.True(sameStatusResult.IsSuccess, sameStatusResult.Message);
        Assert.Empty(await db.AuditLogs.Where(a => a.ActionType == AuditActionType.StatusChange).ToListAsync());

        var completeResult = await service.UpdateStatusAsync(
            task.Id,
            new TaskStatusUpdateDTO { NewStatus = TaskStatus.Completed },
            coordinator.Id);
        Assert.True(completeResult.IsSuccess, completeResult.Message);

        var updatedTask = await db.Tasks.FindAsync(task.Id);
        Assert.True(updatedTask!.IsApproved);
        Assert.Null(updatedTask.PushBackComment);
        Assert.Single(await db.AuditLogs.Where(a => a.ActionType == AuditActionType.StatusChange).ToListAsync());
    }
}
