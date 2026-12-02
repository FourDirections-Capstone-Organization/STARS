using System.Reflection;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.AspNetCore.Authorization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace Backend.Tests.UserAccountManagement;

// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]
public class TempChangeEmailTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"stars_temp_email_{Guid.NewGuid()}")
            .Options;
        return new AppDbContext(options);
    }

    private static (UserService service, Mock<IAuditLogService> auditMock) CreateService(AppDbContext db)
    {
        var emailMock = new Mock<IEmailService>();
        var auditMock = new Mock<IAuditLogService>();
        var dmsMock = new Mock<IDmsIntegrationService>();
        var fomsMock = new Mock<IFomsIntegrationService>();
        var queue = new EmailBackgroundQueue();
        var config = new ConfigurationBuilder().AddInMemoryCollection().Build();

        var evService = new EmailVerificationService(
            db,
            emailMock.Object,
            auditMock.Object,
            NullLogger<EmailVerificationService>.Instance,
            queue);

        var service = new UserService(
            db,
            emailMock.Object,
            evService,
            auditMock.Object,
            dmsMock.Object,
            fomsMock.Object,
            config,
            NullLogger<UserService>.Instance,
            emailBackgroundQueue: queue);

        return (service, auditMock);
    }

    [Fact]
    public async System.Threading.Tasks.Task TempChangeVerifiedAccountEmailAsync_VerifiedUser_UpdatesEmailAndPreservesVerifiedStatus()
    {
        await using var db = CreateInMemoryDb();
        var (service, auditMock) = CreateService(db);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "2026-0001",
            FirstName = "Test",
            LastName = "User",
            Email = "real-user@gmail.com",
            IsEmailVerified = true,
            IsDeactivated = false,
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var result = await service.TempChangeVerifiedAccountEmailAsync(user.Id, "test-001@example.com", Guid.NewGuid());

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("test-001@example.com", result.Data!.Email);
        Assert.True(result.Data.IsEmailVerified);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.Equal("test-001@example.com", updated!.Email);
        Assert.True(updated.IsEmailVerified);
    }

    [Fact]
    public async System.Threading.Tasks.Task TempChangeVerifiedAccountEmailAsync_UnverifiedUser_ReturnsFailure()
    {
        await using var db = CreateInMemoryDb();
        var (service, _) = CreateService(db);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "2026-0002",
            FirstName = "Unverified",
            LastName = "User",
            Email = "unverified@gmail.com",
            IsEmailVerified = false,
            IsDeactivated = false,
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var result = await service.TempChangeVerifiedAccountEmailAsync(user.Id, "test-002@example.com");

        Assert.False(result.IsSuccess);
        Assert.Contains("verified", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async System.Threading.Tasks.Task TempChangeVerifiedAccountEmailAsync_DeactivatedUser_ReturnsFailure()
    {
        await using var db = CreateInMemoryDb();
        var (service, _) = CreateService(db);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "2026-0003",
            FirstName = "Deactivated",
            LastName = "User",
            Email = "deactivated@gmail.com",
            IsEmailVerified = true,
            IsDeactivated = true,
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var result = await service.TempChangeVerifiedAccountEmailAsync(user.Id, "test-003@example.com");

        Assert.False(result.IsSuccess);
        Assert.Contains("not found, deactivated, or archived", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async System.Threading.Tasks.Task TempChangeVerifiedAccountEmailAsync_DuplicateEmail_ReturnsFailure()
    {
        await using var db = CreateInMemoryDb();
        var (service, _) = CreateService(db);

        var user1 = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "2026-0004",
            FirstName = "User",
            LastName = "One",
            Email = "user1@gmail.com",
            IsEmailVerified = true,
            IsDeactivated = false,
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        var user2 = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "2026-0005",
            FirstName = "User",
            LastName = "Two",
            Email = "taken@example.com",
            IsEmailVerified = true,
            IsDeactivated = false,
            Role = UserRole.Manager,
            PasswordHash = "hash"
        };
        db.Users.AddRange(user1, user2);
        await db.SaveChangesAsync();

        var result = await service.TempChangeVerifiedAccountEmailAsync(user1.Id, "TAKEN@example.com");

        Assert.False(result.IsSuccess);
        Assert.Contains("already in use", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void TempChangeVerifiedEmail_ControllerAction_RequiresManagerOnlyPolicy()
    {
        var method = typeof(UserController).GetMethod(nameof(UserController.TempChangeVerifiedEmail));
        Assert.NotNull(method);

        var authorizeAttr = method!.GetCustomAttribute<AuthorizeAttribute>();
        Assert.NotNull(authorizeAttr);
        Assert.Equal("ManagerOnly", authorizeAttr!.Policy);
    }
}
