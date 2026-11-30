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

public class TaskWorkflowServiceOptimizationTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static (TaskWorkflowService Service, User Assignee) CreateServiceWithTask(
        AppDbContext db,
        TaskStatus initialStatus = TaskStatus.NotStarted,
        int initialProgress = 25)
    {
        var dept = new Department { Id = Guid.NewGuid(), Name = "Operations" };
        var creator = new User
        {
            Id = Guid.NewGuid(),
            Email = "creator@example.com",
            FirstName = "Creator",
            LastName = "User",
            PasswordHash = "h",
            Role = UserRole.Dispatcher
        };
        var assignee = new User
        {
            Id = Guid.NewGuid(),
            Email = "assignee@example.com",
            FirstName = "Assignee",
            LastName = "User",
            PasswordHash = "h",
            Role = UserRole.Dispatcher
        };
        db.Departments.Add(dept);
        db.Users.AddRange(creator, assignee);

        var task = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            Title = "Test Task",
            Description = "Desc",
            Status = initialStatus,
            CreatedById = creator.Id,
            AssignedDepartmentId = dept.Id,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };
        db.Tasks.Add(task);

        db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AssignedUserId = assignee.Id,
            CompletionPercentage = initialProgress,
            AssignedAt = DateTime.UtcNow
        });

        db.SaveChanges();

        var auditMock = new Mock<IAuditLogService>();
        var notifMock = new Mock<INotificationService>();
        var services = new ServiceCollection().BuildServiceProvider();

        var service = new TaskWorkflowService(db, notifMock.Object, auditMock.Object, services);
        return (service, assignee);
    }

    [Fact]
    public async Task UpdateStatusAsync_WithCompletionPercentage_UpdatesStatusAndProgressAtomically()
    {
        await using var db = CreateInMemoryDb();
        var (service, assignee) = CreateServiceWithTask(db, TaskStatus.NotStarted, initialProgress: 0);
        var taskId = await db.Tasks.Select(t => t.Id).FirstAsync();

        var dto = new TaskStatusUpdateDTO
        {
            NewStatus = TaskStatus.InProgress,
            ProgressNotes = "Started work",
            CompletionPercentage = 50
        };

        var result = await service.UpdateStatusAsync(taskId, dto, assignee.Id);

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(TaskStatus.InProgress, result.Data!.Status);
        Assert.Equal(50, result.Data.MyCompletionPercentage);
        Assert.Equal("Creator User", result.Data.CreatedByName);
        Assert.Equal("Operations", result.Data.AssignedDepartmentName);
        Assert.Single(result.Data.Assignees);

        var savedAssignment = await db.TaskAssignments.FirstAsync(a => a.TaskId == taskId && a.AssignedUserId == assignee.Id);
        Assert.Equal(50, savedAssignment.CompletionPercentage);
    }

    [Fact]
    public async Task UpdateStatusAsync_WithoutCompletionPercentage_PreservesExistingProgress()
    {
        await using var db = CreateInMemoryDb();
        var (service, assignee) = CreateServiceWithTask(db, TaskStatus.NotStarted, initialProgress: 40);
        var taskId = await db.Tasks.Select(t => t.Id).FirstAsync();

        var dto = new TaskStatusUpdateDTO
        {
            NewStatus = TaskStatus.InProgress
        };

        var result = await service.UpdateStatusAsync(taskId, dto, assignee.Id);

        Assert.True(result.IsSuccess);
        Assert.Equal(40, result.Data!.MyCompletionPercentage);
    }
}
