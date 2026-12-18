using System.Diagnostics;
using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Email;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.Notifications;

public class NotificationServiceOptimizationTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    [Fact]
    public async Task SendNotificationAsync_WithEmailQueue_CompletesImmediatelyEvenIfSmtpIsSlow()
    {
        await using var db = CreateInMemoryDb();
        var user = new User
        {
            Id = Guid.NewGuid(),
            Email = "user@example.com",
            FirstName = "Test",
            LastName = "User",
            PasswordHash = "hash",
            Role = default,
            IsEmailVerified = true, // notification email only goes to verified addresses
            EmailNotificationsEnabled = true // operational email is opt-in
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var slowEmailMock = new Mock<IEmailService>();
        slowEmailMock
            .Setup(s => s.SendTaskNotificationEmailAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>()))
            .Returns(async () => await System.Threading.Tasks.Task.Delay(3000));

        var auditMock = new Mock<IAuditLogService>();
        var queue = new EmailBackgroundQueue(capacity: 50);
        var service = new NotificationService(db, slowEmailMock.Object, auditMock.Object, NullLogger<NotificationService>.Instance, queue);

        var sw = Stopwatch.StartNew();
        await service.SendNotificationAsync(user.Id, default, "Status", "Updated", Guid.NewGuid());
        sw.Stop();

        Assert.True(sw.ElapsedMilliseconds < 500, $"Expected < 500ms, took {sw.ElapsedMilliseconds}ms");
        var queued = await queue.DequeueAsync(CancellationToken.None);
        Assert.Equal("user@example.com", queued.ToEmail);
        Assert.Single(db.Notifications);
    }

    [Fact]
    public async Task SendBulkNotificationAsync_DeduplicatesAndBatchesNotificationsAndAuditLogs()
    {
        await using var db = CreateInMemoryDb();
        var u1 = new User { Id = Guid.NewGuid(), Email = "u1@example.com", FirstName = "One", LastName = "User", PasswordHash = "h", Role = default, IsEmailVerified = true, EmailNotificationsEnabled = true };
        var u2 = new User { Id = Guid.NewGuid(), Email = "u2@example.com", FirstName = "Two", LastName = "User", PasswordHash = "h", Role = default, IsEmailVerified = true, EmailNotificationsEnabled = true };
        db.Users.AddRange(u1, u2);
        await db.SaveChangesAsync();

        var emailMock = new Mock<IEmailService>();
        var auditMock = new Mock<IAuditLogService>();
        var queue = new EmailBackgroundQueue(capacity: 50);
        var service = new NotificationService(db, emailMock.Object, auditMock.Object, NullLogger<NotificationService>.Instance, queue);

        var taskId = Guid.NewGuid();
        var sw = Stopwatch.StartNew();
        await service.SendBulkNotificationAsync(
            new List<Guid> { u1.Id, u2.Id, u1.Id },
            default,
            "Task Updated",
            "Moved to In Progress",
            taskId);
        sw.Stop();

        Assert.True(sw.ElapsedMilliseconds < 500);
        Assert.Equal(2, await db.Notifications.CountAsync());
        Assert.Equal(2, await db.AuditLogs.CountAsync());

        var first = await queue.DequeueAsync(CancellationToken.None);
        var second = await queue.DequeueAsync(CancellationToken.None);
        Assert.Equal(new[] { "u1@example.com", "u2@example.com" }, new[] { first.ToEmail, second.ToEmail });
    }
}
