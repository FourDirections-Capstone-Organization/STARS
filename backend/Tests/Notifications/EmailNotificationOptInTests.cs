using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.Notifications;

public class EmailNotificationOptInTests
{
    private static AppDbContext CreateDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);

    [Fact]
    public async Task SendNotificationAsync_DoesNotSendEmail_WhenOptInIsOffByDefault()
    {
        await using var db = CreateDb();
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-OPT-1",
            Email = "optout@example.com",
            FirstName = "Opt",
            LastName = "Out",
            IsEmailVerified = true,
            IsActive = true,
            Role = UserRole.Coordinator,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var emailMock = new Mock<IEmailService>();
        var service = new NotificationService(db, emailMock.Object, Mock.Of<IAuditLogService>(), NullLogger<NotificationService>.Instance);

        await service.SendNotificationAsync(user.Id, NotificationType.TaskAssigned, "Task Assigned", "You have a new task.");

        Assert.False(user.EmailNotificationsEnabled);
        Assert.Equal(1, await db.Notifications.CountAsync(n => n.RecipientId == user.Id));
        emailMock.Verify(e => e.SendTaskNotificationEmailAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>()), Times.Never);
    }

    [Fact]
    public async Task SendNotificationAsync_SendsEmail_WhenUserOptedIn()
    {
        await using var db = CreateDb();
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-OPT-2",
            Email = "optin@example.com",
            FirstName = "Opt",
            LastName = "In",
            IsEmailVerified = true,
            EmailNotificationsEnabled = true,
            EmailNotificationsPrompted = true,
            IsActive = true,
            Role = UserRole.Coordinator,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var emailMock = new Mock<IEmailService>();
        var service = new NotificationService(db, emailMock.Object, Mock.Of<IAuditLogService>(), NullLogger<NotificationService>.Instance);

        await service.SendNotificationAsync(user.Id, NotificationType.TaskAssigned, "Task Assigned", "You have a new task.");

        emailMock.Verify(e => e.SendTaskNotificationEmailAsync("optin@example.com", "Opt In", "Task Assigned", "You have a new task."), Times.Once);
    }

    [Fact]
    public async Task UpdateEmailNotificationPreferenceAsync_UpdatesPreferenceAndMarksPrompted()
    {
        await using var db = CreateDb();
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-OPT-3",
            Email = "pref@example.com",
            FirstName = "Pref",
            LastName = "User",
            IsEmailVerified = true,
            IsActive = true,
            Role = UserRole.Dispatcher,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var userService = new UserService(
            db,
            Mock.Of<IEmailService>(),
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<IDmsIntegrationService>(),
            Mock.Of<IFomsIntegrationService>(),
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance);

        var enableResult = await userService.UpdateEmailNotificationPreferenceAsync(user.Id, true);
        Assert.True(enableResult.IsSuccess);
        Assert.True(enableResult.Data!.EmailNotificationsEnabled);
        Assert.True(enableResult.Data.EmailNotificationsPrompted);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.True(updated!.EmailNotificationsEnabled);
        Assert.True(updated.EmailNotificationsPrompted);

        var disableResult = await userService.UpdateEmailNotificationPreferenceAsync(user.Id, false);
        Assert.True(disableResult.IsSuccess);
        Assert.False(disableResult.Data!.EmailNotificationsEnabled);
        Assert.True(disableResult.Data.EmailNotificationsPrompted);
    }
}
