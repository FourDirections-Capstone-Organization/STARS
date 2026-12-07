using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Controllers;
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
using Backend.Modules.Utilities;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Progressive login lockout: 5 failed attempts per tier, 15 / 30 / 60 minute temporary lockouts,
/// 24 hour tier decay, cache-first rejection, and the reset paths (success, password reset, Manager unlock).
/// </summary>
public class AccountLockoutTests
{
    private const string Ip = "203.0.113.10";
    private const string ChromeUserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static MemoryLoginLockoutCache CreateCache() => new(new MemoryCache(new MemoryCacheOptions()));

    private static AuthService CreateAuthService(
        AppDbContext db,
        ILoginLockoutCache? cache = null,
        CapturingEmailQueue? emailQueue = null,
        IAuditLogService? audit = null,
        IDmsIntegrationService? dms = null,
        IFomsIntegrationService? foms = null,
        LockoutSettings? lockoutSettings = null,
        IEmailService? emailService = null)
    {
        var jwtOptions = Options.Create(new JwtSettings
        {
            SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7,
            PasswordResetTokenExpirationInHours = 1
        });
        return new AuthService(
            db,
            jwtOptions,
            emailService ?? Mock.Of<IEmailService>(),
            audit ?? Mock.Of<IAuditLogService>(),
            NullLogger<AuthService>.Instance,
            dmsService: dms,
            fomsService: foms,
            emailQueue: emailQueue,
            lockoutSettings: lockoutSettings is null ? null : Options.Create(lockoutSettings),
            loginLockoutCache: cache);
    }

    private static UserService CreateUserService(AppDbContext db, ILoginLockoutCache? cache = null, IAuditLogService? audit = null)
    {
        return new UserService(
            db,
            new Mock<IEmailService>().Object,
            new Mock<IEmailVerificationService>().Object,
            audit ?? new Mock<IAuditLogService>().Object,
            new Mock<IDmsIntegrationService>().Object,
            new Mock<IFomsIntegrationService>().Object,
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance,
            loginLockoutCache: cache);
    }

    private static User CreateActiveUser(
        string empNo = "EMP-LOCK-01",
        string email = "lockout.test@example.com",
        string password = "CorrectPass123!",
        string username = "lockouttest")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = empNo,
            Email = email,
            Username = username,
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

    private static async Task<User> SeedAsync(AppDbContext db, User user)
    {
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static Task<ApiResponseDTO<AuthResponseDTO>> FailAsync(AuthService auth, string identifier) =>
        auth.LoginAsync(new LoginDTO { Identifier = identifier, Password = "WrongPassword1!" }, Ip, ChromeUserAgent);

    private static async Task<ApiResponseDTO<AuthResponseDTO>> FailTimesAsync(AuthService auth, string identifier, int times)
    {
        ApiResponseDTO<AuthResponseDTO>? last = null;
        for (var i = 0; i < times; i++)
            last = await FailAsync(auth, identifier);
        return last!;
    }

    /// <summary>Moves the stored lockout end into the past and drops the cached entry, as if it had expired.</summary>
    private static async Task ExpireLockoutAsync(AppDbContext db, ILoginLockoutCache? cache, Guid userId)
    {
        var user = await db.Users.FindAsync(userId);
        user!.LockoutEndUtc = DateTime.UtcNow.AddSeconds(-1);
        await db.SaveChangesAsync();
        cache?.Invalidate(userId);
    }

    private static void AssertLockedOut(ApiResponseDTO<AuthResponseDTO> result, int expectedTier, int expectedSeconds)
    {
        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.AuthCodeLockedOut, result.Code);
        Assert.Equal(expectedTier, result.LockoutTier);
        Assert.NotNull(result.RetryAfterSeconds);
        Assert.InRange(result.RetryAfterSeconds!.Value, expectedSeconds - 5, expectedSeconds);
        Assert.NotNull(result.LockoutEndUtc);
        Assert.Equal(DateTimeKind.Utc, result.LockoutEndUtc!.Value.Kind);
        Assert.Contains("temporarily locked", result.Message);
        Assert.Contains("Forgot Password", result.Message);
    }

    // ---- EC-01 / EC-02: attempts 1..4 warn, the 5th starts a Tier 1 lockout ----

    [Fact]
    public async Task Login_FailuresOneToFour_ReturnRemainingAttemptsWithoutLockout()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var auth = CreateAuthService(db, CreateCache());

        for (var expectedRemaining = 4; expectedRemaining >= 1; expectedRemaining--)
        {
            var result = await FailAsync(auth, user.EmployeeNumber);

            Assert.False(result.IsSuccess);
            Assert.Equal(AuthService.AuthCodeInvalidCredentials, result.Code);
            Assert.Equal(expectedRemaining, result.RemainingAttempts);
            Assert.Contains($"{expectedRemaining} attempt(s) remaining", result.Message);
            Assert.DoesNotContain("lock", result.Message, StringComparison.OrdinalIgnoreCase);
            Assert.Null(result.LockoutTier);
            Assert.Null(result.RetryAfterSeconds);
        }

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(4, updated!.FailedLoginAttempts);
        Assert.Equal(0, updated.LockoutTier);
        Assert.Null(updated.LockoutEndUtc);
        Assert.Null(updated.LockedOutAt);
        Assert.NotNull(updated.LastFailedLoginAt);
        Assert.False(updated.IsDeactivated);
        Assert.True(updated.IsActive);
    }

    [Fact]
    public async Task Login_FifthFailure_StartsTier1FifteenMinuteLockoutWithoutDeactivating()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var auth = CreateAuthService(db, CreateCache());

        var before = DateTime.UtcNow;
        var fifth = await FailTimesAsync(auth, user.EmployeeNumber, 5);

        AssertLockedOut(fifth, expectedTier: 1, expectedSeconds: 900);
        Assert.Contains("15 minutes (Tier 1)", fifth.Message);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(1, updated!.LockoutTier);
        Assert.Equal(0, updated.FailedLoginAttempts);
        Assert.Equal("FailedLoginAttempts", updated.LockoutReason);
        Assert.NotNull(updated.LockedOutAt);
        Assert.InRange(updated.LockoutEndUtc!.Value, before.AddMinutes(15), DateTime.UtcNow.AddMinutes(15));
        Assert.False(updated.IsDeactivated);
        Assert.True(updated.IsActive);
    }

    [Fact]
    public async Task Login_RespectsConfiguredAttemptsPerTier()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var auth = CreateAuthService(db, CreateCache(), lockoutSettings: new LockoutSettings { AttemptsPerTier = 3 });

        var second = await FailTimesAsync(auth, user.EmployeeNumber, 2);
        Assert.Equal(1, second.RemainingAttempts);

        var third = await FailAsync(auth, user.EmployeeNumber);
        AssertLockedOut(third, expectedTier: 1, expectedSeconds: 900);
    }

    // ---- EC-03: attempts during an active lockout ----

    [Fact]
    public async Task Login_DuringLockout_CorrectPasswordIsRejectedFromCacheWithoutCountingOrEscalating()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        // Remove the lockout from the row: only the cache can still reject the attempt
        var stored = await db.Users.FindAsync(user.Id);
        var lockoutEnd = stored!.LockoutEndUtc;
        stored.LockoutEndUtc = null;
        await db.SaveChangesAsync();

        var attempt = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" }, Ip, ChromeUserAgent);
        AssertLockedOut(attempt, expectedTier: 1, expectedSeconds: 900);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Equal(1, updated.LockoutTier);
        Assert.NotNull(lockoutEnd);
    }

    [Fact]
    public async Task Login_DuringLockout_WithoutCache_RejectsFromDatabaseBeforePasswordCheck()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var auth = CreateAuthService(db, cache: null);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        for (var i = 0; i < 3; i++)
        {
            var attempt = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
            AssertLockedOut(attempt, expectedTier: 1, expectedSeconds: 900);
        }

        var wrong = await FailAsync(auth, user.EmployeeNumber);
        AssertLockedOut(wrong, expectedTier: 1, expectedSeconds: 900);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Equal(1, updated.LockoutTier);
    }

    [Fact]
    public async Task Login_DatabaseLockoutOnCacheMiss_RewarmsCache()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.LockoutTier = 2;
        user.LockoutEndUtc = DateTime.UtcNow.AddMinutes(20);
        user.LockedOutAt = DateTime.UtcNow.AddMinutes(-10);
        user.LockoutReason = "FailedLoginAttempts";
        await SeedAsync(db, user);

        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);

        var attempt = await FailAsync(auth, user.Email);
        AssertLockedOut(attempt, expectedTier: 2, expectedSeconds: 1200);

        Assert.True(cache.TryGet(user.EmployeeNumber, out var entry));
        Assert.Equal(user.Id, entry.UserId);
        Assert.Equal(2, entry.LockoutTier);
    }

    // ---- EC-04 / EC-05 / EC-06: escalation 15 -> 30 -> 60 minutes, capped ----

    [Fact]
    public async Task Login_TierEscalation_FifteenThirtySixtyMinutesThenCapped()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);

        AssertLockedOut(await FailTimesAsync(auth, user.EmployeeNumber, 5), expectedTier: 1, expectedSeconds: 900);

        await ExpireLockoutAsync(db, cache, user.Id);
        var afterExpiry = await FailAsync(auth, user.EmployeeNumber);
        Assert.Equal(4, afterExpiry.RemainingAttempts);
        var tier2 = await FailTimesAsync(auth, user.EmployeeNumber, 4);
        AssertLockedOut(tier2, expectedTier: 2, expectedSeconds: 1800);
        Assert.Contains("30 minutes (Tier 2)", tier2.Message);

        await ExpireLockoutAsync(db, cache, user.Id);
        var tier3 = await FailTimesAsync(auth, user.EmployeeNumber, 5);
        AssertLockedOut(tier3, expectedTier: 3, expectedSeconds: 3600);

        await ExpireLockoutAsync(db, cache, user.Id);
        var tier4 = await FailTimesAsync(auth, user.EmployeeNumber, 5);
        AssertLockedOut(tier4, expectedTier: 3, expectedSeconds: 3600);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(3, updated!.LockoutTier);
        Assert.False(updated.IsDeactivated);
    }

    // ---- EC-07: success after expiry resets everything ----

    [Fact]
    public async Task Login_CorrectPasswordAfterExpiry_SucceedsAndClearsLockoutState()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);
        await ExpireLockoutAsync(db, cache, user.Id);
        await FailTimesAsync(auth, user.EmployeeNumber, 2);

        var success = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.True(success.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Equal(0, updated.LockoutTier);
        Assert.Null(updated.LockoutEndUtc);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
        Assert.Null(updated.LastFailedLoginAt);
        Assert.False(cache.TryGet(user.EmployeeNumber, out _));
    }

    [Fact]
    public async Task Login_SuccessAfterFailures_RestartsTheCount()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var auth = CreateAuthService(db, CreateCache());

        await FailTimesAsync(auth, user.EmployeeNumber, 3);
        Assert.True((await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" })).IsSuccess);

        var next = await FailAsync(auth, user.EmployeeNumber);
        Assert.Equal(4, next.RemainingAttempts);
        Assert.Equal(1, (await db.Users.FindAsync(user.Id))!.FailedLoginAttempts);
    }

    [Fact]
    public async Task Login_SecondDeviceSuccess_ResetsFailedLoginAttemptsToZero()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser("0202", "user0202@stars.test"));
        var emailQueue = new CapturingEmailQueue();
        var auth = CreateAuthService(db, CreateCache(), emailQueue);

        var device1 = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "0202", Password = "CorrectPass123!" });
        Assert.True(device1.IsSuccess);

        await FailTimesAsync(auth, "0202", 2);

        var device2 = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "0202", Password = "CorrectPass123!" });
        Assert.True(device2.IsSuccess);
        Assert.NotEqual(device1.Data!.SessionId, device2.Data!.SessionId);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
    }

    // ---- EC-08: 24 hour clean-window decay ----

    [Fact]
    public async Task Login_FailureAfterCleanWindow_DecaysTierAndCount()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.LockoutTier = 2;
        user.FailedLoginAttempts = 3;
        user.LockoutEndUtc = DateTime.UtcNow.AddHours(-24);
        user.LastFailedLoginAt = DateTime.UtcNow.AddHours(-25);
        await SeedAsync(db, user);
        var auth = CreateAuthService(db, CreateCache());

        var result = await FailAsync(auth, user.EmployeeNumber);
        Assert.Equal(4, result.RemainingAttempts);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.LockoutTier);
        Assert.Equal(1, updated.FailedLoginAttempts);

        // Back to Tier 1, not Tier 3
        AssertLockedOut(await FailTimesAsync(auth, user.EmployeeNumber, 4), expectedTier: 1, expectedSeconds: 900);
    }

    [Fact]
    public async Task Login_FailureWithinCleanWindow_KeepsTierAndEscalates()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.LockoutTier = 1;
        user.LockoutEndUtc = DateTime.UtcNow.AddMinutes(-30);
        user.LastFailedLoginAt = DateTime.UtcNow.AddMinutes(-45);
        await SeedAsync(db, user);
        var auth = CreateAuthService(db, CreateCache());

        AssertLockedOut(await FailTimesAsync(auth, user.EmployeeNumber, 5), expectedTier: 2, expectedSeconds: 1800);
    }

    // ---- EC-09: self-service password reset clears the lockout ----

    [Fact]
    public async Task ResetPassword_WhileLocked_ClearsLockoutAndCacheSoUserCanLogInImmediately()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);
        Assert.True(cache.TryGet(user.EmployeeNumber, out _));

        const string rawToken = "reset-token-for-locked-user";
        var stored = await db.Users.FindAsync(user.Id);
        stored!.PasswordResetToken = TokenHasher.HashToken(rawToken);
        stored.PasswordResetTokenExpiry = DateTime.UtcNow.AddHours(1);
        await db.SaveChangesAsync();

        var reset = await auth.ResetPasswordAsync(new ResetPasswordDTO
        {
            Token = rawToken,
            NewPassword = "BrandNewPass456!",
            ConfirmPassword = "BrandNewPass456!"
        });
        Assert.True(reset.IsSuccess, reset.Message);

        Assert.False(cache.TryGet(user.EmployeeNumber, out _));
        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.LockoutTier);
        Assert.Null(updated.LockoutEndUtc);
        Assert.Null(updated.LockoutReason);

        var login = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "BrandNewPass456!" });
        Assert.True(login.IsSuccess);
    }

    [Fact]
    public async Task ForgotPassword_WhileTemporarilyLocked_StillSendsResetEmail()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var emailService = new Mock<IEmailService>();
        var auth = CreateAuthService(db, CreateCache(), emailService: emailService.Object);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        var result = await auth.ForgotPasswordAsync(
            new ForgotPasswordDTO { EmployeeNumber = user.EmployeeNumber, Email = user.Email },
            "http://localhost:5173/reset-password");

        Assert.True(result.IsSuccess);
        emailService.Verify(e => e.SendPasswordResetEmailAsync(
            user.Email, It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>()), Times.Once);
    }

    // ---- EC-10: Manager early unlock ----

    [Fact]
    public async Task UnlockAsync_WhileLocked_ClearsLoginAndMfaLockoutCacheAndAudits()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        var stored = await db.Users.FindAsync(user.Id);
        stored!.MfaConsecutiveFailedAttempts = 5;
        stored.MfaLockedUntil = DateTime.UtcNow.AddMinutes(10);
        await db.SaveChangesAsync();

        var audit = new Mock<IAuditLogService>();
        var managerId = Guid.NewGuid();
        var unlock = await CreateUserService(db, cache, audit.Object).UnlockAsync(user.Id, managerId);

        Assert.True(unlock.IsSuccess);
        Assert.Equal("User account unlocked successfully.", unlock.Message);
        Assert.False(cache.TryGet(user.EmployeeNumber, out _));

        var updated = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, updated!.FailedLoginAttempts);
        Assert.Equal(0, updated.LockoutTier);
        Assert.Null(updated.LockoutEndUtc);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
        Assert.Null(updated.LastFailedLoginAt);
        Assert.Equal(0, updated.MfaConsecutiveFailedAttempts);
        Assert.Null(updated.MfaLockedUntil);

        audit.Verify(a => a.StageLog(
            managerId, AuditActionType.Update, "User", user.Id, null,
            It.Is<string>(d => d.Contains("Login lockout cleared")), "UserManagement",
            It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);

        var login = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.True(login.IsSuccess);
    }

    [Fact]
    public async Task UnlockAsync_RejectsMissingArchivedAndDeactivatedUsers()
    {
        using var db = CreateDbContext();
        var archived = CreateActiveUser("ARC-1", "arc@stars.test", username: "arc");
        archived.IsArchived = true;
        var deactivated = CreateActiveUser("DEA-1", "dea@stars.test", username: "dea");
        deactivated.IsDeactivated = true;
        deactivated.IsActive = false;
        db.Users.AddRange(archived, deactivated);
        await db.SaveChangesAsync();
        var users = CreateUserService(db, CreateCache());

        var missing = await users.UnlockAsync(Guid.NewGuid());
        Assert.False(missing.IsSuccess);
        Assert.Contains("not found", missing.Message);

        Assert.False((await users.UnlockAsync(archived.Id)).IsSuccess);

        var deactivatedResult = await users.UnlockAsync(deactivated.Id);
        Assert.False(deactivatedResult.IsSuccess);
        Assert.True((await db.Users.FindAsync(deactivated.Id))!.IsDeactivated);
    }

    [Fact]
    public async Task ActivateAsync_LegacyAutoLockout_ClearsAllLockoutFieldsAndAllowsLogin()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.IsDeactivated = true;
        user.IsActive = false;
        user.FailedLoginAttempts = 3;
        user.LockedOutAt = DateTime.UtcNow.AddMinutes(-5);
        user.LockoutReason = "FailedLoginAttempts";
        user.LockoutTier = 1;
        user.LastFailedLoginAt = DateTime.UtcNow.AddMinutes(-5);
        await SeedAsync(db, user);
        var cache = CreateCache();

        var activate = await CreateUserService(db, cache).ActivateAsync(user.Id, Guid.NewGuid());
        Assert.True(activate.IsSuccess);

        var updated = await db.Users.FindAsync(user.Id);
        Assert.False(updated!.IsDeactivated);
        Assert.True(updated.IsActive);
        Assert.Equal(0, updated.FailedLoginAttempts);
        Assert.Equal(0, updated.LockoutTier);
        Assert.Null(updated.LockoutEndUtc);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
        Assert.Null(updated.LastFailedLoginAt);

        var login = await CreateAuthService(db, cache).LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });
        Assert.True(login.IsSuccess);
    }

    [Fact]
    public async Task UserList_ExposesTemporaryLockoutState()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        await FailTimesAsync(CreateAuthService(db, cache), user.EmployeeNumber, 5);

        var byId = await CreateUserService(db, cache).GetByIdAsync(user.Id);

        Assert.True(byId.IsSuccess);
        Assert.True(byId.Data!.IsTemporarilyLocked);
        Assert.Equal(1, byId.Data.LockoutTier);
        Assert.NotNull(byId.Data.LockoutEndUtc);
        Assert.Equal("Active", byId.Data.AccountStatus);
    }

    // ---- EC-11: every identifier shares one lockout ----

    [Fact]
    public async Task Login_LockedViaEmployeeNumber_IsRejectedViaEmailAndUsernameFromCache()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        // Only the cache knows about the lockout now
        var stored = await db.Users.FindAsync(user.Id);
        stored!.LockoutEndUtc = null;
        await db.SaveChangesAsync();

        foreach (var identifier in new[] { user.Email.ToUpperInvariant(), user.Username!, $"  {user.EmployeeNumber.ToLowerInvariant()} " })
        {
            var attempt = await auth.LoginAsync(new LoginDTO { Identifier = identifier, Password = "CorrectPass123!" });
            AssertLockedOut(attempt, expectedTier: 1, expectedSeconds: 900);
        }

        await CreateUserService(db, cache).UnlockAsync(user.Id);

        Assert.False(cache.TryGet(user.EmployeeNumber, out _));
        Assert.False(cache.TryGet(user.Email, out _));
        Assert.False(cache.TryGet(user.Username!, out _));
    }

    // ---- EC-12: Manager exemption and legacy rows ----

    [Fact]
    public async Task Login_StarsManager_GetsTemporaryLockoutWithoutDeactivation()
    {
        using var db = CreateDbContext();
        var manager = CreateActiveUser("MGR001", "mgr001@stars.test", "ManagerPass123!", "mgr001");
        manager.Role = UserRole.Manager;
        manager.AllowedSystems = "STARS,DMS,FOMS";
        await SeedAsync(db, manager);

        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        var foms = new Mock<IFomsIntegrationService>();
        foms.SetupGet(f => f.IsConfigured).Returns(true);
        var emailQueue = new CapturingEmailQueue();
        var auth = CreateAuthService(db, CreateCache(), emailQueue, dms: dms.Object, foms: foms.Object);

        var initialLogin = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });
        Assert.True(initialLogin.IsSuccess);

        for (var expectedRemaining = 4; expectedRemaining >= 1; expectedRemaining--)
        {
            var res = await FailAsync(auth, "MGR001");
            Assert.Equal(AuthService.AuthCodeInvalidCredentials, res.Code);
            Assert.Equal(expectedRemaining, res.RemainingAttempts);
        }

        AssertLockedOut(await FailAsync(auth, "MGR001"), expectedTier: 1, expectedSeconds: 900);

        // Even the correct password is refused until the lockout ends
        var duringLockout = await auth.LoginAsync(new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });
        AssertLockedOut(duringLockout, expectedTier: 1, expectedSeconds: 900);

        var updated = await db.Users.FindAsync(manager.Id);
        Assert.Equal(1, updated!.LockoutTier);
        Assert.NotNull(updated.LockoutEndUtc);
        Assert.True(updated.IsActive);
        Assert.False(updated.IsDeactivated);
        Assert.NotEmpty(await db.UserSessions.Where(s => s.UserId == manager.Id && s.RevokedAt == null).ToListAsync());
        Assert.Single(emailQueue.Items, i => i.Kind == EmailJobKind.LoginLockoutSecurityAlert);
        dms.Verify(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
        foms.Verify(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
            It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);
    }

    [Fact]
    public async Task Login_LockedManager_CanBeUnlockedByAnotherManager()
    {
        using var db = CreateDbContext();
        var manager = CreateActiveUser("MGR002", "mgr002@stars.test", "ManagerPass123!", "mgr002");
        manager.Role = UserRole.Manager;
        await SeedAsync(db, manager);
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);
        await FailTimesAsync(auth, "MGR002", 5);

        var unlock = await CreateUserService(db, cache).UnlockAsync(manager.Id, Guid.NewGuid());
        Assert.True(unlock.IsSuccess);

        Assert.True((await auth.LoginAsync(new LoginDTO { Identifier = "MGR002", Password = "ManagerPass123!" })).IsSuccess);
    }

    [Fact]
    public async Task Login_ManagerWithLegacyAutoLockout_SelfHealsAndSucceeds()
    {
        using var db = CreateDbContext();
        var manager = CreateActiveUser("MGR001", "mgr001@stars.test", "ManagerPass123!", "mgr001");
        manager.Role = UserRole.Manager;
        manager.IsDeactivated = true;
        manager.IsActive = false;
        manager.FailedLoginAttempts = 3;
        manager.LockedOutAt = DateTime.UtcNow.AddMinutes(-10);
        manager.LockoutReason = "FailedLoginAttempts";
        await SeedAsync(db, manager);

        var res = await CreateAuthService(db, CreateCache()).LoginAsync(new LoginDTO { Identifier = "MGR001", Password = "ManagerPass123!" });
        Assert.True(res.IsSuccess);

        var updated = await db.Users.FindAsync(manager.Id);
        Assert.False(updated!.IsDeactivated);
        Assert.True(updated.IsActive);
        Assert.Equal(0, updated.FailedLoginAttempts);
        Assert.Null(updated.LockedOutAt);
        Assert.Null(updated.LockoutReason);
    }

    [Fact]
    public async Task Login_NonManagerWithLegacyAutoLockout_StillNeedsManagerReactivation()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.IsDeactivated = true;
        user.IsActive = false;
        user.FailedLoginAttempts = 3;
        user.LockedOutAt = DateTime.UtcNow.AddMinutes(-5);
        user.LockoutReason = "FailedLoginAttempts";
        await SeedAsync(db, user);

        var attempt = await CreateAuthService(db, CreateCache()).LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });

        Assert.False(attempt.IsSuccess);
        Assert.Contains("contact your Manager to reactivate", attempt.Message);
        Assert.NotEqual(AuthService.AuthCodeLockedOut, attempt.Code);
        Assert.Equal(3, (await db.Users.FindAsync(user.Id))!.FailedLoginAttempts);
    }

    [Fact]
    public async Task Login_ManuallyDeactivatedAfterTemporaryLockout_GetsDeactivatedMessage()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser();
        user.IsDeactivated = true;
        user.IsActive = false;
        user.LockoutTier = 1;
        user.LockoutReason = "FailedLoginAttempts";
        user.LockoutEndUtc = DateTime.UtcNow.AddMinutes(-1);
        await SeedAsync(db, user);

        var attempt = await CreateAuthService(db, CreateCache()).LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" });

        Assert.False(attempt.IsSuccess);
        Assert.Equal("Account is deactivated. Please contact your administrator.", attempt.Message);
    }

    [Fact]
    public async Task Login_UnknownIdentifier_ReturnsPlainInvalidCredentialsWithNullCode()
    {
        using var db = CreateDbContext();
        var auth = CreateAuthService(db, CreateCache());

        for (var i = 0; i < 6; i++)
        {
            var res = await FailAsync(auth, "UNKNOWN-999");
            Assert.False(res.IsSuccess);
            Assert.Equal("Invalid credentials", res.Message);
            Assert.Null(res.Code);
            Assert.Null(res.RemainingAttempts);
        }
    }

    // ---- No session revocation and no companion sync on a temporary lockout ----

    [Fact]
    public async Task Login_TemporaryLockout_DoesNotSyncCompanionsOrRevokeOtherSessions()
    {
        using var db = CreateDbContext();
        var user = CreateActiveUser("EMP-777", "emp777@stars.test");
        user.AllowedSystems = "STARS,DMS,FOMS";
        user.DmsRole = "Driver";
        user.FomsRole = "Finance Manager";
        await SeedAsync(db, user);

        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        var foms = new Mock<IFomsIntegrationService>();
        foms.SetupGet(f => f.IsConfigured).Returns(true);
        var emailQueue = new CapturingEmailQueue();
        var auth = CreateAuthService(db, CreateCache(), emailQueue, dms: dms.Object, foms: foms.Object);

        var device1 = await auth.LoginAndVerifyAsync(emailQueue, new LoginDTO { Identifier = "EMP-777", Password = "CorrectPass123!" });
        Assert.True(device1.IsSuccess);

        AssertLockedOut(await FailTimesAsync(auth, "EMP-777", 5), expectedTier: 1, expectedSeconds: 900);

        dms.Verify(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
        foms.Verify(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
            It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);

        var session = await db.UserSessions.SingleAsync(s => s.Id == device1.Data!.SessionId);
        Assert.Null(session.RevokedAt);
    }

    [Fact]
    public async Task Login_DmsOnlyManager_GetsTemporaryLockoutWithoutCompanionSync()
    {
        using var db = CreateDbContext();
        var dmsOnlyUser = CreateActiveUser("DMS001", "dms001@stars.test", username: "dms001");
        dmsOnlyUser.Role = UserRole.Manager;
        dmsOnlyUser.AllowedSystems = "DMS";
        dmsOnlyUser.DmsRole = "Admin";
        await SeedAsync(db, dmsOnlyUser);

        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        var auth = CreateAuthService(db, CreateCache(), dms: dms.Object);

        AssertLockedOut(await FailTimesAsync(auth, "DMS001", 5), expectedTier: 1, expectedSeconds: 900);

        var updated = await db.Users.FindAsync(dmsOnlyUser.Id);
        Assert.False(updated!.IsDeactivated);
        Assert.Equal("FailedLoginAttempts", updated.LockoutReason);
        dms.Verify(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
    }

    // ---- EC-15 / EC-16 / EC-17: alert email and activity logging ----

    [Fact]
    public async Task Login_EachTierTrigger_QueuesExactlyOneSecurityAlertEmail()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var emailQueue = new CapturingEmailQueue();
        var auth = CreateAuthService(db, cache, emailQueue);

        await FailTimesAsync(auth, user.EmployeeNumber, 4);
        Assert.Empty(emailQueue.Items);

        await FailAsync(auth, user.EmployeeNumber);
        var alert = Assert.Single(emailQueue.Items);
        Assert.Equal(EmailJobKind.LoginLockoutSecurityAlert, alert.Kind);
        Assert.Equal(user.Email, alert.ToEmail);
        Assert.Equal(5, alert.FailedAttempts);
        Assert.Equal(1, alert.LockoutTier);
        Assert.Equal(15, alert.LockoutDurationMinutes);
        Assert.Equal(Ip, alert.IpAddress);
        Assert.False(string.IsNullOrWhiteSpace(alert.DeviceName));
        Assert.DoesNotContain("WrongPassword1!", alert.TokenOrPassword ?? string.Empty);

        // Retries during the lockout never email (anti mail-bombing)
        for (var i = 0; i < 20; i++)
            await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "CorrectPass123!" }, Ip, ChromeUserAgent);
        Assert.Single(emailQueue.Items);

        await ExpireLockoutAsync(db, cache, user.Id);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);
        Assert.Equal(2, emailQueue.Items.Count);
        Assert.Equal(2, emailQueue.Items[1].LockoutTier);
        Assert.Equal(30, emailQueue.Items[1].LockoutDurationMinutes);
    }

    [Fact]
    public async Task Login_TierTriggerWithoutQueue_SendsAlertThroughEmailService()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var sent = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var emailService = new Mock<IEmailService>();
        emailService
            .Setup(e => e.SendLoginLockoutAlertEmailAsync(
                user.Email, It.IsAny<string>(), 5, 1, 15, It.IsAny<string>(), Ip, It.IsAny<DateTime>()))
            .Returns(Task.CompletedTask)
            .Callback(() => sent.TrySetResult());
        var auth = CreateAuthService(db, CreateCache(), emailService: emailService.Object);

        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        await sent.Task.WaitAsync(TimeSpan.FromSeconds(5));
    }

    [Fact]
    public async Task Login_TierTrigger_StagesAuthnLoginLockAuditEntry()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var audit = new Mock<IAuditLogService>();
        var auth = CreateAuthService(db, CreateCache(), new CapturingEmailQueue(), audit.Object);

        await FailTimesAsync(auth, user.EmployeeNumber, 4);
        audit.Verify(a => a.StageLog(
            It.IsAny<Guid?>(), It.IsAny<AuditActionType>(), It.IsAny<string>(), It.IsAny<Guid?>(), It.IsAny<string?>(),
            It.Is<string>(d => d.Contains("authn_login_lock")), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Never);

        await FailAsync(auth, user.EmployeeNumber);
        audit.Verify(a => a.StageLog(
            user.Id, AuditActionType.BlockedAction, "User", user.Id, Ip,
            It.Is<string>(d => d.Contains("authn_login_lock") && d.Contains("(5/5)") && d.Contains("15 minutes (Tier 1)")
                && d.Contains(Ip) && d.Contains("Security alert email queued") && !d.Contains("WrongPassword1!")),
            "Authentication", null, null), Times.Once);
    }

    [Fact]
    public async Task Login_PersistentRetriesDuringLockout_LogExactlyOnePersistentRetryEntryPerWindow()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateActiveUser());
        var cache = CreateCache();
        var audit = new Mock<IAuditLogService>();
        var auth = CreateAuthService(db, cache, audit: audit.Object);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);

        for (var i = 0; i < 100; i++)
            await FailAsync(auth, user.EmployeeNumber);

        audit.Verify(a => a.LogAsync(
            user.Id, AuditActionType.BlockedAction, "User", user.Id, Ip,
            It.Is<string>(d => d.Contains("authn_login_persistent_retry") && d.Contains("Tier 1")),
            "Authentication", null, null), Times.Once);

        // A new lockout window logs again
        await ExpireLockoutAsync(db, cache, user.Id);
        await FailTimesAsync(auth, user.EmployeeNumber, 5);
        for (var i = 0; i < 3; i++)
            await FailAsync(auth, user.EmployeeNumber);

        audit.Verify(a => a.LogAsync(
            user.Id, AuditActionType.BlockedAction, "User", user.Id, Ip,
            It.Is<string>(d => d.Contains("authn_login_persistent_retry") && d.Contains("Tier 2")),
            "Authentication", null, null), Times.Once);
    }

    // ---- Controllers ----

    [Fact]
    public async Task AuthController_Login_MapsLockedOutToTooManyRequestsWithRetryAfter()
    {
        var locked = ApiResponseDTO<AuthResponseDTO>.Failure("locked", AuthService.AuthCodeLockedOut);
        locked.RetryAfterSeconds = 900;
        locked.LockoutTier = 1;
        locked.LockoutEndUtc = DateTime.UtcNow.AddMinutes(15);
        var invalid = ApiResponseDTO<AuthResponseDTO>.Failure("Invalid credentials. 4 attempt(s) remaining.", AuthService.AuthCodeInvalidCredentials);
        invalid.RemainingAttempts = 4;

        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.Is<LoginDTO>(d => d.Identifier == "locked"), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(locked);
        service.Setup(s => s.LoginAsync(It.Is<LoginDTO>(d => d.Identifier == "wrong"), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(invalid);

        var lockedController = CreateAuthController(service.Object);
        var lockedResult = Assert.IsType<ObjectResult>(await lockedController.Login(new LoginDTO { Identifier = "locked", Password = "x" }));
        Assert.Equal(StatusCodes.Status429TooManyRequests, lockedResult.StatusCode);
        Assert.Equal("900", lockedController.Response.Headers["Retry-After"].ToString());
        Assert.Same(locked, lockedResult.Value);

        var wrongController = CreateAuthController(service.Object);
        var wrongResult = Assert.IsType<OkObjectResult>(await wrongController.Login(new LoginDTO { Identifier = "wrong", Password = "x" }));
        Assert.Same(invalid, wrongResult.Value);
        Assert.False(wrongController.Response.Headers.ContainsKey("Retry-After"));
    }

    [Fact]
    public async Task UserController_Unlock_MapsServiceResults()
    {
        var okId = Guid.NewGuid();
        var missingId = Guid.NewGuid();
        var deactivatedId = Guid.NewGuid();
        var users = new Mock<IUserService>();
        users.Setup(s => s.UnlockAsync(okId, It.IsAny<Guid?>())).ReturnsAsync(ApiResponseDTO<bool>.Success(true, "User account unlocked successfully."));
        users.Setup(s => s.UnlockAsync(missingId, It.IsAny<Guid?>())).ReturnsAsync(ApiResponseDTO<bool>.Failure("User not found"));
        users.Setup(s => s.UnlockAsync(deactivatedId, It.IsAny<Guid?>())).ReturnsAsync(ApiResponseDTO<bool>.Failure("User is deactivated. Activate the account to restore access."));

        var controller = new UserController(users.Object, Mock.Of<IAuthService>())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

        Assert.IsType<OkObjectResult>(await controller.Unlock(okId));
        Assert.IsType<NotFoundObjectResult>(await controller.Unlock(missingId));
        Assert.IsType<BadRequestObjectResult>(await controller.Unlock(deactivatedId));
    }

    private static AuthController CreateAuthController(IAuthService service)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        return new AuthController(service, config)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
    }
}
