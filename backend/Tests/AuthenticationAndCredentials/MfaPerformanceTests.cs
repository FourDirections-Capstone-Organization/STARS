using System.Diagnostics;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 7 performance verification for the Email OTP MFA flow:
/// non-blocking OTP dispatch and cache-first rejection with zero database queries.
/// </summary>
public class MfaPerformanceTests : IDisposable
{
    private const string Password = "Password123!";
    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly CapturingEmailQueue _queue = new();

    public MfaPerformanceTests() => _mfaCache = new MemoryMfaChallengeCache(_memoryCache);

    public void Dispose() => _memoryCache.Dispose();

    private AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(_dbName).Options);

    private AuthService Create(AppDbContext db, IEmailService email) => new(
        db,
        Options.Create(new JwtSettings
        {
            SecretKey = "mfa-performance-tests-secret-key-1234567890",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        }),
        email,
        Mock.Of<IAuditLogService>(),
        NullLogger<AuthService>.Instance,
        sessionStateCache: new MemorySessionStateCache(_memoryCache),
        mfaChallengeCache: _mfaCache,
        emailQueue: _queue,
        mfaSettings: Options.Create(new MfaSettings()));

    private async Task SeedAsync()
    {
        using var db = NewDb();
        var user = new User
        {
            Id = Guid.NewGuid(), EmployeeNumber = "PERF-0001", Email = "perf@speedex.test", Username = "perf",
            FirstName = "Perf", LastName = "User", Role = UserRole.Coordinator, IsActive = true,
            IsEmailVerified = true, IsPasswordChanged = true, HasAcceptedTerms = true, AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, Password);
        db.Users.Add(user);
        await db.SaveChangesAsync();
    }

    [Fact]
    public async Task Login_QueuesNoEmail_AndSendEmailQueuesWithoutCallingSmtpDirectly()
    {
        await SeedAsync();
        var email = new Mock<IEmailService>();
        email.Setup(e => e.SendMfaOtpEmailAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(),
                It.IsAny<int>(), It.IsAny<string>(), It.IsAny<string>()))
            .Returns(async () => { await Task.Delay(3000); });
        using var db = NewDb();
        var auth = Create(db, email.Object);

        var sw = Stopwatch.StartNew();
        var login = await auth.LoginAsync(new LoginDTO { Identifier = "PERF-0001", Password = Password }, "203.0.113.9", "Mozilla/5.0 Chrome/120.0");
        sw.Stop();

        Assert.True(login.Data!.RequiresMfa);
        Assert.False(login.Data.EmailCodeSent);
        Assert.Empty(_queue.Items); // deferred dispatch: 0 emails until the user picks email

        sw.Restart();
        var send = await auth.SendMfaEmailOtpAsync(login.Data.MfaChallengeId!.Value, login.Data.MfaChallengeToken!);
        sw.Stop();

        Assert.True(send.IsSuccess, send.Message);
        Assert.Single(_queue.MfaItems);
        email.Verify(e => e.SendMfaOtpEmailAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(),
            It.IsAny<int>(), It.IsAny<string>(), It.IsAny<string>()), Times.Never);
        // A 3 s SMTP round trip would dominate if send-email waited on it.
        Assert.True(sw.ElapsedMilliseconds < 1500, $"send-email took {sw.ElapsedMilliseconds} ms");
    }

    [Fact]
    public async Task Verify_CacheRejections_UseNoDatabaseAndAreSubMillisecond()
    {
        await SeedAsync();
        Guid id;
        string token;
        string otp;
        using (var db = NewDb())
        {
            var auth0 = Create(db, Mock.Of<IEmailService>());
            var login = await auth0
                .LoginAsync(new LoginDTO { Identifier = "PERF-0001", Password = Password }, "203.0.113.9", "Mozilla/5.0 Chrome/120.0");
            id = login.Data!.MfaChallengeId!.Value;
            token = login.Data.MfaChallengeToken!;
            Assert.True((await auth0.SendMfaEmailOtpAsync(id, token)).IsSuccess);
            otp = _queue.LastOtp;
        }

        // Any query on a disposed context throws, proving the rejection never reaches PostgreSQL.
        var dead = NewDb();
        dead.Dispose();
        var auth = Create(dead, Mock.Of<IEmailService>());

        var cached = _mfaCache.Get(id)!;
        _mfaCache.Set(cached with { ExpiresAt = DateTime.UtcNow.AddSeconds(-1) });
        Assert.Equal(AuthService.MfaCodeExpired, (await auth.VerifyMfaOtpAsync(id, token, otp)).Code);
        Assert.Equal(AuthService.MfaCodeChallengeInvalid, (await auth.VerifyMfaOtpAsync(id, "bad-token", otp)).Code);

        for (var i = 0; i < 50; i++) await auth.VerifyMfaOtpAsync(id, token, otp); // warm-up
        const int runs = 500;
        var samples = new double[runs];
        for (var i = 0; i < runs; i++)
        {
            var t = Stopwatch.GetTimestamp();
            await auth.VerifyMfaOtpAsync(id, token, otp);
            samples[i] = Stopwatch.GetElapsedTime(t).TotalMilliseconds;
        }
        Array.Sort(samples);
        var p50 = samples[runs / 2];
        Assert.True(p50 < 1.0, $"Cache rejection p50 {p50:F4} ms (p95 {samples[(int)(runs * 0.95)]:F4} ms)");
    }

    [Fact]
    public async Task Verify_UndispatchedEmailAndNonEnrolledTotp_AreRejectedFromCacheWithNoDatabase()
    {
        await SeedAsync();
        Guid id;
        string token;
        using (var db = NewDb())
        {
            var login = await Create(db, Mock.Of<IEmailService>())
                .LoginAsync(new LoginDTO { Identifier = "PERF-0001", Password = Password }, "203.0.113.9", "Mozilla/5.0 Chrome/120.0");
            id = login.Data!.MfaChallengeId!.Value;
            token = login.Data.MfaChallengeToken!;
        }

        var dead = NewDb();
        dead.Dispose();
        var auth = Create(dead, Mock.Of<IEmailService>());

        Assert.Equal(AuthService.MfaCodeEmailNotSent, (await auth.VerifyMfaOtpAsync(id, token, "123456", null, MfaMethods.Email)).Code);
        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, (await auth.VerifyMfaOtpAsync(id, token, "123456", null, MfaMethods.Totp)).Code);

        for (var i = 0; i < 50; i++) await auth.VerifyMfaOtpAsync(id, token, "123456", null, MfaMethods.Email);
        const int runs = 500;
        var email = new double[runs];
        var totp = new double[runs];
        for (var i = 0; i < runs; i++)
        {
            var t = Stopwatch.GetTimestamp();
            await auth.VerifyMfaOtpAsync(id, token, "123456", null, MfaMethods.Email);
            email[i] = Stopwatch.GetElapsedTime(t).TotalMilliseconds;
            t = Stopwatch.GetTimestamp();
            await auth.VerifyMfaOtpAsync(id, token, "123456", null, MfaMethods.Totp);
            totp[i] = Stopwatch.GetElapsedTime(t).TotalMilliseconds;
        }
        Array.Sort(email);
        Array.Sort(totp);
        Assert.True(email[runs / 2] < 1.0, $"un-dispatched email rejection p50 {email[runs / 2]:F4} ms");
        Assert.True(totp[runs / 2] < 1.0, $"non-enrolled totp rejection p50 {totp[runs / 2]:F4} ms");
    }

    [Fact]
    public void TotpVerifyAndSecretUnprotect_P50IsUnderHalfAMillisecond()
    {
        var protector = new TotpSecretProtector("mfa-performance-tests-master-key-0123456789abcdef");
        var userId = Guid.NewGuid();
        var payload = protector.Protect(userId, TotpHelper.GenerateSecret());
        var secret = protector.Unprotect(userId, payload);
        var now = DateTime.UtcNow;
        var code = TotpHelper.ComputeTotpCode(secret, TotpHelper.GetTimeStep(now));

        for (var i = 0; i < 100; i++)
            TotpHelper.TryVerifyTotp(protector.Unprotect(userId, payload), code, now, 30, 1, null, out _);

        const int runs = 500;
        var samples = new double[runs];
        for (var i = 0; i < runs; i++)
        {
            var t = Stopwatch.GetTimestamp();
            var s = protector.Unprotect(userId, payload);
            var ok = TotpHelper.TryVerifyTotp(s, code, now, 30, 1, null, out _);
            samples[i] = Stopwatch.GetElapsedTime(t).TotalMilliseconds;
            Assert.True(ok);
        }
        Array.Sort(samples);
        Assert.True(samples[runs / 2] < 0.5, $"TOTP verify + unprotect p50 {samples[runs / 2]:F4} ms (p95 {samples[(int)(runs * 0.95)]:F4} ms)");
    }
}
