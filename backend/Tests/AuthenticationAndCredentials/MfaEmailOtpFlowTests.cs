using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Backend.Middleware;
using Microsoft.Extensions.DependencyInjection;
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
/// Email OTP MFA flow (NIST SP 800-63B-4 §3.1.3.2): edge cases EC-1 .. EC-9 and EC-11
/// from docs/MFA_EMAIL_OTP_REFACTORING_PLAN.md, with the email sent on POST /mfa/send-email
/// (deferred dispatch, docs/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md EC-1).
/// </summary>
public class MfaEmailOtpFlowTests : IDisposable
{
    private const string Password = "Password123!";
    private const string UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";

    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly MemorySessionStateCache _sessionCache;
    private readonly CapturingEmailQueue _queue = new();
    private readonly AppDbContext _db;

    public MfaEmailOtpFlowTests()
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

    private AuthService CreateAuthService(
        AppDbContext? db = null,
        MfaSettings? settings = null,
        bool withMfaCache = true,
        IAuditLogService? audit = null,
        IEmailService? emailService = null,
        bool withQueue = true)
    {
        return new AuthService(
            db ?? _db,
            Options.Create(new JwtSettings
            {
                SecretKey = "mfa-email-otp-flow-tests-secret-key-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            emailService ?? Mock.Of<IEmailService>(),
            audit ?? Mock.Of<IAuditLogService>(),
            NullLogger<AuthService>.Instance,
            sessionStateCache: _sessionCache,
            mfaChallengeCache: withMfaCache ? _mfaCache : null,
            emailQueue: withQueue ? _queue : null,
            mfaSettings: Options.Create(settings ?? new MfaSettings()));
    }

    private async Task<User> SeedUserAsync(string allowedSystems = "STARS", UserRole role = UserRole.Coordinator)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "MFA-0001",
            Email = "kristian.mendoza@speedex.test",
            Username = "kmendoza",
            FirstName = "Kristian",
            LastName = "Mendoza",
            Role = role,
            IsActive = true,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            HasAcceptedTerms = true,
            AllowedSystems = allowedSystems
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, Password);
        _db.Users.Add(user);
        await _db.SaveChangesAsync();
        return user;
    }

    private static LoginDTO Credentials(string password = Password) => new() { Identifier = "MFA-0001", Password = password };

    /// <summary>Password step followed by the user choosing "Send code to email" (login itself sends nothing).</summary>
    private static async Task<AuthResponseDTO> StartChallengeAsync(AuthService auth, bool sendEmail = true)
    {
        var login = await auth.LoginAsync(Credentials(), "203.0.113.5", UserAgent);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);
        if (sendEmail)
        {
            var send = await auth.SendMfaEmailOtpAsync(login.Data.MfaChallengeId!.Value, login.Data.MfaChallengeToken!, "203.0.113.5");
            Assert.True(send.IsSuccess, send.Message);
        }
        return login.Data;
    }

    private static string WrongCode(string correct) => correct == "000000" ? "111111" : "000000";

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

    // ── Password step ────────────────────────────────────────────────────────

    [Fact]
    public async Task Login_StarsUser_ReturnsChallengeWithoutIssuingSession()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var data = await StartChallengeAsync(auth, sendEmail: false);

        Assert.True(string.IsNullOrEmpty(data.AccessToken));
        Assert.True(string.IsNullOrEmpty(data.RefreshToken));
        Assert.Null(data.SessionId);
        Assert.NotNull(data.MfaChallengeId);
        Assert.False(string.IsNullOrWhiteSpace(data.MfaChallengeToken));
        Assert.Equal("k***a@speedex.test", data.MaskedEmail);
        Assert.Equal(300, data.RemainingSeconds);
        Assert.Equal(60, data.ResendCooldownSeconds);
        Assert.NotNull(data.MfaExpiresAt);
        Assert.False(data.EmailCodeSent);
        Assert.Equal(new[] { MfaMethods.Email }, data.AvailableMfaMethods);

        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == user.Id).ToListAsync());

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Equal(MfaChallengeStatus.Pending, challenge.Status);
        Assert.Equal(user.Id, challenge.UserId);

        // Deferred dispatch: nothing is emailed until the user picks email
        Assert.Empty(_queue.Items);
        Assert.True((await auth.SendMfaEmailOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!)).IsSuccess);

        var email = Assert.Single(_queue.MfaItems);
        Assert.Equal(user.Email, email.ToEmail);
        Assert.Matches("^[0-9]{6}$", email.TokenOrPassword!);
        Assert.Equal(5, email.ExpiresInMinutes);
    }

    [Fact]
    public async Task Login_StoresOnlyHashesOfTokenAndOtp_Sec06()
    {
        await SeedUserAsync();
        var data = await StartChallengeAsync(CreateAuthService());
        var otp = _queue.LastOtp;

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.NotEqual(data.MfaChallengeToken, challenge.ChallengeTokenHash);
        Assert.Equal(TokenHasher.HashToken(data.MfaChallengeToken!), challenge.ChallengeTokenHash);
        Assert.DoesNotContain(otp, challenge.OtpCodeHash);
        Assert.Equal(64, challenge.OtpCodeHash.Length);

        // SEC-18: a logged queue item never prints the code
        Assert.DoesNotContain(otp, _queue.MfaItems.Last().ToString());
    }

    [Fact]
    public async Task Login_SupersedesEarlierPendingChallenge()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();

        var first = await StartChallengeAsync(auth);
        var firstOtp = _queue.LastOtp;
        var second = await StartChallengeAsync(auth);

        Assert.Equal(MfaChallengeStatus.Expired, (await ReloadChallengeAsync(first.MfaChallengeId!.Value)).Status);

        var stale = await auth.VerifyMfaOtpAsync(first.MfaChallengeId!.Value, first.MfaChallengeToken!, firstOtp);
        Assert.False(stale.IsSuccess);
        Assert.Equal(AuthService.MfaCodeExpired, stale.Code);

        var ok = await auth.VerifyMfaOtpAsync(second.MfaChallengeId!.Value, second.MfaChallengeToken!, _queue.LastOtp);
        Assert.True(ok.IsSuccess, ok.Message);
    }

    [Fact]
    public async Task Login_WithoutQueue_FallsBackToDirectEmailSend()
    {
        await SeedUserAsync();
        var email = new Mock<IEmailService>();
        var auth = CreateAuthService(emailService: email.Object, withQueue: false);

        await StartChallengeAsync(auth);

        email.Verify(e => e.SendMfaOtpEmailAsync(
            "kristian.mendoza@speedex.test", It.IsAny<string>(), It.IsRegex("^[0-9]{6}$"), 5,
            It.IsAny<string>(), It.IsAny<string>()), Times.Once);
    }

    [Fact]
    public async Task Login_WrongPassword_NeverIssuesChallenge_Sec09()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();

        var result = await auth.LoginAsync(Credentials("WrongPassword1!"));

        Assert.False(result.IsSuccess);
        Assert.Equal("STARS_INVALID_CREDENTIALS", result.Code);
        Assert.Empty(_queue.Items);
        Assert.Empty(await _db.MfaChallenges.ToListAsync());
    }

    [Fact]
    public async Task Login_MfaDisabled_IssuesSessionDirectly()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { Enabled = false });

        var result = await auth.LoginAsync(Credentials());

        Assert.True(result.IsSuccess);
        Assert.False(result.Data!.RequiresMfa);
        Assert.False(string.IsNullOrEmpty(result.Data.AccessToken));
        Assert.Empty(_queue.Items);
    }

    [Theory] // EC-11
    [InlineData("DMS")]
    [InlineData("FOMS")]
    public async Task Login_NonStarsLegacyAccount_BypassesStarsMfa(string allowedSystems)
    {
        await SeedUserAsync(allowedSystems);
        var auth = CreateAuthService();

        var result = await auth.LoginAsync(Credentials());

        Assert.True(result.IsSuccess);
        Assert.False(result.Data!.RequiresMfa);
        Assert.False(string.IsNullOrEmpty(result.Data.AccessToken));
        Assert.Empty(_queue.Items);
    }

    // ── EC-1 / EC-2: verification and single use ─────────────────────────────

    [Fact]
    public async Task Verify_ValidCode_IssuesSessionAndConsumesChallenge_EC1()
    {
        var user = await SeedUserAsync();
        user.MfaConsecutiveFailedAttempts = 2;
        await _db.SaveChangesAsync();

        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp, "203.0.113.5");

        Assert.True(result.IsSuccess, result.Message);
        var auth1 = result.Data!;
        Assert.False(auth1.RequiresMfa);
        Assert.False(string.IsNullOrEmpty(auth1.AccessToken));
        Assert.False(string.IsNullOrEmpty(auth1.RefreshToken));
        Assert.NotNull(auth1.SessionId);

        var sid = new JwtSecurityTokenHandler().ReadJwtToken(auth1.AccessToken)
            .Claims.First(c => c.Type == JwtRegisteredClaimNames.Sid).Value;
        Assert.Equal(auth1.SessionId!.Value.ToString(), sid);

        var session = await _db.UserSessions.SingleAsync(s => s.UserId == user.Id);
        Assert.Equal(auth1.SessionId, session.Id);
        Assert.Contains("Chrome", session.Browser);

        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Equal(MfaChallengeStatus.Verified, challenge.Status);
        Assert.NotNull(challenge.ConsumedAt);
        Assert.Equal(session.Id, challenge.VerifiedSessionId);

        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(0, saved.MfaConsecutiveFailedAttempts);
        Assert.Null(saved.MfaLockedUntil);
        Assert.Equal(session.Id, saved.ActiveSessionId);
        Assert.NotNull(saved.LastActivityAt);
    }

    [Fact]
    public async Task Verify_ReplayOfSameCode_IsRejected_EC2()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);
        var otp = _queue.LastOtp;

        Assert.True((await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, otp)).IsSuccess);
        var replay = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, otp);

        Assert.False(replay.IsSuccess);
        Assert.Equal(AuthService.MfaCodeAlreadyUsed, replay.Code);
        Assert.Equal(1, await _db.UserSessions.CountAsync(s => s.UserId == user.Id));
    }

    [Fact]
    public async Task Verify_ConcurrentConsumption_LoserGetsNoTokens_EC2()
    {
        // The concurrency token on MfaChallenge.Status makes the losing request's UPDATE fail.
        // On PostgreSQL that SaveChanges is one transaction, so the loser's UserSession INSERT is
        // rolled back too. The InMemory provider has no transactions, so this test checks the
        // provider-independent part: the loser receives no tokens and the challenge points only
        // at the winner's session.
        await SeedUserAsync();
        var data = await StartChallengeAsync(CreateAuthService());
        var otp = _queue.LastOtp;
        var challengeId = data.MfaChallengeId!.Value;

        // Request A has already read the Pending challenge when request B consumes it
        using var dbA = NewDb();
        await dbA.MfaChallenges.FirstAsync(c => c.Id == challengeId);
        var authA = CreateAuthService(db: dbA, withMfaCache: false);

        using var dbB = NewDb();
        var authB = CreateAuthService(db: dbB, withMfaCache: false);
        var winner = await authB.VerifyMfaOtpAsync(challengeId, data.MfaChallengeToken!, otp);
        Assert.True(winner.IsSuccess);

        var raced = await authA.VerifyMfaOtpAsync(challengeId, data.MfaChallengeToken!, otp);

        Assert.False(raced.IsSuccess);
        Assert.Equal(AuthService.MfaCodeAlreadyUsed, raced.Code);
        Assert.Null(raced.Data);

        var challenge = await ReloadChallengeAsync(challengeId);
        Assert.Equal(MfaChallengeStatus.Verified, challenge.Status);
        Assert.Equal(winner.Data!.SessionId, challenge.VerifiedSessionId);
    }

    [Fact]
    public async Task Verify_ConsumedChallenge_IsRejectedFromCacheWithoutDatabase()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);
        var otp = _queue.LastOtp;
        Assert.True((await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, otp)).IsSuccess);

        // Remove the row: only the cache can still answer "already used"
        using (var db = NewDb())
        {
            db.MfaChallenges.Remove(await db.MfaChallenges.FirstAsync(c => c.Id == data.MfaChallengeId));
            await db.SaveChangesAsync();
        }

        var replay = await CreateAuthService(db: NewDb()).VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, otp);
        Assert.Equal(AuthService.MfaCodeAlreadyUsed, replay.Code);
    }

    [Fact]
    public async Task Verify_WrongChallengeToken_IsRejectedWithoutCountingFailure()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, "not-the-token", _queue.LastOtp);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.MfaCodeChallengeInvalid, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    [Theory]
    [InlineData("")]
    [InlineData("12345")]
    [InlineData("1234567")]
    [InlineData("12a456")]
    public async Task Verify_MalformedCode_IsRejectedWithoutCountingFailure(string code)
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, code);

        Assert.Equal(AuthService.MfaCodeInvalidRequest, result.Code);
        Assert.Equal(0, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
    }

    // ── EC-3 / EC-4: expiry ──────────────────────────────────────────────────

    [Fact]
    public async Task Verify_ExpiredCode_IsRejected_EC3()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);
        var otp = _queue.LastOtp;

        var challenge = await _db.MfaChallenges.FirstAsync(c => c.Id == data.MfaChallengeId);
        challenge.ExpiresAt = DateTime.UtcNow.AddSeconds(-1);
        await _db.SaveChangesAsync();
        _mfaCache.Invalidate(challenge.Id);

        var result = await auth.VerifyMfaOtpAsync(challenge.Id, data.MfaChallengeToken!, otp);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.MfaCodeExpired, result.Code);
        Assert.Empty(await _db.UserSessions.ToListAsync());
    }

    [Fact]
    public async Task Verify_ExpiredInCache_IsRejectedWithoutDatabase_EC3()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);
        var cached = _mfaCache.Get(data.MfaChallengeId!.Value)!;
        _mfaCache.Set(cached with { ExpiresAt = DateTime.UtcNow.AddSeconds(-1) });

        var result = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp);

        Assert.Equal(AuthService.MfaCodeExpired, result.Code);
        Assert.Equal(MfaChallengeStatus.Pending, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
    }

    [Fact]
    public async Task Login_LifetimeAboveNistCeiling_IsClampedTo600Seconds_EC4()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { OtpLifetimeSeconds = 3600 });

        var before = DateTime.UtcNow;
        var data = await StartChallengeAsync(auth);

        Assert.Equal(600, data.RemainingSeconds);
        Assert.True(data.MfaExpiresAt <= before.AddSeconds(601));
        Assert.Equal(10, _queue.MfaItems.Last().ExpiresInMinutes);
    }

    // ── EC-5 / EC-6 / EC-7: resend ───────────────────────────────────────────

    [Fact]
    public async Task Resend_DoesNotResetConsecutiveFailures_EC5()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);
        var id = data.MfaChallengeId!.Value;
        var token = data.MfaChallengeToken!;

        for (var i = 0; i < 3; i++)
        {
            var bad = await auth.VerifyMfaOtpAsync(id, token, WrongCode(_queue.LastOtp));
            Assert.Equal(AuthService.MfaCodeInvalidCode, bad.Code);
        }

        var resend = await auth.ResendMfaOtpAsync(id, token);
        Assert.True(resend.IsSuccess, resend.Message);
        Assert.Equal(3, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);

        var fourth = await auth.VerifyMfaOtpAsync(id, token, WrongCode(_queue.LastOtp));
        Assert.Equal(AuthService.MfaCodeInvalidCode, fourth.Code);
        Assert.Equal(1, fourth.RemainingAttempts);

        var fifth = await auth.VerifyMfaOtpAsync(id, token, WrongCode(_queue.LastOtp));
        Assert.Equal(AuthService.MfaCodeLocked, fifth.Code);
        Assert.NotNull(fifth.RetryAfterSeconds);

        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(5, saved.MfaConsecutiveFailedAttempts);
        Assert.NotNull(saved.MfaLockedUntil);
    }

    [Fact]
    public async Task Resend_InvalidatesOldCode_EC6()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);
        var oldOtp = _queue.LastOtp;

        var resend = await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);
        Assert.True(resend.IsSuccess);
        Assert.Equal(2, _queue.MfaItems.Count());
        var newOtp = _queue.LastOtp;

        if (newOtp != oldOtp)
        {
            var old = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, oldOtp);
            Assert.Equal(AuthService.MfaCodeInvalidCode, old.Code);
            Assert.Equal(1, (await ReloadUserAsync(user.Id)).MfaConsecutiveFailedAttempts);
        }

        var ok = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, newOtp);
        Assert.True(ok.IsSuccess, ok.Message);
    }

    [Fact]
    public async Task Resend_ReturnsUpdatedWindowAndRemainingResends()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);

        var resend = await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);

        Assert.True(resend.IsSuccess);
        Assert.Equal(300, resend.Data!.RemainingSeconds);
        Assert.Equal(2, resend.Data.ResendsRemaining);
        Assert.True(resend.Data.ExpiresAt >= data.MfaExpiresAt);
        var challenge = await ReloadChallengeAsync(data.MfaChallengeId!.Value);
        Assert.Equal(1, challenge.ResendCount);
    }

    [Fact]
    public async Task Resend_BeforeCooldown_IsRejectedWithoutSendingEmail_EC7()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var result = await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.MfaCodeResendCooldown, result.Code);
        Assert.InRange(result.RetryAfterSeconds!.Value, 1, 60);
        Assert.Single(_queue.MfaItems);
        Assert.Equal(0, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).ResendCount);
    }

    [Fact]
    public async Task Resend_BeyondMaximum_IsRejected_EC7()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);

        for (var i = 0; i < 3; i++)
            Assert.True((await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!)).IsSuccess);

        var fourth = await auth.ResendMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);

        Assert.False(fourth.IsSuccess);
        Assert.Equal(AuthService.MfaCodeMaxResends, fourth.Code);
        Assert.Equal(4, _queue.MfaItems.Count());
    }

    [Fact]
    public async Task Resend_AfterCodeExpired_IssuesFreshWindow()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);

        var challenge = await _db.MfaChallenges.FirstAsync(c => c.Id == data.MfaChallengeId);
        challenge.ExpiresAt = DateTime.UtcNow.AddSeconds(-5);
        await _db.SaveChangesAsync();
        _mfaCache.Invalidate(challenge.Id);

        var resend = await auth.ResendMfaOtpAsync(challenge.Id, data.MfaChallengeToken!);
        Assert.True(resend.IsSuccess, resend.Message);

        var ok = await auth.VerifyMfaOtpAsync(challenge.Id, data.MfaChallengeToken!, _queue.LastOtp);
        Assert.True(ok.IsSuccess, ok.Message);
    }

    // ── EC-8: lockout ────────────────────────────────────────────────────────

    [Fact]
    public async Task Lockout_BlocksVerifyResendAndLogin_EC8()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService(settings: new MfaSettings { MaxConsecutiveFailedAttempts = 2, ResendCooldownSeconds = 0 });
        var data = await StartChallengeAsync(auth);
        var id = data.MfaChallengeId!.Value;
        var token = data.MfaChallengeToken!;
        var otp = _queue.LastOtp;

        Assert.Equal(AuthService.MfaCodeInvalidCode, (await auth.VerifyMfaOtpAsync(id, token, WrongCode(otp))).Code);
        var locked = await auth.VerifyMfaOtpAsync(id, token, WrongCode(otp));
        Assert.Equal(AuthService.MfaCodeLocked, locked.Code);
        Assert.InRange(locked.RetryAfterSeconds!.Value, 14 * 60, 15 * 60);

        Assert.Equal(MfaChallengeStatus.LockedOut, (await ReloadChallengeAsync(id)).Status);

        // Even the correct code is refused while locked
        Assert.Equal(AuthService.MfaCodeLocked, (await auth.VerifyMfaOtpAsync(id, token, otp)).Code);
        Assert.Equal(AuthService.MfaCodeLocked, (await auth.ResendMfaOtpAsync(id, token)).Code);

        var emailsBefore = _queue.MfaItems.Count();
        var login = await auth.LoginAsync(Credentials());
        Assert.False(login.IsSuccess);
        Assert.Equal(AuthService.MfaCodeLocked, login.Code);
        Assert.NotNull(login.RetryAfterSeconds);
        Assert.Equal(emailsBefore, _queue.MfaItems.Count());
        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == user.Id).ToListAsync());
    }

    [Fact]
    public async Task Lockout_ExpiresAfterDuration()
    {
        var user = await SeedUserAsync();
        user.MfaConsecutiveFailedAttempts = 5;
        user.MfaLockedUntil = DateTime.UtcNow.AddSeconds(-1);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();

        var data = await StartChallengeAsync(auth);
        var ok = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp);

        Assert.True(ok.IsSuccess, ok.Message);
        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(0, saved.MfaConsecutiveFailedAttempts);
        Assert.Null(saved.MfaLockedUntil);
    }

    [Fact]
    public void Settings_ClampFailureCapToNistMaximum()
    {
        Assert.Equal(100, new MfaSettings { MaxConsecutiveFailedAttempts = 500 }.EffectiveMaxConsecutiveFailedAttempts);
        Assert.Equal(1, new MfaSettings { MaxConsecutiveFailedAttempts = 0 }.EffectiveMaxConsecutiveFailedAttempts);
    }

    [Fact]
    public async Task ManagerActivate_ClearsMfaLockout()
    {
        var user = await SeedUserAsync();
        user.IsActive = false;
        user.IsDeactivated = true;
        user.MfaConsecutiveFailedAttempts = 5;
        user.MfaLockedUntil = DateTime.UtcNow.AddMinutes(10);
        await _db.SaveChangesAsync();

        var userService = new UserService(
            _db,
            Mock.Of<IEmailService>(),
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<IDmsIntegrationService>(),
            Mock.Of<IFomsIntegrationService>(),
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance);

        var result = await userService.ActivateAsync(user.Id, Guid.NewGuid());

        Assert.True(result.IsSuccess, result.Message);
        var saved = await ReloadUserAsync(user.Id);
        Assert.Equal(0, saved.MfaConsecutiveFailedAttempts);
        Assert.Null(saved.MfaLockedUntil);
    }

    // ── EC-9: revocation and cancel ──────────────────────────────────────────

    [Fact]
    public async Task PasswordChange_CancelsPendingChallenge_EC9()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var change = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = Password,
            NewPassword = "N3w-Secure#Pass-4567!",
            ConfirmPassword = "N3w-Secure#Pass-4567!"
        });
        Assert.True(change.IsSuccess, change.Message);

        Assert.Equal(MfaChallengeStatus.Cancelled, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
        Assert.Null(_mfaCache.Get(data.MfaChallengeId!.Value));

        var verify = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp);
        Assert.False(verify.IsSuccess);
        Assert.Equal(AuthService.MfaCodeChallengeCancelled, verify.Code);
    }

    [Fact]
    public async Task Deactivation_CancelsPendingChallenge_EC9()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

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

        var verify = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp);
        Assert.False(verify.IsSuccess);
        Assert.Empty(await _db.UserSessions.Where(s => s.UserId == user.Id && s.RevokedAt == null).ToListAsync());
    }

    [Fact]
    public async Task Cancel_MarksChallengeCancelled_AndBlocksVerify()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var cancel = await auth.CancelMfaChallengeAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!);
        Assert.True(cancel.IsSuccess);
        Assert.Equal(MfaChallengeStatus.Cancelled, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);

        // Idempotent
        Assert.True((await auth.CancelMfaChallengeAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!)).IsSuccess);

        var verify = await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, _queue.LastOtp);
        Assert.Equal(AuthService.MfaCodeChallengeCancelled, verify.Code);
    }

    [Fact]
    public async Task Cancel_WithWrongToken_IsRejected()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var data = await StartChallengeAsync(auth);

        var cancel = await auth.CancelMfaChallengeAsync(data.MfaChallengeId!.Value, "wrong-token");

        Assert.False(cancel.IsSuccess);
        Assert.Equal(AuthService.MfaCodeChallengeInvalid, cancel.Code);
        Assert.Equal(MfaChallengeStatus.Pending, (await ReloadChallengeAsync(data.MfaChallengeId!.Value)).Status);
    }

    // ── Multi-device: a new login must not revoke other devices ─────────────

    private async Task<int> SessionRequestStatusAsync(Guid userId, Guid sessionId)
    {
        var services = new ServiceCollection().AddSingleton<ISessionStateCache>(_sessionCache).BuildServiceProvider();
        var middleware = new SessionTimeoutMiddleware(_ => Task.CompletedTask, new SessionSettings { InactivityTimeoutInMinutes = 15 });
        var context = new DefaultHttpContext { RequestServices = services, Response = { Body = new MemoryStream() } };
        context.Request.Path = "/api/tasks";
        context.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
            new Claim(JwtRegisteredClaimNames.Sid, sessionId.ToString())
        }, "TestAuth"));
        using var db = NewDb();
        await middleware.InvokeAsync(context, db);
        return context.Response.StatusCode;
    }

    [Fact]
    public async Task Verify_SecondDevice_KeepsFirstDeviceSessionValid()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var deviceA = await auth.LoginAndVerifyAsync(_queue, Credentials(), "203.0.113.5", UserAgent);
        var sidA = deviceA.Data!.SessionId!.Value;
        Assert.Equal(200, await SessionRequestStatusAsync(user.Id, sidA)); // populates the cache

        var deviceB = await auth.LoginAndVerifyAsync(_queue, Credentials(), "198.51.100.7",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");
        var sidB = deviceB.Data!.SessionId!.Value;

        Assert.NotEqual(sidA, sidB);
        Assert.Equal(200, await SessionRequestStatusAsync(user.Id, sidA)); // previously 401 SESSION_REVOKED
        Assert.Equal(200, await SessionRequestStatusAsync(user.Id, sidB));
        Assert.Equal(2, await _db.UserSessions.CountAsync(s => s.UserId == user.Id && s.RevokedAt == null));
    }

    // ── Audit trail ──────────────────────────────────────────────────────────

    [Fact]
    public async Task Flow_WritesAuditEntries_WithoutPlaintextCode_Sec18()
    {
        var user = await SeedUserAsync();
        var audit = new AuditLogService(_db, NullLogger<AuditLogService>.Instance);
        var auth = CreateAuthService(audit: audit);
        var data = await StartChallengeAsync(auth);
        var otp = _queue.LastOtp;

        await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, WrongCode(otp));
        await auth.VerifyMfaOtpAsync(data.MfaChallengeId!.Value, data.MfaChallengeToken!, otp, "203.0.113.5");

        var logs = await _db.AuditLogs.Where(a => a.UserId == user.Id).ToListAsync();
        Assert.Contains(logs, l => l.Description.Contains("verification code sent"));
        Assert.Contains(logs, l => l.Description.Contains("Invalid sign-in verification code"));
        Assert.Contains(logs, l => l.ActionType == AuditActionType.Login && l.IpAddress == "203.0.113.5");
        Assert.DoesNotContain(logs, l => l.Description.Contains(otp) || (l.NewValue ?? "").Contains(otp));
    }

    // ── Controller status codes ──────────────────────────────────────────────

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
    public async Task Controller_MapsMfaResultsToStatusCodes()
    {
        var service = new Mock<IAuthService>();
        var locked = ApiResponseDTO<AuthResponseDTO>.Failure("locked", AuthService.MfaCodeLocked);
        locked.RetryAfterSeconds = 120;
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), "locked", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(locked);
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), "bad", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Failure("bad", AuthService.MfaCodeInvalidCode));
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), "ok", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO()));
        var cooldown = ApiResponseDTO<MfaResendResponseDTO>.Failure("wait", AuthService.MfaCodeResendCooldown);
        cooldown.RetryAfterSeconds = 42;
        service.Setup(s => s.ResendMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string?>()))
            .ReturnsAsync(cooldown);
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(locked);

        var lockedController = CreateController(service.Object);
        var lockedResult = Assert.IsType<ObjectResult>(await lockedController.VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "locked" }));
        Assert.Equal(StatusCodes.Status429TooManyRequests, lockedResult.StatusCode);
        Assert.Equal("120", lockedController.Response.Headers["Retry-After"].ToString());

        Assert.IsType<BadRequestObjectResult>(await CreateController(service.Object).VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "bad" }));
        Assert.IsType<OkObjectResult>(await CreateController(service.Object).VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "ok" }));

        var resendController = CreateController(service.Object);
        var resendResult = Assert.IsType<ObjectResult>(await resendController.ResendMfa(new MfaResendRequestDTO()));
        Assert.Equal(StatusCodes.Status429TooManyRequests, resendResult.StatusCode);
        Assert.Equal("42", resendController.Response.Headers["Retry-After"].ToString());

        var loginController = CreateController(service.Object);
        var loginResult = Assert.IsType<ObjectResult>(await loginController.Login(new LoginDTO()));
        Assert.Equal(StatusCodes.Status429TooManyRequests, loginResult.StatusCode);
    }
}
