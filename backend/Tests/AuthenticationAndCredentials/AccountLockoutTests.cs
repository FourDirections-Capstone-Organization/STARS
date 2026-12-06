using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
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

    private static AuthService CreateAuthService(AppDbContext db, CapturingEmailQueue? emailQueue = null)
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
            NullLogger<AuthService>.Instance,
            emailQueue: emailQueue);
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

    private static User CreateActiveUser(string empNo, string email, string password)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = empNo,
            Email = email,
            FirstName = "Test",
            LastName = "User",
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async Task Attempt1And2Warnings_DoNotContainLockoutOrLockedSubstring()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser("0099", "warn0099@stars.test", "CorrectPass123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        var attempt1 = await auth.LoginAsync(new LoginDTO { Identifier = "0099", Password = "Wrong1!" });
        Assert.False(attempt1.IsSuccess);
        Assert.Contains("2 attempt(s) remaining", attempt1.Message);
        Assert.DoesNotContain("lockout", attempt1.Message!, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("locked", attempt1.Message!, StringComparison.OrdinalIgnoreCase);

        var attempt2 = await auth.LoginAsync(new LoginDTO { Identifier = "0099", Password = "Wrong2!" });
        Assert.False(attempt2.IsSuccess);
        Assert.Contains("1 attempt(s) remaining", attempt2.Message);
        Assert.DoesNotContain("lockout", attempt2.Message!, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("locked", attempt2.Message!, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task UnknownIdentifier_ReturnsPlainInvalidCredentials_WithoutAttemptWarning()
    {
        using var db = CreateDbContext();
        var auth = CreateAuthService(db);

        var result = await auth.LoginAsync(new LoginDTO { Identifier = "EMP-DMS-ONLY-001", Password = "Wrong!" });
        Assert.False(result.IsSuccess);
        Assert.Equal("Invalid credentials", result.Message);
    }

    [Fact]
    public async Task Attempt3Lockout_SyncsCompanionDeactivation_OnlyWhenAllowedSystemsIncludeDmsOrFoms()
    {
        using var db = CreateDbContext();
        var starsOnlyUser = CreateActiveUser("0101", "starsonly@stars.test", "CorrectPass123!");
        starsOnlyUser.AllowedSystems = "STARS";
        var multiSystemUser = CreateActiveUser("0102", "multisys@stars.test", "CorrectPass123!");
        multiSystemUser.AllowedSystems = "STARS,DMS,FOMS";
        db.Users.AddRange(starsOnlyUser, multiSystemUser);
        await db.SaveChangesAsync();

        var dmsMock = new Mock<Backend.Modules.DmsIntegration.IDmsIntegrationService>();
        dmsMock.SetupGet(d => d.IsConfigured).Returns(true);
        dmsMock.Setup(d => d.ProvisionEmployeeAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        var fomsMock = new Mock<Backend.Modules.FomsIntegration.IFomsIntegrationService>();
        fomsMock.SetupGet(f => f.IsConfigured).Returns(true);
        fomsMock.Setup(f => f.ProvisionUserAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
                It.IsAny<DateTime?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        var auth = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<ILogger<AuthService>>(),
            dmsService: dmsMock.Object,
            fomsService: fomsMock.Object);

        // Lock STARS-only user -> 0 companion calls
        for (int i = 0; i < 3; i++)
            await auth.LoginAsync(new LoginDTO { Identifier = "0101", Password = "Wrong!" });

        dmsMock.Verify(d => d.ProvisionEmployeeAsync(
            "0101", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
        fomsMock.Verify(f => f.ProvisionUserAsync(
            "0101", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
            It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);

        // Lock multi-system user -> DMS Locked + FOMS Inactive
        for (int i = 0; i < 3; i++)
            await auth.LoginAsync(new LoginDTO { Identifier = "0102", Password = "Wrong!" });

        dmsMock.Verify(d => d.ProvisionEmployeeAsync(
            "0102", It.IsAny<string>(), It.IsAny<string?>(), null,
            null, null, "Locked"), Times.Once);
        fomsMock.Verify(f => f.ProvisionUserAsync(
            "0102", "0102", It.IsAny<string?>(), It.IsAny<string?>(),
            null, It.IsAny<string?>(), It.IsAny<string?>(), null, null, "Inactive"), Times.Once);
    }

    [Fact]
    public async Task Login_ManagerRole_ExemptFromFailedAttemptsAndLockout()
    {
        using var db = CreateDbContext();
        var manager = CreateActiveUser("MGR001", "mgr001@stars.test", "ManagerPass123!");
        manager.Role = UserRole.Manager;
        manager.AllowedSystems = "STARS,DMS,FOMS";
        db.Users.Add(manager);
        await db.SaveChangesAsync();

        var dmsMock = new Mock<IDmsIntegrationService>();
        dmsMock.SetupGet(d => d.IsConfigured).Returns(true);
        var fomsMock = new Mock<IFomsIntegrationService>();
        fomsMock.SetupGet(f => f.IsConfigured).Returns(true);

        var emailQueue = new CapturingEmailQueue();
        var auth = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<ILogger<AuthService>>(),
            dmsService: dmsMock.Object,
            fomsService: fomsMock.Object,
            emailQueue: emailQueue);

        // Establish an active session first
        var initialLogin = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });
        Assert.True(initialLogin.IsSuccess);

        for (int i = 0; i < 5; i++)
        {
            var res = await auth.LoginAsync(new LoginDTO { Identifier = "MGR001", Password = $"Wrong{i}!" });
            Assert.False(res.IsSuccess);
            Assert.Equal("Invalid credentials", res.Message);
            Assert.Equal("STARS_INVALID_CREDENTIALS", res.Code);
        }

        var updated = await db.Users.FindAsync(manager.Id);
        Assert.NotNull(updated);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.True(updated.IsActive);
        Assert.False(updated.IsDeactivated);
        Assert.Null(updated.LockoutReason);
        Assert.Null(updated.LockedOutAt);

        var activeSessions = await db.UserSessions.Where(s => s.UserId == manager.Id && s.RevokedAt == null).ToListAsync();
        Assert.NotEmpty(activeSessions);

        dmsMock.Verify(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
        fomsMock.Verify(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
            It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);

        var success = await auth.LoginAsync(new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });
        Assert.True(success.IsSuccess);
    }

    [Fact]
    public async Task Login_ManagerRole_PreExistingAutoLockout_SelfHealsAndSucceeds()
    {
        using var db = CreateDbContext();
        var manager = CreateActiveUser("MGR001", "mgr001@stars.test", "ManagerPass123!");
        manager.Role = UserRole.Manager;
        manager.IsDeactivated = true;
        manager.IsActive = false;
        manager.FailedLoginAttempts = 3;
        manager.LockedOutAt = DateTime.UtcNow.AddMinutes(-10);
        manager.LockoutReason = "FailedLoginAttempts";
        db.Users.Add(manager);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);
        var res = await auth.LoginAsync(new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });

        Assert.True(res.IsSuccess);

        var updated = await db.Users.FindAsync(manager.Id);
        Assert.NotNull(updated);
        Assert.False(updated!.IsDeactivated);
        Assert.True(updated.IsActive);
        Assert.Equal(0, updated.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
    }

    [Fact]
    public async Task Login_NonManager_FullResetCycle_TwoFailuresThenSuccessThenOneFailure()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser("0201", "user0201@stars.test", "CorrectPass123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auth = CreateAuthService(db);

        var fail1 = await auth.LoginAsync(new LoginDTO { Identifier = "0201", Password = "Wrong1!" });
        Assert.False(fail1.IsSuccess);
        Assert.Equal("STARS_INVALID_CREDENTIALS", fail1.Code);

        var fail2 = await auth.LoginAsync(new LoginDTO { Identifier = "0201", Password = "Wrong2!" });
        Assert.False(fail2.IsSuccess);
        Assert.Equal("STARS_INVALID_CREDENTIALS", fail2.Code);

        var success = await auth.LoginAsync(new LoginDTO { Identifier = "0201", Password = "CorrectPass123!" });
        Assert.True(success.IsSuccess);

        var afterSuccess = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, afterSuccess!.FailedLoginAttempts);

        var failAfterReset = await auth.LoginAsync(new LoginDTO { Identifier = "0201", Password = "Wrong3!" });
        Assert.False(failAfterReset.IsSuccess);
        Assert.Contains("2 attempt(s) remaining", failAfterReset.Message);
        Assert.Equal("STARS_INVALID_CREDENTIALS", failAfterReset.Code);

        var afterThirdFail = await db.Users.FindAsync(user.Id);
        Assert.Equal(1, afterThirdFail!.FailedLoginAttempts);
        Assert.False(afterThirdFail.IsDeactivated);
        Assert.True(afterThirdFail.IsActive);
    }

    [Fact]
    public async Task Login_NonManager_SecondDeviceSuccess_ResetsFailedLoginAttemptsToZero()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser("0202", "user0202@stars.test", "CorrectPass123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var emailQueue = new CapturingEmailQueue();
        var auth = CreateAuthService(db, emailQueue);

        // Device 1 login creates active session
        var device1 = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "0202", Password = "CorrectPass123!" });
        Assert.True(device1.IsSuccess);

        await auth.LoginAsync(new LoginDTO { Identifier = "0202", Password = "Wrong1!" });
        await auth.LoginAsync(new LoginDTO { Identifier = "0202", Password = "Wrong2!" });

        var device2 = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "0202", Password = "CorrectPass123!" });
        Assert.True(device2.IsSuccess);
        Assert.NotNull(device2.Data);
        Assert.NotEqual(device1.Data!.SessionId, device2.Data!.SessionId);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.NotNull(updated);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
    }

    [Fact]
    public async Task Login_UnknownIdentifier_ReturnsInvalidCredentialsWithNullCode()
    {
        using var db = CreateDbContext();
        var auth = CreateAuthService(db);

        var res = await auth.LoginAsync(new LoginDTO { Identifier = "UNKNOWN-999", Password = "AnyPassword!" });

        Assert.False(res.IsSuccess);
        Assert.Equal("Invalid credentials", res.Message);
        Assert.Null(res.Code);
    }

    [Fact]
    public async Task Login_DmsOnlyManagerRole_Enforces3AttemptLockout()
    {
        using var db = CreateDbContext();
        var dmsOnlyUser = CreateActiveUser("DMS001", "dms001@stars.test", "CorrectPass123!");
        dmsOnlyUser.Role = UserRole.Manager;
        dmsOnlyUser.AllowedSystems = "DMS";
        dmsOnlyUser.DmsRole = "Admin";
        db.Users.Add(dmsOnlyUser);
        await db.SaveChangesAsync();

        var dmsMock = new Mock<IDmsIntegrationService>();
        dmsMock.SetupGet(d => d.IsConfigured).Returns(true);
        dmsMock.Setup(d => d.ProvisionEmployeeAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true, "OK"));

        var auth = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<ILogger<AuthService>>(),
            dmsService: dmsMock.Object);

        for (int i = 0; i < 3; i++)
            await auth.LoginAsync(new LoginDTO { Identifier = "DMS001", Password = "Wrong!" });

        var updated = await db.Users.FindAsync(dmsOnlyUser.Id);
        Assert.NotNull(updated);
        Assert.True(updated!.IsDeactivated);
        Assert.Equal("FailedLoginAttempts", updated.LockoutReason);
        dmsMock.Verify(d => d.ProvisionEmployeeAsync(
            "DMS001", It.IsAny<string>(), "Admin", null, null, null, "Locked"), Times.Once);
    }

    [Fact]
    public async Task Attempt3Lockout_SyncsCompanionDeactivation_UsesDmsRoleAndFomsEmployeeNumber()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser("EMP-777", "emp777@stars.test", "CorrectPass123!");
        user.AllowedSystems = "STARS,DMS,FOMS";
        user.DmsRole = "Driver";
        user.FomsRole = "Finance Manager";
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var dmsMock = new Mock<IDmsIntegrationService>();
        dmsMock.SetupGet(d => d.IsConfigured).Returns(true);
        dmsMock.Setup(d => d.ProvisionEmployeeAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true, "OK"));

        var fomsMock = new Mock<IFomsIntegrationService>();
        fomsMock.SetupGet(f => f.IsConfigured).Returns(true);
        fomsMock.Setup(f => f.ProvisionUserAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
                It.IsAny<DateTime?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true, "OK"));

        var auth = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<ILogger<AuthService>>(),
            dmsService: dmsMock.Object,
            fomsService: fomsMock.Object);

        for (int i = 0; i < 3; i++)
            await auth.LoginAsync(new LoginDTO { Identifier = "EMP-777", Password = "Wrong!" });

        dmsMock.Verify(d => d.ProvisionEmployeeAsync(
            "EMP-777", It.IsAny<string>(), "Driver", null, null, null, "Locked"), Times.Once);
        fomsMock.Verify(f => f.ProvisionUserAsync(
            "EMP-777", "EMP-777", It.IsAny<string?>(), "emp777@stars.test",
            null, "Finance Manager", It.IsAny<string?>(), null, null, "Inactive"), Times.Once);
    }
}
