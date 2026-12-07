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
/// Deferred email dispatch and dual-method (authenticator app / email) verification:
/// edge cases EC-1 .. EC-9 and EC-11 from docs/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md.
/// </summary>
public class MfaTotpFlowTests : IDisposable
{
    private const string Password = "Password123!";
    private const string UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";
    private const string JwtSecret = "mfa-totp-flow-tests-jwt-secret-key-1234567890";

    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly MemorySessionStateCache _sessionCache;
    private readonly CapturingEmailQueue _queue = new();
    private readonly TotpSecretProtector _protector = new("mfa-totp-flow-tests-master-key-0123456789abcdef");
    private readonly AppDbContext _db;

    public MfaTotpFlowTests()
    {
        _mfaCache = new MemoryMfaChallengeCache(_memoryCache);
        _sessionCache = new MemorySessionStateCache(_memoryCache);
        _db = NewDb();
    }

    public void Dispose()
    {
        _db.Dispose();
        _memoryCache.Dispose();
    }

    private AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(_dbName).Options);

    private static JwtSettings Jwt() => new()
    {
        SecretKey = JwtSecret,
        Issuer = "STARS",
        Audience = "STARS",
        ExpirationInMinutes = 60,
        RefreshTokenExpirationInDays = 7
    };

    private AuthService CreateAuthService(
        AppDbContext? db = null,
        MfaSettings? settings = null,
        bool withMfaCache = true,
        IAuditLogService? audit = null,
        ITotpSecretProtector? protector = null,
        bool injectProtector = true)
    {
        return new AuthService(
            db ?? _db,
            Options.Create(Jwt()),
            Mock.Of<IEmailService>(),
            audit ?? Mock.Of<IAuditLogService>(),
            NullLogger<AuthService>.Instance,
            sessionStateCache: _sessionCache,
            mfaChallengeCache: withMfaCache ? _mfaCache : null,
            emailQueue: _queue,
            mfaSettings: Options.Create(settings ?? new MfaSettings()),
            totpSecretProtector: injectProtector ? protector ?? _protector : null);
    }

    private async Task<User> SeedUserAsync(string employeeNumber = "TOTP-0001", string email = "kristian.mendoza@speedex.test")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = email,
            Username = employeeNumber.ToLowerInvariant(),
            FirstName = "Kristian",
            LastName = "Mendoza",
            Role = UserRole.Coordinator,
            IsActive = true,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            HasAcceptedTerms = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, Password);
        _db.Users.Add(user);
        await _db.SaveChangesAsync();
        return user;
    }

    /// <summary>Seeds a user already enrolled in the authenticator app and returns its plaintext secret.</summary>
    private async Task<(User User, byte[] Secret)> SeedTotpUserAsync(ITotpSecretProtector? protector = null)
    {
        var user = await SeedUserAsync();
        var secret = MfaTestHelper.EnrollTotp(user, protector ?? _protector);
        await _db.SaveChangesAsync();
        return (user, secret);
    }

    private static LoginDTO Credentials(string employeeNumber = "TOTP-0001") => new() { Identifier = employeeNumber, Password = Password };

    private static async Task<AuthResponseDTO> LoginAsync(AuthService auth, string employeeNumber = "TOTP-0001")
    {
        var login = await auth.LoginAsync(Credentials(employeeNumber), "203.0.113.5", UserAgent);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);
        return login.Data;
    }

    private static Task<ApiResponseDTO<AuthResponseDTO>> VerifyTotpAsync(AuthService auth, AuthResponseDTO data, string code) =>
        auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, code, "203.0.113.5", MfaMethods.Totp);

    private static Task<ApiResponseDTO<AuthResponseDTO>> VerifyEmailAsync(AuthService auth, AuthResponseDTO data, string code) =>
        auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, code, "203.0.113.5", MfaMethods.Email);

    private static Task<ApiResponseDTO<MfaResendResponseDTO>> SendEmailAsync(AuthService auth, AuthResponseDTO data) =>
        auth.SendMfaEmailOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, "203.0.113.5");

    /// <summary>A 6-digit code that matches no step within ±2 of now.</summary>
    private static string WrongTotp(byte[] secret)
    {
        var step = TotpHelper.GetTimeStep(DateTime.UtcNow);
        var valid = Enumerable.Range(-2, 5).Select(o => TotpHelper.ComputeTotpCode(secret, step + o)).ToHashSet();
        return new[] { "000000", "111111", "222222", "333333", "444444", "555555" }.First(c => !valid.Contains(c));
    }

    private static string WrongCode(string correct) => correct == "000000" ? "111111" : "000000";

    /// <summary>Keeps step-offset tests away from a 30-second boundary so "now" cannot roll over mid-test.</summary>
    private static void WaitForFreshTimeStep()
    {
        var secondsIntoStep = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() % 30_000;
        if (secondsIntoStep > 27_000)
            Thread.Sleep((int)(30_000 - secondsIntoStep) + 100);
    }

    private async Task<User> ReloadUserAsync(Guid id)
    {
        using var db = NewDb();
        return await db.Users.AsNoTracking().FirstAsync(u => u.Id == id);
    }

    private async Task<MfaChallenge> ReloadChallengeAsync(Guid id)
    {
        using var db = NewDb();
        return await db.MfaChallenges.AsNoTracking().FirstAsync(c => c.Id == id);
    }

    /// <summary>An AuthService whose DbContext is disposed: any database query throws.</summary>
    private AuthService CreateDeadDbAuthService()
    {
        var dead = NewDb();
        dead.Dispose();
        return CreateAuthService(db: dead);
    }

    // ── EC-1: deferred email dispatch on /login ──────────────────────────────

    [Fact]
    public async Task Login_EnrolledUser_OffersBothMethods_AndSendsNoEmail_EC1()
    {
        await SeedTotpUserAsync();
        var data = await LoginAsync(CreateAuthService());

        Assert.Equal(new[] { MfaMethods.Totp, MfaMethods.Email }, data.AvailableMfaMethods);
        Assert.False(data.EmailCodeSent);
        Assert.Equal("k***a@speedex.test", data.MaskedEmail);
        Assert.Empty(_queue.Items);

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Null(challenge.EmailOtpSentAt);
        Assert.Equal(string.Empty, challenge.OtpCodeHash);
        Assert.Null(challenge.VerifiedMethod);

        var cached = _mfaCache.Get(challenge.Id)!;
        Assert.False(cached.EmailCodeSent);
        Assert.True(cached.TotpEnabled);
    }

    [Fact]
    public async Task Login_NotEnrolledUser_OffersEmailOnly_EC1()
    {
        await SeedUserAsync();
        var data = await LoginAsync(CreateAuthService());

        Assert.Equal(new[] { MfaMethods.Email }, data.AvailableMfaMethods);
        Assert.False(data.EmailCodeSent);
        Assert.Empty(_queue.Items);
        Assert.False(_mfaCache.Get(data.MfaChallengeId!.Value)!.TotpEnabled);
    }

    // ── EC-2: valid TOTP within the ±1 step window ───────────────────────────

    [Fact]
    public async Task Verify_TotpCurrentStep_IssuesSessionWithoutAnyEmail_EC2()
    {
        var (user, secret) = await SeedTotpUserAsync();
        user.MfaConsecutiveFailedAttempts = 2;
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        WaitForFreshTimeStep();
        var expectedStep = TotpHelper.GetTimeStep(DateTime.UtcNow);
        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.True(result.IsSuccess, result.Message);
        Assert.False(string.IsNullOrEmpty(result.Data!.AccessToken));
        Assert.False(string.IsNullOrEmpty(result.Data.RefreshToken));
        Assert.NotNull(result.Data.SessionId);
        Assert.Empty(_queue.Items);

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Equal(MfaChallengeStatus.Verified, challenge.Status);
        Assert.Equal(MfaMethods.Totp, challenge.VerifiedMethod);
        Assert.Equal(result.Data.SessionId, challenge.VerifiedSessionId);

        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(expectedStep, saved.TotpLastUsedTimeStep);
        Assert.Equal(0, saved.MfaConsecutiveFailedAttempts);
        Assert.Single(await _db.UserSessions.Where(s => s.UserId == user.Id && s.RevokedAt == null).ToListAsync());
    }

    [Theory]
    [InlineData(-1)]
    [InlineData(1)]
    public async Task Verify_TotpWithinOneStepOfClockSkew_Succeeds_EC2(int stepOffset)
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        WaitForFreshTimeStep();
        var expectedStep = TotpHelper.GetTimeStep(DateTime.UtcNow) + stepOffset;
        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret, stepOffset));

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal(expectedStep, (await ReloadUserAsync(user.Id)).TotpLastUsedTimeStep);
    }

    [Theory]
    [InlineData(-2)]
    [InlineData(2)]
    public async Task Verify_TotpOutsideSkewWindow_CountsAsFailure(int stepOffset)
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        WaitForFreshTimeStep();
        var code = MfaTestHelper.CurrentTotp(secret, stepOffset);
        // Rare collision with an in-window code would make the case meaningless
        var step = TotpHelper.GetTimeStep(DateTime.UtcNow);
        if (Enumerable.Range(-1, 3).Any(o => TotpHelper.ComputeTotpCode(secret, step + o) == code))
            return;

        var result = await VerifyTotpAsync(auth, data, code);

        Assert.Equal(AuthService.MfaCodeInvalidCode, result.Code);
        Assert.Equal(4, result.RemainingAttempts);
        Assert.Equal(1, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    [Fact]
    public async Task Verify_TotpWithoutInjectedProtector_UsesKeyDerivedFromJwtSecret()
    {
        // Mirrors the DI fallback: MfaSettings:TotpEncryptionKey empty → JwtSettings:SecretKey through HKDF
        var fallback = new TotpSecretProtector(Options.Create(new MfaSettings()), Options.Create(Jwt()));
        var (_, secret) = await SeedTotpUserAsync(fallback);
        var auth = CreateAuthService(injectProtector: false);
        var data = await LoginAsync(auth);

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.True(result.IsSuccess, result.Message);
    }

    [Theory]
    [InlineData("TOTP")]
    [InlineData(" Totp ")]
    public async Task Verify_MethodIsCaseInsensitive(string method)
    {
        var (_, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, MfaTestHelper.CurrentTotp(secret), null, method);

        Assert.True(result.IsSuccess, result.Message);
    }

    [Theory]
    [InlineData("sms")]
    [InlineData("push")]
    public async Task Verify_UnknownMethod_IsRejectedWithoutCountingFailure(string method)
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, MfaTestHelper.CurrentTotp(secret), null, method);

        Assert.Equal(AuthService.MfaCodeInvalidRequest, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
        Assert.Equal(MfaChallengeStatus.Pending, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
    }

    // ── EC-3: replay within the same 30-second step (RFC 6238 §5.2) ──────────

    [Fact]
    public async Task Verify_TotpReplayOnNewChallenge_IsRejected_EC3()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();

        WaitForFreshTimeStep();
        var code = MfaTestHelper.CurrentTotp(secret);
        var first = await LoginAsync(auth);
        Assert.True((await VerifyTotpAsync(auth, first, code)).IsSuccess);

        // A second sign-in reusing the very same code (e.g. an observed or intercepted one)
        var second = await LoginAsync(auth);
        var replay = await VerifyTotpAsync(auth, second, code);

        Assert.False(replay.IsSuccess);
        Assert.Equal(AuthService.MfaCodeTotpAlreadyUsed, replay.Code);
        Assert.Equal(4, replay.RemainingAttempts);
        Assert.Equal(1, await _db.UserSessions.CountAsync(s => s.UserId == user.Id));
        Assert.Equal(MfaChallengeStatus.Pending, (await ReloadChallengeAsync(second.MfaChallengeId!.Value)).Status);

        // The next step's code is newer than the last accepted step, so it still works
        var next = await VerifyTotpAsync(auth, second, MfaTestHelper.CurrentTotp(secret, 1));
        Assert.True(next.IsSuccess, next.Message);
    }

    [Fact]
    public async Task Verify_TotpOlderThanLastUsedStep_IsRejectedAsReplay_EC3()
    {
        var (user, secret) = await SeedTotpUserAsync();
        WaitForFreshTimeStep();
        user.TotpLastUsedTimeStep = TotpHelper.GetTimeStep(DateTime.UtcNow) + 1; // a future step was already accepted
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.Equal(AuthService.MfaCodeTotpAlreadyUsed, result.Code);
    }

    // ── EC-4: email verify before "Send code to email" ───────────────────────

    [Fact]
    public async Task Verify_EmailBeforeSend_IsRejectedFromCacheWithZeroDbQueries_EC4()
    {
        var user = await SeedUserAsync();
        var data = await LoginAsync(CreateAuthService());

        var result = await VerifyEmailAsync(CreateDeadDbAuthService(), data, "123456");

        Assert.Equal(AuthService.MfaCodeEmailNotSent, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    [Fact]
    public async Task Verify_EmailBeforeSend_IsRejectedOnCacheMissToo_EC4()
    {
        var user = await SeedUserAsync();
        var data = await LoginAsync(CreateAuthService());

        var result = await VerifyEmailAsync(CreateAuthService(db: NewDb(), withMfaCache: false), data, "123456");

        Assert.Equal(AuthService.MfaCodeEmailNotSent, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
        Assert.Equal(MfaChallengeStatus.Pending, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
    }

    // ── EC-5: TOTP verify for a user without an authenticator app ────────────

    [Fact]
    public async Task Verify_TotpNotEnrolled_IsRejectedFromCacheWithZeroDbQueries_EC5()
    {
        var user = await SeedUserAsync();
        var data = await LoginAsync(CreateAuthService());

        var result = await VerifyTotpAsync(CreateDeadDbAuthService(), data, "123456");

        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    [Fact]
    public async Task Verify_TotpNotEnrolled_IsRejectedOnCacheMissToo_EC5()
    {
        var user = await SeedUserAsync();
        var data = await LoginAsync(CreateAuthService());

        var result = await VerifyTotpAsync(CreateAuthService(db: NewDb(), withMfaCache: false), data, "123456");

        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    [Fact]
    public async Task Verify_TotpDisabledMidChallenge_IsRejectedByDatabaseCheck()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        // Cache still says enrolled; the database is the source of truth
        user.IsTotpEnabled = false;
        user.TotpSecretEncrypted = null;
        await _db.SaveChangesAsync();

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
        Assert.False(_mfaCache.Get(data.MfaChallengeId!.Value)!.TotpEnabled);
    }

    [Fact]
    public async Task CacheRejections_ForEveryMethod_UseNoDatabase()
    {
        await SeedTotpUserAsync();
        var data = await LoginAsync(CreateAuthService());
        var dead = CreateDeadDbAuthService();

        Assert.Equal(AuthService.MfaCodeChallengeInvalid,
            (await dead.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, "bad-token", "123456", null, MfaMethods.Totp)).Code);
        Assert.Equal(AuthService.MfaCodeEmailNotSent, (await VerifyEmailAsync(dead, data, "123456")).Code);

        var cached = _mfaCache.Get(data.MfaChallengeId!.Value)!;
        _mfaCache.Set(cached with { ExpiresAt = DateTime.UtcNow.AddSeconds(-1) });
        Assert.Equal(AuthService.MfaCodeExpired, (await VerifyTotpAsync(dead, data, "123456")).Code);
        Assert.Equal(AuthService.MfaCodeExpired, (await SendEmailAsync(dead, data)).Code);
    }

    // ── EC-6: one failure counter across both methods ────────────────────────

    [Fact]
    public async Task Lockout_SharedAcrossTotpAndEmail_EC6()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        for (var i = 0; i < 3; i++)
            Assert.Equal(AuthService.MfaCodeInvalidCode, (await VerifyTotpAsync(auth, data, WrongTotp(secret))).Code);

        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);
        Assert.Equal(3, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts); // sending never resets it

        var fourth = await VerifyEmailAsync(auth, data, WrongCode(_queue.LastOtp));
        Assert.Equal(AuthService.MfaCodeInvalidCode, fourth.Code);
        Assert.Equal(1, fourth.RemainingAttempts);

        var fifth = await VerifyEmailAsync(auth, data, WrongCode(_queue.LastOtp));
        Assert.Equal(AuthService.MfaCodeLocked, fifth.Code);

        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(5, saved.MfaConsecutiveFailedAttempts);
        Assert.NotNull(saved.MfaLockedUntil);
        Assert.Equal(MfaChallengeStatus.LockedOut, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);

        // Both factors are blocked, even with correct codes
        Assert.Equal(AuthService.MfaCodeLocked, (await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret))).Code);
        Assert.Equal(AuthService.MfaCodeLocked, (await VerifyEmailAsync(auth, data, _queue.LastOtp)).Code);
        Assert.Equal(AuthService.MfaCodeLocked, (await SendEmailAsync(auth, data)).Code);
        Assert.Equal(AuthService.MfaCodeLocked, (await auth.LoginAsync(Credentials())).Code);
        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == user.Id).ToListAsync());
    }

    // ── EC-7: switching methods within one challenge ─────────────────────────

    [Fact]
    public async Task Switch_FromTotpToEmail_VerifiesWithEmail_EC7()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        Assert.Equal(AuthService.MfaCodeInvalidCode, (await VerifyTotpAsync(auth, data, WrongTotp(secret))).Code);
        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);

        var result = await VerifyEmailAsync(auth, data, _queue.LastOtp);

        Assert.True(result.IsSuccess, result.Message);
        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Equal(MfaMethods.Email, challenge.VerifiedMethod);
        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(0, saved.MfaConsecutiveFailedAttempts);
        Assert.Null(saved.TotpLastUsedTimeStep); // email sign-in never touches the TOTP replay marker
    }

    [Fact]
    public async Task Switch_AfterEmailSent_BackToTotp_Verifies_EC7()
    {
        var (_, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);
        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);
        var emailedCode = _queue.LastOtp;

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal(MfaMethods.Totp, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).VerifiedMethod);

        // The challenge is consumed: the emailed code cannot open a second session
        Assert.Equal(AuthService.MfaCodeAlreadyUsed, (await VerifyEmailAsync(auth, data, emailedCode)).Code);
    }

    // ── POST /mfa/send-email semantics ───────────────────────────────────────

    [Fact]
    public async Task SendEmail_FirstCall_DispatchesCodeAndOpensWindow()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);
        var before = DateTime.UtcNow;

        var send = await SendEmailAsync(auth, data);

        Assert.True(send.IsSuccess, send.Message);
        Assert.Equal(300, send.Data!.RemainingSeconds);
        Assert.Equal(60, send.Data.ResendCooldownSeconds);
        Assert.Equal(3, send.Data.ResendsRemaining);
        Assert.True(send.Data.ExpiresAt >= before.AddSeconds(299));

        var mail = Assert.Single(_queue.MfaItems);
        Assert.Equal("kristian.mendoza@speedex.test", mail.ToEmail);

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.NotNull(challenge.EmailOtpSentAt);
        Assert.Equal(0, challenge.ResendCount);
        Assert.Equal(64, challenge.OtpCodeHash.Length);
        Assert.DoesNotContain(_queue.LastOtp, challenge.OtpCodeHash);
        Assert.True(_mfaCache.Get(challenge.Id)!.EmailCodeSent);
    }

    [Fact]
    public async Task SendEmail_SecondCall_IsAResendUnderCooldownAndCap()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);
        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);

        var early = await SendEmailAsync(auth, data);
        Assert.Equal(AuthService.MfaCodeResendCooldown, early.Code);
        Assert.InRange(early.RetryAfterSeconds!.Value, 1, 60);
        Assert.Single(_queue.MfaItems);

        var noCooldown = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        _mfaCache.Invalidate(data.MfaChallengeId!.Value);
        var challenge = await _db.MfaChallenges.FirstAsync(c => c.Id == data.MfaChallengeId);
        challenge.ResendAvailableAt = DateTime.UtcNow.AddSeconds(-1);
        await _db.SaveChangesAsync();

        var resend = await SendEmailAsync(noCooldown, data);
        Assert.True(resend.IsSuccess, resend.Message);
        Assert.Equal(2, resend.Data!.ResendsRemaining);
        Assert.Equal(1, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).ResendCount);
        Assert.Equal(2, _queue.MfaItems.Count());
    }

    [Fact]
    public async Task Resend_BeforeAnySend_ActsAsFirstSend()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var resend = await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);

        Assert.True(resend.IsSuccess, resend.Message);
        Assert.Equal(3, resend.Data!.ResendsRemaining);
        Assert.Single(_queue.MfaItems);
        Assert.True((await VerifyEmailAsync(auth, data, _queue.LastOtp)).IsSuccess);
    }

    [Fact]
    public async Task SendEmail_FirstSendWorksEvenWhenResendsAreDisabled()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { MaxResendsPerChallenge = 0 });
        var data = await LoginAsync(auth);

        var send = await SendEmailAsync(auth, data);

        Assert.True(send.IsSuccess, send.Message);
        Assert.Equal(0, send.Data!.ResendsRemaining);
    }

    [Fact]
    public async Task SendEmail_AfterChallengeWindowExpired_IsRejectedWithoutEmail()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var challenge = await _db.MfaChallenges.FirstAsync(c => c.Id == data.MfaChallengeId);
        challenge.ExpiresAt = DateTime.UtcNow.AddSeconds(-1);
        await _db.SaveChangesAsync();
        _mfaCache.Invalidate(challenge.Id);

        var send = await SendEmailAsync(auth, data);

        Assert.Equal(AuthService.MfaCodeExpired, send.Code);
        Assert.Empty(_queue.Items);
    }

    [Fact]
    public async Task SendEmail_WrongToken_OrConsumedChallenge_IsRejected()
    {
        var (_, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        Assert.Equal(AuthService.MfaCodeChallengeInvalid,
            (await auth.SendMfaEmailOtpAsync(data.MfaChallengeId!.Value, "wrong-token")).Code);
        Assert.Equal(AuthService.MfaCodeChallengeInvalid,
            (await auth.SendMfaEmailOtpAsync(Guid.Empty, data.MfaChallengeToken!)).Code);

        Assert.True((await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret))).IsSuccess);
        Assert.Equal(AuthService.MfaCodeAlreadyUsed, (await SendEmailAsync(auth, data)).Code);
        Assert.Empty(_queue.Items);
    }

    // ── EC-8: abandoned enrollment ───────────────────────────────────────────

    [Fact]
    public async Task AbandonedEnrollment_DoesNotEnableTotp_AndEmailStillWorks_EC8()
    {
        var user = await SeedUserAsync();
        var pendingSecret = TotpHelper.GenerateSecret();
        user.TotpPendingSecretEncrypted = _protector.Protect(user.Id, pendingSecret);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();

        var data = await LoginAsync(auth);
        Assert.Equal(new[] { MfaMethods.Email }, data.AvailableMfaMethods);

        // A code from the unconfirmed secret is not accepted
        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, (await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(pendingSecret))).Code);

        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);
        Assert.True((await VerifyEmailAsync(auth, data, _queue.LastOtp)).IsSuccess);
    }

    // ── EC-9: tampered or copied ciphertext ──────────────────────────────────

    [Fact]
    public async Task TamperedSecret_FailsClosedWithoutCountingFailure_AndEmailStillWorks_EC9()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var payload = Convert.FromBase64String(user.TotpSecretEncrypted![TotpSecretProtector.PayloadPrefix.Length..]);
        payload[^1] ^= 0x01;
        user.TotpSecretEncrypted = TotpSecretProtector.PayloadPrefix + Convert.ToBase64String(payload);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret));

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
        Assert.DoesNotContain(user.TotpSecretEncrypted, result.Message);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);

        Assert.True((await SendEmailAsync(auth, data)).IsSuccess);
        Assert.True((await VerifyEmailAsync(auth, data, _queue.LastOtp)).IsSuccess);
    }

    [Fact]
    public async Task SecretCopiedFromAnotherUser_NeverDecrypts_EC9()
    {
        var (victim, victimSecret) = await SeedTotpUserAsync();
        var attacker = await SeedUserAsync("TOTP-0002", "attacker@speedex.test");
        attacker.IsTotpEnabled = true;
        attacker.TotpSecretEncrypted = victim.TotpSecretEncrypted; // row-level copy
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth, "TOTP-0002");

        var result = await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(victimSecret));

        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == attacker.Id).ToListAsync());
    }

    // ── EC-11: password change / deactivation while setup or challenge pending ─

    [Fact]
    public async Task PasswordChange_CancelsChallenge_AndClearsPendingEnrollment_EC11()
    {
        var (user, secret) = await SeedTotpUserAsync();
        user.TotpPendingSecretEncrypted = _protector.Protect(user.Id, TotpHelper.GenerateSecret());
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var change = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = Password,
            NewPassword = "N3w-Secure#Pass-4567!",
            ConfirmPassword = "N3w-Secure#Pass-4567!"
        });
        Assert.True(change.IsSuccess, change.Message);

        var saved = await ReloadUserAsync(user.Id);
        Assert.Null(saved.TotpPendingSecretEncrypted);
        Assert.True(saved.IsTotpEnabled); // a confirmed enrollment survives a password change
        Assert.Equal(MfaChallengeStatus.Cancelled, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
        Assert.Null(_mfaCache.Get(data.MfaChallengeId!.Value));

        Assert.Equal(AuthService.MfaCodeChallengeCancelled, (await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret))).Code);
    }

    [Fact]
    public async Task Deactivation_CancelsChallenge_AndClearsPendingEnrollment_EC11()
    {
        var (user, secret) = await SeedTotpUserAsync();
        user.TotpPendingSecretEncrypted = _protector.Protect(user.Id, TotpHelper.GenerateSecret());
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var data = await LoginAsync(auth);

        var userService = new UserService(
            _db,
            Mock.Of<IEmailService>(),
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<IDmsIntegrationService>(),
            Mock.Of<IFomsIntegrationService>(),
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance,
            mfaChallengeCache: _mfaCache);
        Assert.True((await userService.DeactivateAsync(user.Id, Guid.NewGuid())).IsSuccess);

        Assert.Null((await ReloadUserAsync(user.Id)).TotpPendingSecretEncrypted);
        Assert.False((await VerifyTotpAsync(auth, data, MfaTestHelper.CurrentTotp(secret))).IsSuccess);
        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == user.Id && s.RevokedAt == null).ToListAsync());
    }

    // ── EC-13: helpers keep existing multi-session behavior ──────────────────

    [Fact]
    public async Task TotpAndEmailSignIns_OnTwoDevices_KeepBothSessions()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var auth = CreateAuthService();

        var viaApp = await auth.LoginAndVerifyTotpAsync(secret, Credentials(), "203.0.113.5", UserAgent);
        var viaEmail = await auth.LoginSendEmailAndVerifyAsync(_queue, Credentials(), "198.51.100.7",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");

        Assert.True(viaApp.IsSuccess, viaApp.Message);
        Assert.True(viaEmail.IsSuccess, viaEmail.Message);
        Assert.NotEqual(viaApp.Data!.SessionId, viaEmail.Data!.SessionId);
        Assert.Equal(2, await _db.UserSessions.CountAsync(s => s.UserId == user.Id && s.RevokedAt == null));
    }

    // ── Audit trail (SEC-18) ─────────────────────────────────────────────────

    [Fact]
    public async Task TotpFlow_WritesAuditEntries_WithoutCodesOrSecrets_Sec18()
    {
        var (user, secret) = await SeedTotpUserAsync();
        var audit = new AuditLogService(_db, NullLogger<AuditLogService>.Instance);
        var auth = CreateAuthService(audit: audit);
        var data = await LoginAsync(auth);
        var wrong = WrongTotp(secret);
        var code = MfaTestHelper.CurrentTotp(secret);

        await VerifyTotpAsync(auth, data, wrong);
        Assert.True((await VerifyTotpAsync(auth, data, code)).IsSuccess);

        var logs = await _db.AuditLogs.Where(a => a.UserId == user.Id).ToListAsync();
        Assert.Contains(logs, l => l.Description.Contains("sign-in verification required"));
        Assert.Contains(logs, l => l.Description.Contains("Invalid sign-in verification code"));
        Assert.Contains(logs, l => l.ActionType == AuditActionType.Login && l.Description.Contains("authenticator app code confirmed"));

        var base32 = TotpHelper.ToBase32(secret);
        Assert.DoesNotContain(logs, l =>
            l.Description.Contains(code) || l.Description.Contains(wrong) ||
            l.Description.Contains(base32) || (l.NewValue ?? "").Contains(base32) ||
            l.Description.Contains(user.TotpSecretEncrypted!));
    }

    // ── Controller ───────────────────────────────────────────────────────────

    private static AuthController CreateController(IAuthService service)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        return new AuthController(service, config)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };
    }

    [Fact]
    public async Task Controller_SendEmail_MapsStatusCodes_AndVerifyForwardsMethod()
    {
        var service = new Mock<IAuthService>();
        var cooldown = ApiResponseDTO<MfaResendResponseDTO>.Failure("wait", AuthService.MfaCodeResendCooldown);
        cooldown.RetryAfterSeconds = 37;
        service.Setup(s => s.SendMfaEmailOtpAsync(It.IsAny<Guid>(), "cooldown", It.IsAny<string?>())).ReturnsAsync(cooldown);
        service.Setup(s => s.SendMfaEmailOtpAsync(It.IsAny<Guid>(), "ok", It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<MfaResendResponseDTO>.Success(new MfaResendResponseDTO()));
        service.Setup(s => s.SendMfaEmailOtpAsync(It.IsAny<Guid>(), "bad", It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<MfaResendResponseDTO>.Failure("bad", AuthService.MfaCodeChallengeInvalid));
        var locked = ApiResponseDTO<MfaResendResponseDTO>.Failure("locked", AuthService.MfaCodeLocked);
        locked.RetryAfterSeconds = 600;
        service.Setup(s => s.SendMfaEmailOtpAsync(It.IsAny<Guid>(), "locked", It.IsAny<string?>())).ReturnsAsync(locked);
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), MfaMethods.Totp, It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO()));
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), MfaMethods.Email, It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Failure("not sent", AuthService.MfaCodeEmailNotSent));

        var cooldownController = CreateController(service.Object);
        var cooldownResult = Assert.IsType<ObjectResult>(await cooldownController.SendMfaEmail(new MfaSendEmailRequestDTO { ChallengeToken = "cooldown" }));
        Assert.Equal(StatusCodes.Status429TooManyRequests, cooldownResult.StatusCode);
        Assert.Equal("37", cooldownController.Response.Headers["Retry-After"].ToString());

        var lockedController = CreateController(service.Object);
        var lockedResult = Assert.IsType<ObjectResult>(await lockedController.SendMfaEmail(new MfaSendEmailRequestDTO { ChallengeToken = "locked" }));
        Assert.Equal(StatusCodes.Status429TooManyRequests, lockedResult.StatusCode);
        Assert.Equal("600", lockedController.Response.Headers["Retry-After"].ToString());

        Assert.IsType<OkObjectResult>(await CreateController(service.Object).SendMfaEmail(new MfaSendEmailRequestDTO { ChallengeToken = "ok" }));
        Assert.IsType<BadRequestObjectResult>(await CreateController(service.Object).SendMfaEmail(new MfaSendEmailRequestDTO { ChallengeToken = "bad" }));

        Assert.IsType<OkObjectResult>(await CreateController(service.Object).VerifyMfa(new MfaVerifyRequestDTO { Method = MfaMethods.Totp }));
        // Older clients omit "method": the DTO default is "email"
        Assert.IsType<BadRequestObjectResult>(await CreateController(service.Object).VerifyMfa(new MfaVerifyRequestDTO()));
    }
}
