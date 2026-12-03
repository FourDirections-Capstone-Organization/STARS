using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.Extensions.Configuration;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

public class AccountLockoutTests
{
    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static AuthService CreateAuthService(AppDbContext db)
    {
        var mockEmail = new Mock<IEmailService>();
        var audit = new Mock<IAuditLogService>().Object;
        var jwtOptions = Options.Create(new JwtSettings
        {
            SecretKey = "SuperSecretKeyForTestingPurposes12345!",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        });
        return new AuthService(
            db,
            jwtOptions,
            mockEmail.Object,
            audit,
            NullLogger<AuthService>.Instance);
    }

    private static UserService CreateUserService(AppDbContext db)
    {
        return new UserService(
            db,
            new Mock<IEmailService>().Object,
            new Mock<IEmailVerificationService>().Object,
            new Mock<IAuditLogService>().Object,
            new Mock<IDmsIntegrationService>().Object,
            new Mock<IFomsIntegrationService>().Object,
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance);
    }

    private static User CreateTestUser(string password = "Password123!")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-LOCK-01",
            Email = "lockout.test@example.com",
            Username = "lockouttest",
            FirstName = "Lockout",
            LastName = "Tester",
            ContactNumber = "09171234567",
            IsActive = true,
            IsDeactivated = false,
            IsPasswordChanged = true,
            IsEmailVerified = true,
            HasAcceptedTerms = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async Task Login_FirstAndSecondFailures_IncrementCounterAndReturnRemainingAttempts()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        var first = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "WrongPassword1!" });
        Assert.False(first.IsSuccess);
        Assert.Contains("2 attempt(s) remaining", first.Message);

        var second = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "WrongPassword2!" });
        Assert.False(second.IsSuccess);
        Assert.Contains("1 attempt(s) remaining", second.Message);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.Equal(2, updated!.FailedLoginAttempts);
        Assert.False(updated.IsDeactivated);
        Assert.True(updated.IsActive);
        Assert.Null(updated.LockedOutAt);
    }

    [Fact]
    public async Task Login_ThirdConsecutiveFailure_LocksAccountWithFailedLoginAttemptsReason()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong1!" });
        await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong2!" });
        var third = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong3!" });

        Assert.False(third.IsSuccess);
        Assert.Contains("3 consecutive failed login attempts", third.Message);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.Equal(3, updated!.FailedLoginAttempts);
        Assert.True(updated.IsDeactivated);
        Assert.False(updated.IsActive);
        Assert.NotNull(updated.LockedOutAt);
        Assert.Equal("FailedLoginAttempts", updated.LockoutReason);
    }

    [Fact]
    public async Task Login_SuccessAfterFailures_ResetsFailedLoginAttemptsToZero()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser("CorrectPass123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong1!" });
        await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong2!" });

        var success = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.True(success.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
    }

    [Fact]
    public async Task Login_WhenAlreadyLockedOut_ReturnsLockoutMessageWithoutIncrementing()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser("CorrectPass123!");
        user.IsDeactivated = true;
        user.IsActive = false;
        user.FailedLoginAttempts = 3;
        user.LockedOutAt = DateTime.UtcNow.AddMinutes(-5);
        user.LockoutReason = "FailedLoginAttempts";
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        var attempt = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.False(attempt.IsSuccess);
        Assert.Contains("3 consecutive failed login attempts", attempt.Message);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(3, updated!.FailedLoginAttempts);
    }

    [Fact]
    public async Task ActivateAsync_AfterLockout_UnlocksAccountAndAllowsLogin()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser("CorrectPass123!");
        user.IsDeactivated = true;
        user.IsActive = false;
        user.FailedLoginAttempts = 3;
        user.LockedOutAt = DateTime.UtcNow.AddMinutes(-5);
        user.LockoutReason = "FailedLoginAttempts";
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var userService = CreateUserService(db);
        var activateResult = await userService.ActivateAsync(user.Id, Guid.NewGuid());
        Assert.True(activateResult.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.False(updated!.IsDeactivated);
        Assert.True(updated.IsActive);
        Assert.Equal(0, updated.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);

        var auth = CreateAuthService(db);
        var loginResult = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.True(loginResult.IsSuccess);
    }
}
