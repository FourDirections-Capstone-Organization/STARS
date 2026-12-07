using System.Diagnostics;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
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
using Xunit.Abstractions;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Phase 6 verification for the progressive login lockout: cache-first rejection latency, the lockout
/// trigger not waiting on companion systems, and the edge cases (EC-13 plus a full tier lifecycle).
/// The remaining edge cases are asserted individually in <see cref="AccountLockoutTests"/>.
/// </summary>
public class LockoutPerformanceTests
{
    private const string Ip = "203.0.113.20";
    private const string UserAgent =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    private const string Password = "CorrectPass123!";

    private readonly ITestOutputHelper _output;

    public LockoutPerformanceTests(ITestOutputHelper output) => _output = output;

    private static AppDbContext CreateDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);

    private static MemoryLoginLockoutCache CreateCache() => new(new MemoryCache(new MemoryCacheOptions()));

    private static AuthService CreateAuthService(
        AppDbContext db,
        ILoginLockoutCache? cache,
        IDmsIntegrationService? dms = null,
        IFomsIntegrationService? foms = null,
        LockoutSettings? lockoutSettings = null)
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
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            NullLogger<AuthService>.Instance,
            dmsService: dms,
            fomsService: foms,
            emailQueue: new CapturingEmailQueue(),
            lockoutSettings: lockoutSettings is null ? null : Options.Create(lockoutSettings),
            loginLockoutCache: cache);
    }

    private static User CreateUser(string empNo, string allowedSystems = "STARS")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = empNo,
            Email = $"{empNo.ToLowerInvariant()}@perf.test",
            Username = empNo.ToLowerInvariant(),
            FirstName = "Perf",
            LastName = "Tester",
            ContactNumber = "09171234567",
            IsActive = true,
            IsPasswordChanged = true,
            IsEmailVerified = true,
            HasAcceptedTerms = true,
            AllowedSystems = allowedSystems
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, Password);
        return user;
    }

    private static async Task<User> SeedAsync(AppDbContext db, User user)
    {
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static Task<ApiResponseDTO<AuthResponseDTO>> AttemptAsync(AuthService auth, string identifier, string password) =>
        auth.LoginAsync(new LoginDTO { Identifier = identifier, Password = password }, Ip, UserAgent);

    private static async Task<ApiResponseDTO<AuthResponseDTO>> FailTimesAsync(AuthService auth, string identifier, int times)
    {
        ApiResponseDTO<AuthResponseDTO>? last = null;
        for (var i = 0; i < times; i++)
            last = await AttemptAsync(auth, identifier, "WrongPassword1!");
        return last!;
    }

    private static async Task ExpireLockoutAsync(AppDbContext db, ILoginLockoutCache cache, Guid userId)
    {
        var user = await db.Users.FindAsync(userId);
        user!.LockoutEndUtc = DateTime.UtcNow.AddSeconds(-1);
        await db.SaveChangesAsync();
        cache.Invalidate(userId);
    }

    private static void AssertLocked(ApiResponseDTO<AuthResponseDTO> result, int tier, int seconds)
    {
        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.AuthCodeLockedOut, result.Code);
        Assert.Equal(tier, result.LockoutTier);
        Assert.InRange(result.RetryAfterSeconds!.Value, seconds - 5, seconds);
    }

    // ---- Performance 1: cache-first rejection ----

    [Fact]
    public async Task CacheFirstRejection_ThousandBlockedAttempts_MeanUnderOneMillisecondWithNoDatabaseOrPbkdf2()
    {
        const int attempts = 1000;
        var cache = CreateCache();
        string[] identifiers;
        using (var seedDb = CreateDbContext())
        {
            var user = await SeedAsync(seedDb, CreateUser("EMP-PERF-01"));
            await FailTimesAsync(CreateAuthService(seedDb, cache), user.EmployeeNumber, 5);
            identifiers = new[] { user.EmployeeNumber, user.Email!, user.Username! };
        }

        // The context behind this service is already disposed: any PostgreSQL/EF access during a blocked
        // attempt would throw, so passing proves the cache answered without a database query. A PBKDF2
        // verification costs milliseconds, so a sub-millisecond mean also rules out password hashing.
        var deadDb = CreateDbContext();
        deadDb.Dispose();
        var auth = CreateAuthService(deadDb, cache);

        for (var i = 0; i < 50; i++)
            await AttemptAsync(auth, identifiers[0], Password); // JIT warm-up

        var sw = Stopwatch.StartNew();
        for (var i = 0; i < attempts; i++)
        {
            var result = await AttemptAsync(auth, identifiers[i % identifiers.Length], i % 2 == 0 ? Password : "WrongPassword1!");
            Assert.Equal(AuthService.AuthCodeLockedOut, result.Code);
        }
        sw.Stop();

        var meanMs = sw.Elapsed.TotalMilliseconds / attempts;
        _output.WriteLine($"Cache-first rejection: {attempts} blocked attempts in {sw.Elapsed.TotalMilliseconds:F1} ms, mean {meanMs * 1000:F1} us/call");
        Assert.True(meanMs < 1.0, $"Mean blocked-attempt latency was {meanMs:F4} ms, expected < 1 ms");
    }

    [Fact]
    public async Task CacheFirstRejection_IsFasterThanDatabaseRejectionAndPasswordVerification()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateUser("EMP-PERF-02"));
        var cache = CreateCache();
        await FailTimesAsync(CreateAuthService(db, cache), user.EmployeeNumber, 5);

        var cached = CreateAuthService(db, cache);
        var uncached = CreateAuthService(db, cache: null);

        // Baseline "before": a wrong password on a fresh account costs a database read plus a PBKDF2 verify
        using var freshDb = CreateDbContext();
        var fresh = await SeedAsync(freshDb, CreateUser("EMP-PERF-03"));
        var verifyService = CreateAuthService(freshDb, CreateCache(), lockoutSettings: new LockoutSettings { AttemptsPerTier = 10 });

        const int n = 200;
        await AttemptAsync(cached, user.EmployeeNumber, Password);
        await AttemptAsync(uncached, user.EmployeeNumber, Password);
        await AttemptAsync(verifyService, fresh.EmployeeNumber, "WrongPassword1!");

        var cacheMs = await MeanMsAsync(n, () => AttemptAsync(cached, user.EmployeeNumber, Password));
        var dbMs = await MeanMsAsync(n, () => AttemptAsync(uncached, user.EmployeeNumber, Password));
        var verifyMs = await MeanMsAsync(7, () => AttemptAsync(verifyService, fresh.EmployeeNumber, "WrongPassword1!"));

        _output.WriteLine($"Blocked attempt via cache:            {cacheMs * 1000:F1} us");
        _output.WriteLine($"Blocked attempt via DB (no cache):    {dbMs * 1000:F1} us");
        _output.WriteLine($"Wrong password (DB + PBKDF2 + save):  {verifyMs * 1000:F1} us");

        Assert.True(cacheMs < dbMs, "Cache-first rejection should beat the database lookup");
        Assert.True(cacheMs < verifyMs, "Cache-first rejection should beat a password verification");
    }

    private static async Task<double> MeanMsAsync(int count, Func<Task> action)
    {
        var sw = Stopwatch.StartNew();
        for (var i = 0; i < count; i++)
            await action();
        sw.Stop();
        return sw.Elapsed.TotalMilliseconds / count;
    }

    // ---- Performance 2: the lockout trigger does not wait on DMS / FOMS ----

    [Fact]
    public async Task LockoutTrigger_FifthFailureForMultiSystemUser_DoesNotAwaitCompanionHttpCalls()
    {
        using var db = CreateDbContext();
        var user = CreateUser("EMP-PERF-04", "STARS,DMS,FOMS");
        user.DmsRole = "Driver";
        user.FomsRole = "Finance Manager";
        await SeedAsync(db, user);

        // Each companion call would take 3 s (the old blocking sync timeout) if it were ever made
        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        dms.Setup(d => d.ProvisionEmployeeAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .Returns(async () => { await Task.Delay(3000); return ApiResponseDTO<bool>.Success(true); });
        var foms = new Mock<IFomsIntegrationService>();
        foms.SetupGet(f => f.IsConfigured).Returns(true);
        foms.Setup(f => f.ProvisionUserAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
                It.IsAny<DateTime?>(), It.IsAny<string?>()))
            .Returns(async () => { await Task.Delay(3000); return ApiResponseDTO<bool>.Success(true); });

        var auth = CreateAuthService(db, CreateCache(), dms.Object, foms.Object);
        await FailTimesAsync(auth, user.EmployeeNumber, 4);

        var sw = Stopwatch.StartNew();
        var fifth = await AttemptAsync(auth, user.EmployeeNumber, "WrongPassword1!");
        sw.Stop();

        _output.WriteLine($"5th failure (tier trigger) for STARS,DMS,FOMS user: {sw.Elapsed.TotalMilliseconds:F1} ms (old path: up to 3000 ms)");
        AssertLocked(fifth, tier: 1, seconds: 900);
        Assert.True(sw.ElapsedMilliseconds < 1500, $"Lockout trigger took {sw.ElapsedMilliseconds} ms; it must not wait on DMS/FOMS");

        dms.Verify(d => d.ProvisionEmployeeAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()), Times.Never);
        foms.Verify(f => f.ProvisionUserAsync(
            It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
            It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
            It.IsAny<DateTime?>(), It.IsAny<string?>()), Times.Never);
    }

    // ---- Edge cases ----

    [Fact]
    public async Task EdgeCaseLifecycle_Ec01ToEc08_WalksEveryTierAndRecovers()
    {
        using var db = CreateDbContext();
        var user = await SeedAsync(db, CreateUser("EMP-PERF-05"));
        var cache = CreateCache();
        var auth = CreateAuthService(db, cache);

        // EC-01: attempts 1-4 warn
        for (var remaining = 4; remaining >= 1; remaining--)
        {
            var warn = await AttemptAsync(auth, user.EmployeeNumber, "WrongPassword1!");
            Assert.Equal(AuthService.AuthCodeInvalidCredentials, warn.Code);
            Assert.Equal(remaining, warn.RemainingAttempts);
        }

        // EC-02: 5th failure -> Tier 1 / 900 s
        AssertLocked(await AttemptAsync(auth, user.EmployeeNumber, "WrongPassword1!"), tier: 1, seconds: 900);

        // EC-03: the correct password during the lockout is still rejected and does not escalate
        AssertLocked(await AttemptAsync(auth, user.EmployeeNumber, Password), tier: 1, seconds: 900);
        Assert.Equal(0, (await db.Users.FindAsync(user.Id))!.FailedLoginAttempts);

        // EC-04 / EC-05 / EC-06: 30 min, 60 min, then capped at 60 min
        await ExpireLockoutAsync(db, cache, user.Id);
        AssertLocked(await FailTimesAsync(auth, user.EmployeeNumber, 5), tier: 2, seconds: 1800);
        await ExpireLockoutAsync(db, cache, user.Id);
        AssertLocked(await FailTimesAsync(auth, user.EmployeeNumber, 5), tier: 3, seconds: 3600);
        await ExpireLockoutAsync(db, cache, user.Id);
        AssertLocked(await FailTimesAsync(auth, user.EmployeeNumber, 5), tier: 3, seconds: 3600);

        var locked = await db.Users.FindAsync(user.Id);
        Assert.False(locked!.IsDeactivated);
        Assert.True(locked.IsActive);

        // EC-07: the correct password after expiry succeeds and clears everything
        await ExpireLockoutAsync(db, cache, user.Id);
        Assert.True((await AttemptAsync(auth, user.EmployeeNumber, Password)).IsSuccess);
        var cleared = await db.Users.FindAsync(user.Id);
        Assert.Equal(0, cleared!.LockoutTier);
        Assert.Equal(0, cleared.FailedLoginAttempts);
        Assert.Null(cleared.LockoutEndUtc);
        Assert.False(cache.TryGet(user.EmployeeNumber, out _));

        // EC-08: after a clean 24 h window the tier decays, so the next lockout is Tier 1 again
        await FailTimesAsync(auth, user.EmployeeNumber, 5);
        await ExpireLockoutAsync(db, cache, user.Id);
        var aged = await db.Users.FindAsync(user.Id);
        aged!.LastFailedLoginAt = DateTime.UtcNow.AddHours(-25);
        await db.SaveChangesAsync();
        AssertLocked(await FailTimesAsync(auth, user.EmployeeNumber, 5), tier: 1, seconds: 900);
    }

    [Fact]
    public async Task Ec13_ManualManagerDeactivation_StillDeactivatesSyncsCompanionsAndBlocksLogin()
    {
        using var db = CreateDbContext();
        var user = CreateUser("EMP-PERF-06", "STARS,DMS,FOMS");
        await SeedAsync(db, user);

        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        dms.Setup(d => d.ProvisionEmployeeAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<List<string>?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));
        var foms = new Mock<IFomsIntegrationService>();
        foms.SetupGet(f => f.IsConfigured).Returns(true);
        foms.Setup(f => f.ProvisionUserAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>(),
                It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<decimal?>(),
                It.IsAny<DateTime?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));

        var userService = new UserService(
            db,
            Mock.Of<IEmailService>(),
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            dms.Object,
            foms.Object,
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance,
            loginLockoutCache: CreateCache());

        var result = await userService.DeactivateAsync(user.Id, Guid.NewGuid());

        Assert.True(result.IsSuccess);
        var stored = await db.Users.FindAsync(user.Id);
        Assert.True(stored!.IsDeactivated);
        Assert.False(stored.IsActive);

        dms.Verify(d => d.ProvisionEmployeeAsync(
            user.EmployeeNumber, It.IsAny<string>(), It.IsAny<string?>(), null, null, null, "Deactivated"), Times.Once);
        foms.Verify(f => f.ProvisionUserAsync(
            user.EmployeeNumber, user.EmployeeNumber, It.IsAny<string?>(), user.Email, null,
            It.IsAny<string?>(), It.IsAny<string?>(), null, null, "Inactive"), Times.Once);

        // The login screen still receives the permanent "deactivated" message that routes to /locked-account
        var login = await AttemptAsync(CreateAuthService(db, CreateCache()), user.EmployeeNumber, Password);
        Assert.False(login.IsSuccess);
        Assert.Null(login.Code);
        Assert.Contains("deactivated", login.Message, StringComparison.OrdinalIgnoreCase);
    }
}
