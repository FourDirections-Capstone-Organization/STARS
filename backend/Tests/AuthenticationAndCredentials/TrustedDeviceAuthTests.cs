using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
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
/// Trusted device ("Remember this device") issuance, MFA bypass, rotation, theft detection and revocation:
/// edge cases EC-01 .. EC-17 from docs/MFA_TRUSTED_DEVICE_REMEMBER_ME_PLAN.md.
/// </summary>
public class TrustedDeviceAuthTests : IDisposable
{
    private const string Password = "Password123!";
    private const string NewPassword = "N3w-Secure#Pass-4567!";
    private const string Ip = "203.0.113.5";
    private const string WindowsChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    private const string WindowsChromeNewer = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    private const string LinuxFirefox = "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0";
    private const string WindowsFirefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0";
    private const string JwtSecret = "trusted-device-tests-jwt-secret-key-1234567890";

    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly MemorySessionStateCache _sessionCache;
    private readonly MemoryTrustedDeviceCache _trustedCache;
    private readonly CapturingEmailQueue _queue = new();
    private readonly TotpSecretProtector _protector = new("trusted-device-tests-master-key-0123456789abcdef");
    private readonly AppDbContext _db;

    public TrustedDeviceAuthTests()
    {
        _mfaCache = new MemoryMfaChallengeCache(_memoryCache);
        _sessionCache = new MemorySessionStateCache(_memoryCache);
        _trustedCache = new MemoryTrustedDeviceCache(_memoryCache);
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
        TrustedDeviceSettings? settings = null, bool withTrustedCache = true, ILogger<AuthService>? logger = null)
    {
        return new AuthService(
            _db,
            Options.Create(Jwt()),
            Mock.Of<IEmailService>(),
            new AuditLogService(_db, NullLogger<AuditLogService>.Instance),
            logger ?? NullLogger<AuthService>.Instance,
            sessionStateCache: _sessionCache,
            mfaChallengeCache: _mfaCache,
            emailQueue: _queue,
            mfaSettings: Options.Create(new MfaSettings()),
            totpSecretProtector: _protector,
            trustedDeviceSettings: Options.Create(settings ?? new TrustedDeviceSettings()),
            trustedDeviceCache: withTrustedCache ? _trustedCache : null);
    }

    private UserService CreateUserService() => new(
        _db,
        Mock.Of<IEmailService>(),
        Mock.Of<IEmailVerificationService>(),
        new AuditLogService(_db, NullLogger<AuditLogService>.Instance),
        Mock.Of<IDmsIntegrationService>(),
        Mock.Of<IFomsIntegrationService>(),
        new ConfigurationBuilder().Build(),
        NullLogger<UserService>.Instance,
        sessionStateCache: _sessionCache,
        mfaChallengeCache: _mfaCache,
        trustedDeviceCache: _trustedCache);

    private async Task<User> SeedUserAsync(string employeeNumber = "TD-0001", string email = "kristian.mendoza@speedex.test")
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

    private static LoginDTO Credentials(string employeeNumber = "TD-0001", string password = Password) =>
        new() { Identifier = employeeNumber, Password = password };

    /// <summary>Password step + email code + verification; returns the verify result.</summary>
    private async Task<ApiResponseDTO<AuthResponseDTO>> SignInWithMfaAsync(
        AuthService auth, bool rememberDevice, string userAgent = WindowsChrome, string employeeNumber = "TD-0001",
        string? cookie = null)
    {
        var login = await auth.LoginAsync(Credentials(employeeNumber), Ip, userAgent, cookie);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);

        var id = login.Data.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        Assert.True((await auth.SendMfaEmailOtpAsync(id, token, Ip)).IsSuccess);
        return await auth.VerifyMfaOtpAsync(id, token, _queue.LastOtp, Ip, MfaMethods.Email, rememberDevice);
    }

    /// <summary>Completes MFA with "Trust this device" checked and returns the issued cookie value.</summary>
    private async Task<string> TrustBrowserAsync(AuthService auth, string userAgent = WindowsChrome, string employeeNumber = "TD-0001")
    {
        var verify = await SignInWithMfaAsync(auth, rememberDevice: true, userAgent, employeeNumber);
        Assert.True(verify.IsSuccess, verify.Message);
        Assert.False(string.IsNullOrEmpty(verify.Data!.IssuedTrustedDeviceCookieValue));
        return verify.Data.IssuedTrustedDeviceCookieValue!;
    }

    private Task<ApiResponseDTO<AuthResponseDTO>> LoginWithCookieAsync(
        AuthService auth, string? cookie, string userAgent = WindowsChrome, string employeeNumber = "TD-0001", string password = Password) =>
        auth.LoginAsync(Credentials(employeeNumber, password), Ip, userAgent, cookie);

    private static string SelectorOf(string cookie) => cookie[..TrustedDeviceTokenHelper.SelectorLength];

    private async Task<TrustedDevice> ReloadDeviceAsync(string cookie)
    {
        await using var fresh = NewDb();
        return await fresh.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == SelectorOf(cookie));
    }

    private async Task<int> ActiveDeviceCountAsync(Guid userId)
    {
        await using var fresh = NewDb();
        var now = DateTime.UtcNow;
        return await fresh.TrustedDevices.CountAsync(d => d.UserId == userId && d.RevokedAt == null && d.ExpiresAt > now);
    }

    private static void AssertBypassed(ApiResponseDTO<AuthResponseDTO> result)
    {
        Assert.True(result.IsSuccess, result.Message);
        Assert.False(result.Data!.RequiresMfa);
        Assert.True(result.Data.TrustedDeviceUsed);
        Assert.False(string.IsNullOrEmpty(result.Data.AccessToken));
        Assert.False(string.IsNullOrEmpty(result.Data.RefreshToken));
        Assert.NotNull(result.Data.SessionId);
    }

    private static void AssertMfaRequired(ApiResponseDTO<AuthResponseDTO> result, bool clearCookie)
    {
        Assert.True(result.IsSuccess, result.Message);
        Assert.True(result.Data!.RequiresMfa);
        Assert.False(result.Data.TrustedDeviceUsed);
        Assert.True(string.IsNullOrEmpty(result.Data.AccessToken));
        Assert.Null(result.Data.IssuedTrustedDeviceCookieValue);
        Assert.Equal(clearCookie, result.Data.ClearTrustedDeviceCookie);
    }

    // ── EC-01: opt-in only ───────────────────────────────────────────────────

    [Fact]
    public async Task EC01_MfaWithoutRememberDevice_IssuesNoDeviceOrCookie()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var verify = await SignInWithMfaAsync(auth, rememberDevice: false);

        Assert.True(verify.IsSuccess, verify.Message);
        Assert.Null(verify.Data!.IssuedTrustedDeviceCookieValue);
        Assert.Null(verify.Data.TrustedDeviceExpiresAt);
        Assert.False(verify.Data.TrustedDeviceUsed);
        Assert.Equal(0, await _db.TrustedDevices.CountAsync(d => d.UserId == user.Id));

        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie: null), clearCookie: false);
    }

    [Fact]
    public async Task RememberDevice_IssuesSplitTokenCookie_StoresOnlyHash_For30Days()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var before = DateTime.UtcNow;

        var verify = await SignInWithMfaAsync(auth, rememberDevice: true);

        Assert.True(verify.IsSuccess, verify.Message);
        var cookie = verify.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.True(TrustedDeviceTokenHelper.TryParseCookieValue(cookie, out var selector, out var validator));

        var device = await ReloadDeviceAsync(cookie);
        Assert.Equal(user.Id, device.UserId);
        Assert.Equal(selector, device.Selector);
        Assert.Equal(TrustedDeviceTokenHelper.HashValidator(validator), device.ValidatorHash);
        Assert.DoesNotContain(validator, device.ValidatorHash);
        Assert.Equal("Chrome", device.Browser);
        Assert.Equal("Windows", device.OperatingSystem);
        Assert.Equal(Ip, device.IpAddress);
        Assert.InRange(device.ExpiresAt, before.AddDays(30).AddSeconds(-5), DateTime.UtcNow.AddDays(30).AddSeconds(5));
        Assert.Equal(device.ExpiresAt, verify.Data.TrustedDeviceExpiresAt!.Value, TimeSpan.FromSeconds(1));
        Assert.Equal(DateTimeKind.Utc, verify.Data.TrustedDeviceExpiresAt!.Value.Kind);

        Assert.True(_trustedCache.TryGet(selector, out var cached));
        Assert.False(cached.IsRevoked);
        Assert.Equal(user.Id, cached.UserId);
    }

    // ── EC-02: bypass + rotation ─────────────────────────────────────────────

    [Fact]
    public async Task EC02_TrustedDeviceLogin_SkipsMfa_RotatesValidator_KeepsAbsoluteExpiry()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        var issued = await ReloadDeviceAsync(cookie);
        var challengesBefore = await _db.MfaChallenges.CountAsync();
        var mfaEmailsBefore = _queue.MfaItems.Count();

        // A browser update (Chrome 120 -> 131) keeps the same browser family and OS
        var result = await LoginWithCookieAsync(auth, cookie, WindowsChromeNewer);

        AssertBypassed(result);
        var rotatedCookie = result.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.NotEqual(cookie, rotatedCookie);
        Assert.Equal(SelectorOf(cookie), SelectorOf(rotatedCookie));

        var rotated = await ReloadDeviceAsync(cookie);
        Assert.NotEqual(issued.ValidatorHash, rotated.ValidatorHash);
        Assert.Equal(issued.ExpiresAt, rotated.ExpiresAt);
        Assert.Equal(issued.ExpiresAt, result.Data.TrustedDeviceExpiresAt!.Value, TimeSpan.FromSeconds(1));
        Assert.True(rotated.LastUsedAt >= issued.LastUsedAt);

        // No MFA challenge row and no code email for the bypassed sign-in. The trusting session is still
        // signed in, so the only new email is the new sign-in security alert to that account.
        Assert.Equal(challengesBefore, await _db.MfaChallenges.CountAsync());
        Assert.Equal(mfaEmailsBefore, _queue.MfaItems.Count());
        Assert.Single(_queue.Items, i => i.Kind == EmailJobKind.NewSignInSecurityAlert);
        Assert.True(await _db.UserSessions.AnyAsync(s => s.Id == result.Data.SessionId && s.UserId == user.Id && s.RevokedAt == null));
        Assert.True(await _db.AuditLogs.AnyAsync(l =>
            l.UserId == user.Id && l.ActionType == AuditActionType.Login && l.Description.Contains("trusted device — MFA bypassed")));

        // The rotated cookie works for the next sign-in too
        AssertBypassed(await LoginWithCookieAsync(auth, rotatedCookie));
    }

    [Fact]
    public async Task RotateTokenOnUseDisabled_KeepsCookieValid_AndIssuesNoNewCookie()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { RotateTokenOnUse = false });
        var cookie = await TrustBrowserAsync(auth);

        var first = await LoginWithCookieAsync(auth, cookie);
        AssertBypassed(first);
        Assert.Null(first.Data!.IssuedTrustedDeviceCookieValue);

        AssertBypassed(await LoginWithCookieAsync(auth, cookie));
    }

    // ── EC-03: replay of a rotated validator ─────────────────────────────────
    // With the rotation grace window disabled any replay revokes at once; EC-E03 covers the replay after
    // the default 60-second window has closed.

    [Fact]
    public async Task EC03_ReplayedPreRotationCookie_RevokesDevice_ClearsCookie_AndAlerts()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { RotationGraceWindowSeconds = 0 });
        var original = await TrustBrowserAsync(auth);
        var rotated = (await LoginWithCookieAsync(auth, original)).Data!.IssuedTrustedDeviceCookieValue!;

        var replay = await LoginWithCookieAsync(auth, original);

        AssertMfaRequired(replay, clearCookie: true);
        var device = await ReloadDeviceAsync(original);
        Assert.NotNull(device.RevokedAt);
        Assert.Equal(TrustedDeviceRevokedReasons.TokenMismatch, device.RevokedReason);
        Assert.True(await _db.AuditLogs.AnyAsync(l =>
            l.UserId == user.Id && l.ActionType == AuditActionType.BlockedAction &&
            l.Description.Contains("authn_trusted_device_mismatch")));

        // The legitimate (rotated) cookie is dead too: the theft is neutralized for both holders
        AssertMfaRequired(await LoginWithCookieAsync(auth, rotated), clearCookie: true);
    }

    // ── EC-04: absolute expiry ───────────────────────────────────────────────

    [Fact]
    public async Task EC04_ExpiredDevice_RequiresMfa_ClearsCookie_AndIsNotExtended()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        var device = await _db.TrustedDevices.SingleAsync(d => d.Selector == SelectorOf(cookie));
        var expiredAt = DateTime.UtcNow.AddMinutes(-1);
        device.ExpiresAt = expiredAt;
        await _db.SaveChangesAsync();
        _trustedCache.InvalidateUser(user.Id);

        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);

        var reloaded = await ReloadDeviceAsync(cookie);
        Assert.Equal(expiredAt, reloaded.ExpiresAt, TimeSpan.FromMilliseconds(1));
        Assert.Null(reloaded.RevokedAt);
    }

    // ── EC-05: shared browser, different user ────────────────────────────────

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task EC05_OtherUsersCookie_IsIgnored_AndOwnersTrustSurvives(bool cacheWarm)
    {
        await SeedUserAsync();
        await SeedUserAsync("TD-0002", "angela.reyes@speedex.test");
        var auth = CreateAuthService();
        var userACookie = await TrustBrowserAsync(auth);
        if (!cacheWarm)
            _trustedCache.InvalidateUser((await ReloadDeviceAsync(userACookie)).UserId);

        var userB = await LoginWithCookieAsync(auth, userACookie, employeeNumber: "TD-0002");

        AssertMfaRequired(userB, clearCookie: false);
        Assert.Null((await ReloadDeviceAsync(userACookie)).RevokedAt);
        AssertBypassed(await LoginWithCookieAsync(auth, userACookie));
    }

    // ── EC-06: cookie copied to another OS / browser ─────────────────────────

    [Theory]
    [InlineData(LinuxFirefox)]
    [InlineData(WindowsFirefox)]
    public async Task EC06_CookieFromDifferentBrowserOrOs_RevokesDevice(string otherUserAgent)
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie, otherUserAgent), clearCookie: true);

        var device = await ReloadDeviceAsync(cookie);
        Assert.Equal(TrustedDeviceRevokedReasons.DeviceMismatch, device.RevokedReason);
        Assert.True(await _db.AuditLogs.AnyAsync(l =>
            l.UserId == user.Id && l.Description.Contains("authn_trusted_device_context_mismatch")));

        // Back on the original browser the device is no longer trusted
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);
    }

    [Fact]
    public async Task DeviceBindingDisabled_AcceptsCookieFromAnotherBrowser()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { EnforceDeviceBinding = false });
        var cookie = await TrustBrowserAsync(auth);

        AssertBypassed(await LoginWithCookieAsync(auth, cookie, LinuxFirefox));
    }

    // ── EC-07 / EC-08: password and lockouts always come first ───────────────

    [Fact]
    public async Task EC07_WrongPasswordOnTrustedBrowser_CountsFailure_AndNeverUsesDevice()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        var before = await ReloadDeviceAsync(cookie);

        var result = await LoginWithCookieAsync(auth, cookie, password: "Wrong-Password-1!");

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.AuthCodeInvalidCredentials, result.Code);
        Assert.Equal(1, (await _db.Users.FindAsync(user.Id))!.FailedLoginAttempts);
        var after = await ReloadDeviceAsync(cookie);
        Assert.Equal(before.ValidatorHash, after.ValidatorHash);
        Assert.Null(after.RevokedAt);
    }

    [Fact]
    public async Task EC08_ActiveLoginLockout_IsNotBypassedByTrustedDevice()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        user.LockoutTier = 1;
        user.LockoutEndUtc = DateTime.UtcNow.AddMinutes(15);
        user.LockoutReason = "FailedLoginAttempts";
        await _db.SaveChangesAsync();

        var result = await LoginWithCookieAsync(auth, cookie);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.AuthCodeLockedOut, result.Code);
    }

    [Fact]
    public async Task EC08_ActiveMfaLockout_IsNotBypassedByTrustedDevice()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        user.MfaLockedUntil = DateTime.UtcNow.AddMinutes(15);
        await _db.SaveChangesAsync();

        var result = await LoginWithCookieAsync(auth, cookie);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.MfaCodeLocked, result.Code);
        Assert.Null((await ReloadDeviceAsync(cookie)).RevokedAt);
    }

    [Fact]
    public async Task DeactivatedAccount_IsRejectedBeforeTrustedDeviceEvaluation()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        user.IsDeactivated = true;
        user.IsActive = false;
        await _db.SaveChangesAsync();

        var result = await LoginWithCookieAsync(auth, cookie);
        Assert.False(result.IsSuccess);
        Assert.Contains("deactivated", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    // ── EC-09: logout and inactivity keep device trust ───────────────────────

    [Fact]
    public async Task EC09_SingleSessionLogout_AndInactivityTimeout_PreserveDeviceTrust()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        var signIn = await LoginWithCookieAsync(auth, cookie);
        cookie = signIn.Data!.IssuedTrustedDeviceCookieValue!;

        Assert.True((await auth.LogoutAsync(user.Id, signIn.Data.SessionId, "inactivity")).IsSuccess);
        var again = await LoginWithCookieAsync(auth, cookie);
        AssertBypassed(again);
        cookie = again.Data!.IssuedTrustedDeviceCookieValue!;

        Assert.True((await auth.LogoutAsync(user.Id, again.Data.SessionId)).IsSuccess);
        AssertBypassed(await LoginWithCookieAsync(auth, cookie));
    }

    [Fact]
    public async Task EC09_FullLogout_PreservesDeviceTrust()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        Assert.True((await auth.LogoutAsync(user.Id)).IsSuccess);

        Assert.Equal(1, await ActiveDeviceCountAsync(user.Id));
        AssertBypassed(await LoginWithCookieAsync(auth, cookie));
    }

    // ── EC-10 .. EC-13: mandatory revocation on security events ──────────────

    [Fact]
    public async Task EC10_PasswordChange_RevokesAllTrustedDevices()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chrome = await TrustBrowserAsync(auth);
        var firefox = await TrustBrowserAsync(auth, LinuxFirefox);

        var change = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = Password,
            NewPassword = NewPassword,
            ConfirmPassword = NewPassword
        });
        Assert.True(change.IsSuccess, change.Message);

        Assert.Equal(0, await ActiveDeviceCountAsync(user.Id));
        Assert.Equal(TrustedDeviceRevokedReasons.PasswordChanged, (await ReloadDeviceAsync(chrome)).RevokedReason);
        Assert.Equal(TrustedDeviceRevokedReasons.PasswordChanged, (await ReloadDeviceAsync(firefox)).RevokedReason);
        Assert.True(_trustedCache.TryGet(SelectorOf(chrome), out var cached) && cached.IsRevoked);
        Assert.True(await _db.AuditLogs.AnyAsync(l => l.Description.Contains("2 trusted device(s) revoked after a password change")));

        AssertMfaRequired(await LoginWithCookieAsync(auth, chrome, password: NewPassword), clearCookie: true);
    }

    [Fact]
    public async Task EC11_PasswordReset_RevokesAllTrustedDevices()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        const string rawResetToken = "reset-token-for-trusted-device-tests";
        user.PasswordResetToken = TokenHasher.HashToken(rawResetToken);
        user.PasswordResetTokenExpiry = DateTime.UtcNow.AddHours(1);
        await _db.SaveChangesAsync();

        var reset = await auth.ResetPasswordAsync(new ResetPasswordDTO
        {
            Token = rawResetToken,
            NewPassword = NewPassword,
            ConfirmPassword = NewPassword
        });
        Assert.True(reset.IsSuccess, reset.Message);

        Assert.Equal(TrustedDeviceRevokedReasons.PasswordReset, (await ReloadDeviceAsync(cookie)).RevokedReason);
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie, password: NewPassword), clearCookie: true);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EC12_DeactivationOrArchiving_RevokesAllTrustedDevices(bool archive)
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        var users = CreateUserService();

        var result = archive
            ? await users.ArchiveAsync(user.Id, Guid.NewGuid())
            : await users.DeactivateAsync(user.Id, Guid.NewGuid());
        Assert.True(result.IsSuccess, result.Message);

        Assert.Equal(TrustedDeviceRevokedReasons.AccountDeactivated, (await ReloadDeviceAsync(cookie)).RevokedReason);
        Assert.True(_trustedCache.TryGet(SelectorOf(cookie), out var cached) && cached.IsRevoked);
    }

    [Fact]
    public async Task EC13_DisablingAuthenticatorApp_RevokesAllTrustedDevices()
    {
        var user = await SeedUserAsync();
        var secret = MfaTestHelper.EnrollTotp(user, _protector);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        var disable = await auth.DisableTotpAsync(user.Id, Password, MfaTestHelper.CurrentTotp(secret), Ip);
        Assert.True(disable.IsSuccess, disable.Message);

        Assert.Equal(TrustedDeviceRevokedReasons.MfaMethodChanged, (await ReloadDeviceAsync(cookie)).RevokedReason);
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);
    }

    [Fact]
    public async Task EC13_ManagerTotpReset_RevokesAllTrustedDevices()
    {
        var user = await SeedUserAsync();
        MfaTestHelper.EnrollTotp(user, _protector);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        var reset = await auth.AdminResetUserTotpAsync(user.Id, Guid.NewGuid(), Ip);
        Assert.True(reset.IsSuccess, reset.Message);

        Assert.Equal(TrustedDeviceRevokedReasons.AdminTotpReset, (await ReloadDeviceAsync(cookie)).RevokedReason);
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);
    }

    // ── EC-14: device cap with LRU eviction ──────────────────────────────────

    [Fact]
    public async Task EC14_SixthTrustedDevice_EvictsLeastRecentlyUsed_InSameSave()
    {
        var user = await SeedUserAsync();
        var now = DateTime.UtcNow;
        var seeded = Enumerable.Range(0, 5).Select(i =>
        {
            var token = TrustedDeviceTokenHelper.GenerateToken();
            return new TrustedDevice
            {
                UserId = user.Id,
                Selector = token.Selector,
                ValidatorHash = token.ValidatorHash,
                DeviceName = $"Seeded device {i}",
                CreatedAt = now.AddDays(-10),
                // Device 2 is the least recently used
                LastUsedAt = i == 2 ? now.AddDays(-9) : now.AddHours(-i - 1),
                ExpiresAt = now.AddDays(20)
            };
        }).ToList();
        _db.TrustedDevices.AddRange(seeded);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();

        await TrustBrowserAsync(auth);

        Assert.Equal(5, await ActiveDeviceCountAsync(user.Id));
        await using var fresh = NewDb();
        var evicted = await fresh.TrustedDevices.SingleAsync(d => d.Id == seeded[2].Id);
        Assert.Equal(TrustedDeviceRevokedReasons.DeviceLimitEvicted, evicted.RevokedReason);
        Assert.Equal(4, await fresh.TrustedDevices.CountAsync(d => d.DeviceName.StartsWith("Seeded") && d.RevokedAt == null));
        Assert.True(_trustedCache.TryGet(seeded[2].Selector, out var cached) && cached.IsRevoked);
    }

    [Fact]
    public async Task ConfiguredCap_IsHonored()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { MaxDevicesPerUser = 1 });

        var first = await TrustBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox);

        Assert.Equal(1, await ActiveDeviceCountAsync(user.Id));
        Assert.Equal(TrustedDeviceRevokedReasons.DeviceLimitEvicted, (await ReloadDeviceAsync(first)).RevokedReason);
    }

    // ── EC-15: self-service list and revocation ──────────────────────────────

    [Fact]
    public async Task EC15_ListMarksCurrentDevice_AndHidesSecrets()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chrome = await TrustBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox);

        var list = await auth.GetTrustedDevicesAsync(user.Id, chrome);

        Assert.True(list.IsSuccess);
        Assert.Equal(2, list.Data!.Devices.Count);
        Assert.Equal(5, list.Data.MaxTrustedDevices);
        Assert.Equal(30, list.Data.TrustDurationDays);
        var current = Assert.Single(list.Data.Devices, d => d.IsCurrentDevice);
        Assert.Equal("Chrome", current.Browser);

        var json = JsonSerializer.Serialize(list.Data);
        Assert.DoesNotContain(SelectorOf(chrome), json);
        Assert.DoesNotContain((await ReloadDeviceAsync(chrome)).ValidatorHash, json);
    }

    // ── Current Device without the host-locked cookie (Speedex Portal SSO) ───

    [Fact]
    public async Task CurrentDevice_MfaTrustedSession_ResolvesFromSessionWithoutCookie()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chromeSignIn = await SignInWithMfaAsync(auth, rememberDevice: true);
        var firefoxSignIn = await SignInWithMfaAsync(auth, rememberDevice: true, LinuxFirefox);
        var chromeDevice = await ReloadDeviceAsync(chromeSignIn.Data!.IssuedTrustedDeviceCookieValue!);

        await using (var fresh = NewDb())
            Assert.Equal(chromeDevice.Id, (await fresh.UserSessions.SingleAsync(s => s.Id == chromeSignIn.Data.SessionId)).TrustedDeviceId);

        var list = (await auth.GetTrustedDevicesAsync(user.Id, currentDeviceToken: null, chromeSignIn.Data.SessionId)).Data!.Devices;

        Assert.Equal(2, list.Count);
        var current = Assert.Single(list, d => d.IsCurrentDevice);
        Assert.Equal(chromeDevice.Id, current.Id);
        Assert.Same(current, list[0]); // listed first even though Firefox was used more recently
        Assert.True(firefoxSignIn.IsSuccess, firefoxSignIn.Message);
    }

    [Fact]
    public async Task CurrentDevice_TrustedDeviceBypassSession_ResolvesFromSessionWithoutCookie()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chrome = await TrustBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox);

        var bypass = await LoginWithCookieAsync(auth, chrome);
        AssertBypassed(bypass);

        var list = (await auth.GetTrustedDevicesAsync(user.Id, currentDeviceToken: null, bypass.Data!.SessionId)).Data!.Devices;

        var current = Assert.Single(list, d => d.IsCurrentDevice);
        Assert.Equal((await ReloadDeviceAsync(chrome)).Id, current.Id);
    }

    [Fact]
    public async Task CurrentDevice_UntrustedSessionOnSameBrowserType_MarksNoDevice()
    {
        // Another Chrome on Windows machine is trusted; this one signs in without "Trust this device"
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        await TrustBrowserAsync(auth);
        var untrusted = await SignInWithMfaAsync(auth, rememberDevice: false);
        Assert.True(untrusted.IsSuccess, untrusted.Message);

        var list = (await auth.GetTrustedDevicesAsync(user.Id, currentDeviceToken: null, untrusted.Data!.SessionId)).Data!.Devices;

        Assert.Single(list);
        Assert.DoesNotContain(list, d => d.IsCurrentDevice);
    }

    [Fact]
    public async Task CurrentDevice_LegacySessionWithoutLink_MarksAtMostTheDeviceItSignedInWith()
    {
        // Sessions created before TrustedDeviceId existed: three identical Chrome on Windows devices
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var now = DateTime.UtcNow;
        var devices = Enumerable.Range(0, 3).Select(i => new TrustedDevice
        {
            UserId = user.Id,
            Selector = $"legacy-selector-{i}",
            ValidatorHash = $"legacy-hash-{i}",
            DeviceName = "Chrome on Windows",
            DeviceType = "Desktop",
            Browser = "Chrome",
            OperatingSystem = "Windows",
            IpAddress = Ip,
            Location = "Manila",
            CreatedAt = now.AddDays(-5),
            LastUsedAt = now.AddHours(-i - 1),
            ExpiresAt = now.AddDays(20)
        }).ToList();
        var legacySession = new UserSession
        {
            UserId = user.Id,
            RefreshTokenHash = "legacy-refresh-hash",
            RefreshTokenExpiry = now.AddDays(7),
            DeviceName = "Chrome on Windows",
            DeviceType = "Desktop",
            Browser = "Chrome",
            OperatingSystem = "Windows",
            IpAddress = Ip,
            CreatedAt = devices[1].LastUsedAt, // the trusted sign-in stamped device 1
            LastActivityAt = now
        };
        _db.TrustedDevices.AddRange(devices);
        _db.UserSessions.Add(legacySession);
        await _db.SaveChangesAsync();

        var list = (await auth.GetTrustedDevicesAsync(user.Id, currentDeviceToken: null, legacySession.Id)).Data!.Devices;

        Assert.Equal(3, list.Count);
        Assert.Equal(devices[1].Id, Assert.Single(list, d => d.IsCurrentDevice).Id);
    }

    [Fact]
    public async Task CurrentDevice_RevokedOrForeignSession_MarksNoDevice()
    {
        var user = await SeedUserAsync();
        var other = await SeedUserAsync("TD-0002", "other.user@speedex.test");
        var auth = CreateAuthService();
        var signIn = await SignInWithMfaAsync(auth, rememberDevice: true);
        var sessionId = signIn.Data!.SessionId;

        // A session id of another account never marks this account's device
        Assert.DoesNotContain((await auth.GetTrustedDevicesAsync(other.Id, null, sessionId)).Data!.Devices, d => d.IsCurrentDevice);

        var session = await _db.UserSessions.SingleAsync(s => s.Id == sessionId);
        session.RevokedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();

        var list = (await auth.GetTrustedDevicesAsync(user.Id, null, sessionId)).Data!.Devices;
        Assert.Single(list);
        Assert.DoesNotContain(list, d => d.IsCurrentDevice);
    }

    [Fact]
    public async Task EC15_RevokeOne_OnlyAffectsThatDevice_AndReportsCurrentDevice()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chrome = await TrustBrowserAsync(auth);
        var firefox = await TrustBrowserAsync(auth, LinuxFirefox);
        var chromeId = (await ReloadDeviceAsync(chrome)).Id;
        var firefoxId = (await ReloadDeviceAsync(firefox)).Id;

        var other = await auth.RevokeTrustedDeviceAsync(user.Id, firefoxId, Ip, chrome);
        Assert.True(other.IsSuccess, other.Message);
        Assert.False(other.Data);

        var current = await auth.RevokeTrustedDeviceAsync(user.Id, chromeId, Ip, chrome);
        Assert.True(current.IsSuccess, current.Message);
        Assert.True(current.Data);

        Assert.Equal(TrustedDeviceRevokedReasons.UserRevoked, (await ReloadDeviceAsync(chrome)).RevokedReason);
        var again = await auth.RevokeTrustedDeviceAsync(user.Id, chromeId, Ip, chrome);
        Assert.False(again.IsSuccess);
        Assert.Equal(AuthService.TrustedDeviceCodeNotFound, again.Code);
        AssertMfaRequired(await LoginWithCookieAsync(auth, chrome), clearCookie: true);
    }

    [Fact]
    public async Task EC15_RevokeOne_CannotTouchAnotherUsersDevice()
    {
        await SeedUserAsync();
        var intruder = await SeedUserAsync("TD-0002", "angela.reyes@speedex.test");
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);

        var result = await auth.RevokeTrustedDeviceAsync(intruder.Id, (await ReloadDeviceAsync(cookie)).Id, Ip);

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.TrustedDeviceCodeNotFound, result.Code);
        Assert.Null((await ReloadDeviceAsync(cookie)).RevokedAt);
    }

    [Fact]
    public async Task EC15_RevokeAll_RevokesEveryDevice()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var chrome = await TrustBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox);

        var result = await auth.RevokeAllTrustedDevicesAsync(user.Id, Ip);

        Assert.True(result.IsSuccess);
        Assert.Equal(2, result.Data);
        Assert.Equal(0, await ActiveDeviceCountAsync(user.Id));
        Assert.Equal(TrustedDeviceRevokedReasons.UserRevokedAll, (await ReloadDeviceAsync(chrome)).RevokedReason);
        Assert.Empty((await auth.GetTrustedDevicesAsync(user.Id, chrome)).Data!.Devices);

        var none = await auth.RevokeAllTrustedDevicesAsync(user.Id, Ip);
        Assert.True(none.IsSuccess);
        Assert.Equal(0, none.Data);
    }

    // ── EC-16 / EC-17: malformed cookies and cache-first rejection ───────────

    [Theory]
    [InlineData("garbage")]
    [InlineData("")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAA.not+base64url/validator=====================")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    [InlineData("garbage~junk")]   // EC-MA11: an entirely malformed jar is cleared
    [InlineData("~~")]
    public async Task EC16_MalformedCookie_FallsBackToMfa(string cookie)
    {
        await SeedUserAsync();
        var auth = CreateAuthService();

        var result = await LoginWithCookieAsync(auth, cookie);

        AssertMfaRequired(result, clearCookie: cookie.Length > 0);
    }

    [Fact]
    public async Task EC16_UnknownWellFormedCookie_FallsBackToMfa_AndIsNegativeCached()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var unknown = TrustedDeviceTokenHelper.GenerateToken().CookieValue;

        AssertMfaRequired(await LoginWithCookieAsync(auth, unknown), clearCookie: true);

        Assert.True(_trustedCache.TryGet(SelectorOf(unknown), out var cached));
        Assert.True(cached.IsRevoked);
        Assert.Equal(user.Id, cached.UserId);
    }

    [Fact]
    public async Task EC17_CachedRevocation_IsDecidedWithoutTheDatabase()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        Assert.True((await auth.RevokeTrustedDeviceAsync(user.Id, (await ReloadDeviceAsync(cookie)).Id, Ip)).IsSuccess);

        // Resurrect the row behind the cache's back: only a cache decision can still reject the cookie
        var device = await _db.TrustedDevices.SingleAsync(d => d.Selector == SelectorOf(cookie));
        device.RevokedAt = null;
        device.RevokedReason = null;
        await _db.SaveChangesAsync();

        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);
        Assert.Null((await ReloadDeviceAsync(cookie)).RevokedAt);
    }

    [Fact]
    public async Task WorksWithoutCache_UsingTheDatabaseOnly()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { RotationGraceWindowSeconds = 0 }, withTrustedCache: false);
        var cookie = await TrustBrowserAsync(auth);

        var first = await LoginWithCookieAsync(auth, cookie);
        AssertBypassed(first);
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true);
    }

    [Fact]
    public async Task FeatureDisabled_IgnoresRememberDevice_AndExistingCookies()
    {
        await SeedUserAsync();
        var enabled = CreateAuthService();
        var cookie = await TrustBrowserAsync(enabled);
        var disabled = CreateAuthService(new TrustedDeviceSettings { Enabled = false });

        var verify = await SignInWithMfaAsync(disabled, rememberDevice: true);
        Assert.True(verify.IsSuccess);
        Assert.Null(verify.Data!.IssuedTrustedDeviceCookieValue);

        AssertMfaRequired(await LoginWithCookieAsync(disabled, cookie), clearCookie: false);
    }

    [Fact]
    public void ValidatorHash_IsAConcurrencyToken()
    {
        var property = _db.Model.FindEntityType(typeof(TrustedDevice))!.FindProperty(nameof(TrustedDevice.ValidatorHash))!;
        Assert.True(property.IsConcurrencyToken);
    }

    // ── SEC-06 / SEC-18 ──────────────────────────────────────────────────────

    [Fact]
    public async Task RawTokens_AndHashes_NeverReachJsonOrAuditLogs()
    {
        var user = await SeedUserAsync();
        var logger = new CapturingLogger<AuthService>();
        var auth = CreateAuthService(new TrustedDeviceSettings { RotationGraceWindowSeconds = 0 }, logger: logger);
        var verify = await SignInWithMfaAsync(auth, rememberDevice: true);
        var cookie = verify.Data!.IssuedTrustedDeviceCookieValue!;
        var login = await LoginWithCookieAsync(auth, cookie);
        var rotated = login.Data!.IssuedTrustedDeviceCookieValue!;
        await LoginWithCookieAsync(auth, cookie); // replay -> mismatch alert

        var verifyJson = JsonSerializer.Serialize(verify);
        var loginJson = JsonSerializer.Serialize(login);
        Assert.DoesNotContain(cookie, verifyJson);
        Assert.DoesNotContain(rotated, loginJson);
        Assert.DoesNotContain("IssuedTrustedDeviceCookieValue", loginJson);
        Assert.DoesNotContain("ClearTrustedDeviceCookie", loginJson);
        Assert.Contains("TrustedDeviceUsed", loginJson);

        var hashes = await _db.TrustedDevices.Select(d => d.ValidatorHash).ToListAsync();
        var secrets = new[] { cookie, rotated, cookie[23..], rotated[23..], SelectorOf(cookie) }.Concat(hashes).ToList();
        var logs = await _db.AuditLogs.Where(l => l.UserId == user.Id).ToListAsync();
        Assert.Contains(logs, l => l.Description.Contains("Trusted device added"));
        Assert.DoesNotContain(logs, l => secrets.Any(s =>
            l.Description.Contains(s) || (l.NewValue ?? "").Contains(s) || (l.OldValue ?? "").Contains(s)));

        // EC-E14: the structured diagnostics carry reason codes only
        Assert.Contains(logger.Messages, m => m.Contains(AuthService.TrustedDeviceDiagnosticReasons.TokenMismatch));
        Assert.DoesNotContain(logger.Messages, m => secrets.Any(m.Contains));
    }

    // ── Controller cookie contract ───────────────────────────────────────────

    private static AuthController CreateController(IAuthService service, string scheme = "https", string? cookieHeader = null, Guid? userId = null)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var context = new DefaultHttpContext();
        context.Request.Scheme = scheme;
        if (cookieHeader is not null)
            context.Request.Headers.Cookie = cookieHeader;
        if (userId.HasValue)
            context.User = new ClaimsPrincipal(new ClaimsIdentity(new[] { new Claim(ClaimTypes.NameIdentifier, userId.Value.ToString()) }, "Test"));

        return new AuthController(service, config)
        {
            ControllerContext = new ControllerContext { HttpContext = context }
        };
    }

    private static string SetCookie(ControllerBase controller) => controller.Response.Headers.SetCookie.ToString();

    private static ApiResponseDTO<AuthResponseDTO> IssuedResult(string cookie, bool trustedUsed = false) =>
        ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO
        {
            AccessToken = "access",
            TrustedDeviceUsed = trustedUsed,
            TrustedDeviceExpiresAt = DateTime.UtcNow.AddDays(30),
            IssuedTrustedDeviceCookieValue = cookie
        });

    [Fact]
    public async Task Controller_VerifyWithRememberDevice_SetsHostPrefixedHttpOnlyCookie_OnHttps()
    {
        var cookie = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), true, It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(cookie));
        var controller = CreateController(service.Object);

        var result = await controller.VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "t", Code = "123456", RememberDevice = true });

        var ok = Assert.IsType<OkObjectResult>(result);
        var header = SetCookie(controller);
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}={cookie}", header);
        Assert.Contains("path=/", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=lax", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("httponly", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("max-age=", header, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("domain=", header, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(cookie, JsonSerializer.Serialize(ok.Value));
    }

    [Fact]
    public async Task Controller_BehindTlsProxy_UsesHostPrefixedCookie()
    {
        var cookie = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(cookie));
        var controller = CreateController(service.Object, scheme: "http");
        controller.Request.Headers["X-Forwarded-Proto"] = "https";

        await controller.VerifyMfa(new MfaVerifyRequestDTO { RememberDevice = true });

        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}=", SetCookie(controller));
        Assert.Contains("secure", SetCookie(controller), StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Controller_OnPlainHttp_UsesDevelopmentCookieWithoutSecure()
    {
        var cookie = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(cookie));
        var controller = CreateController(service.Object, scheme: "http");

        await controller.VerifyMfa(new MfaVerifyRequestDTO { RememberDevice = true });

        var header = SetCookie(controller);
        Assert.StartsWith($"{TrustedDeviceSettings.DevelopmentCookieName}={cookie}", header);
        Assert.DoesNotContain("secure", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("httponly", header, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Controller_VerifyWithoutIssuedToken_SetsNoCookie()
    {
        var service = new Mock<IAuthService>();
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), false, It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO { AccessToken = "a" }));
        var controller = CreateController(service.Object);

        await controller.VerifyMfa(new MfaVerifyRequestDTO());

        Assert.Equal(string.Empty, SetCookie(controller));
        service.Verify(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), false, It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task Controller_Login_ForwardsCookie_AndWritesRotatedValue()
    {
        var incoming = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var rotated = TrustedDeviceTokenHelper.GenerateRotatedValidator(SelectorOf(incoming)).CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), incoming, It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(rotated, trustedUsed: true));
        var controller = CreateController(service.Object, cookieHeader: $"{TrustedDeviceSettings.CookieName}={incoming}");

        Assert.IsType<OkObjectResult>(await controller.Login(new LoginDTO()));

        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}={rotated}", SetCookie(controller));
    }

    [Fact]
    public async Task Controller_Login_ReadsDevelopmentCookieName()
    {
        var incoming = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO { RequiresMfa = true }));
        var controller = CreateController(service.Object, scheme: "http", cookieHeader: $"{TrustedDeviceSettings.DevelopmentCookieName}={incoming}");

        await controller.Login(new LoginDTO());

        service.Verify(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), incoming, It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
        Assert.Equal(string.Empty, SetCookie(controller));
    }

    [Fact]
    public async Task Controller_Login_ClearsRejectedCookie()
    {
        var incoming = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO { RequiresMfa = true, ClearTrustedDeviceCookie = true }));
        var controller = CreateController(service.Object, cookieHeader: $"{TrustedDeviceSettings.CookieName}={incoming}");

        await controller.Login(new LoginDTO());

        var header = SetCookie(controller);
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}=;", header);
        Assert.Contains("expires=Thu, 01 Jan 1970", header, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", header, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Controller_TrustedDeviceEndpoints_ForwardCookie_AndClearIt()
    {
        var userId = Guid.NewGuid();
        var deviceId = Guid.NewGuid();
        var incoming = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var cookieHeader = $"{TrustedDeviceSettings.CookieName}={incoming}";
        var service = new Mock<IAuthService>();
        service.Setup(s => s.GetTrustedDevicesAsync(userId, incoming, It.IsAny<Guid?>()))
            .ReturnsAsync(ApiResponseDTO<TrustedDevicesListResponseDTO>.Success(new TrustedDevicesListResponseDTO()));
        service.Setup(s => s.RevokeTrustedDeviceAsync(userId, deviceId, It.IsAny<string?>(), incoming, It.IsAny<TrustedDeviceCookieMutation?>()))
            .Callback<Guid, Guid, string?, string?, TrustedDeviceCookieMutation?>((_, _, _, _, m) => m!.ClearCookie = true)
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));
        service.Setup(s => s.RevokeTrustedDeviceAsync(userId, It.Is<Guid>(g => g != deviceId), It.IsAny<string?>(), incoming, It.IsAny<TrustedDeviceCookieMutation?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(false));
        service.Setup(s => s.RevokeAllTrustedDevicesAsync(userId, It.IsAny<string?>(), incoming, It.IsAny<TrustedDeviceCookieMutation?>()))
            .Callback<Guid, string?, string?, TrustedDeviceCookieMutation?>((_, _, _, m) => m!.ClearCookie = true)
            .ReturnsAsync(ApiResponseDTO<int>.Success(2));

        var list = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await list.GetTrustedDevices());
        Assert.Equal(string.Empty, SetCookie(list));

        var revokeCurrent = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await revokeCurrent.RevokeTrustedDevice(deviceId));
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}=;", SetCookie(revokeCurrent));

        var revokeOther = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await revokeOther.RevokeTrustedDevice(Guid.NewGuid()));
        Assert.Equal(string.Empty, SetCookie(revokeOther));

        var revokeAll = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await revokeAll.RevokeAllTrustedDevices());
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}=;", SetCookie(revokeAll));
    }

    [Fact]
    public async Task Controller_RevokeUnknownDevice_Returns404()
    {
        var userId = Guid.NewGuid();
        var service = new Mock<IAuthService>();
        service.Setup(s => s.RevokeTrustedDeviceAsync(userId, It.IsAny<Guid>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<TrustedDeviceCookieMutation?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Failure("missing", AuthService.TrustedDeviceCodeNotFound));

        var controller = CreateController(service.Object, userId: userId);

        Assert.IsType<NotFoundObjectResult>(await controller.RevokeTrustedDevice(Guid.NewGuid()));
    }

    [Fact]
    public async Task Controller_TrustedDeviceEndpoints_RequireUserClaim()
    {
        var controller = CreateController(Mock.Of<IAuthService>());

        Assert.IsType<UnauthorizedObjectResult>(await controller.GetTrustedDevices());
        Assert.IsType<UnauthorizedObjectResult>(await controller.RevokeTrustedDevice(Guid.NewGuid()));
        Assert.IsType<UnauthorizedObjectResult>(await controller.RevokeAllTrustedDevices());
    }

    // ══ Edge persistence fix: EC-E01 .. EC-E09, EC-E14 (docs/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_PLAN.md) ══

    private const string WindowsEdge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    private const string LegacyWindowsEdge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19041";
    private const string EdgeSecChUa = "\"Microsoft Edge\";v=\"131\", \"Chromium\";v=\"131\", \"Not_A Brand\";v=\"24\"";
    private const string WindowsPlatform = "\"Windows\"";

    /// <summary>Moves the previous validator's grace window into the past, as if more than 60 s had elapsed.</summary>
    private async Task CloseGraceWindowAsync(string cookie)
    {
        var device = await _db.TrustedDevices.SingleAsync(d => d.Selector == SelectorOf(cookie));
        device.PreviousValidatorExpiresAt = DateTime.UtcNow.AddSeconds(-1);
        await _db.SaveChangesAsync();
    }

    /// <summary>Password step without the cookie (it was not sent), then MFA while the browser still holds it.</summary>
    private async Task<ApiResponseDTO<AuthResponseDTO>> RetrustWithExistingCookieAsync(AuthService auth, string existingCookie)
    {
        var login = await auth.LoginAsync(Credentials(), Ip, WindowsChrome, null);
        Assert.True(login.Data!.RequiresMfa);
        var id = login.Data.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        Assert.True((await auth.SendMfaEmailOtpAsync(id, token, Ip)).IsSuccess);
        return await auth.VerifyMfaOtpAsync(id, token, _queue.LastOtp, Ip, MfaMethods.Email, rememberDevice: true, existingCookie);
    }

    [Fact]
    public async Task ECE01_DroppedRotatedCookie_PreviousValidatorWithinGrace_IsAccepted_AndRotatesAgain()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var v1 = await TrustBrowserAsync(auth);
        var v2 = (await LoginWithCookieAsync(auth, v1)).Data!.IssuedTrustedDeviceCookieValue!;
        var afterFirst = await ReloadDeviceAsync(v1);
        Assert.NotNull(afterFirst.PreviousValidatorHash);
        Assert.InRange(afterFirst.PreviousValidatorExpiresAt!.Value, DateTime.UtcNow.AddSeconds(50), DateTime.UtcNow.AddSeconds(61));

        // Edge never stored the Set-Cookie carrying v2 and signs in again with v1
        var retry = await LoginWithCookieAsync(auth, v1);

        AssertBypassed(retry);
        var v3 = retry.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.NotEqual(v1, v3);
        Assert.NotEqual(v2, v3);
        var device = await ReloadDeviceAsync(v1);
        Assert.Null(device.RevokedAt);
        Assert.Equal(afterFirst.ValidatorHash, device.PreviousValidatorHash); // only the immediately preceding hash
        Assert.False(await _db.AuditLogs.AnyAsync(l => l.UserId == user.Id && l.ActionType == AuditActionType.BlockedAction));

        Assert.True(_trustedCache.TryGet(SelectorOf(v1), out var cached));
        Assert.Equal(device.ValidatorHash, cached.ValidatorHash);
        Assert.Equal(device.PreviousValidatorHash, cached.PreviousValidatorHash);
        Assert.NotNull(cached.PreviousValidatorExpiresAt);

        AssertBypassed(await LoginWithCookieAsync(auth, v3));
    }

    [Fact]
    public async Task ECE02_TwoTabsWithTheSameCookie_BothStayTrusted()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var shared = await TrustBrowserAsync(auth);

        var tabA = await LoginWithCookieAsync(auth, shared);
        var tabB = await LoginWithCookieAsync(auth, shared);

        AssertBypassed(tabA);
        AssertBypassed(tabB);
        // Tab A's cookie is now the previous validator and is still inside its own grace window
        AssertBypassed(await LoginWithCookieAsync(auth, tabA.Data!.IssuedTrustedDeviceCookieValue));
        Assert.Null((await ReloadDeviceAsync(shared)).RevokedAt);
    }

    [Fact]
    public async Task ECE03_ReplayAfterGraceWindow_RevokesDevice_ClearsCookie_AndAlerts()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var v1 = await TrustBrowserAsync(auth);
        var v2 = (await LoginWithCookieAsync(auth, v1)).Data!.IssuedTrustedDeviceCookieValue!;
        await CloseGraceWindowAsync(v1);

        AssertMfaRequired(await LoginWithCookieAsync(auth, v1), clearCookie: true);

        var device = await ReloadDeviceAsync(v1);
        Assert.Equal(TrustedDeviceRevokedReasons.TokenMismatch, device.RevokedReason);
        Assert.True(await _db.AuditLogs.AnyAsync(l =>
            l.UserId == user.Id && l.Description.Contains("authn_trusted_device_mismatch")));
        AssertMfaRequired(await LoginWithCookieAsync(auth, v2), clearCookie: true);
    }

    [Fact]
    public async Task ECE04_ForgedValidatorInsideGraceWindow_RevokesImmediately()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var v1 = await TrustBrowserAsync(auth);
        await LoginWithCookieAsync(auth, v1); // opens a grace window for v1
        var forged = TrustedDeviceTokenHelper.GenerateRotatedValidator(SelectorOf(v1)).CookieValue;

        AssertMfaRequired(await LoginWithCookieAsync(auth, forged), clearCookie: true);

        Assert.Equal(TrustedDeviceRevokedReasons.TokenMismatch, (await ReloadDeviceAsync(v1)).RevokedReason);
        AssertMfaRequired(await LoginWithCookieAsync(auth, v1), clearCookie: true);
    }

    [Fact]
    public async Task ECE05_PreviousValidatorInsideGraceFromAnotherOsOrEngine_RevokesForDeviceMismatch()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var v1 = await TrustBrowserAsync(auth);
        await LoginWithCookieAsync(auth, v1);

        AssertMfaRequired(await LoginWithCookieAsync(auth, v1, LinuxFirefox), clearCookie: true);

        Assert.Equal(TrustedDeviceRevokedReasons.DeviceMismatch, (await ReloadDeviceAsync(v1)).RevokedReason);
        Assert.True(await _db.AuditLogs.AnyAsync(l =>
            l.UserId == user.Id && l.Description.Contains("authn_trusted_device_context_mismatch")));
    }

    [Fact]
    public async Task GraceWindowDisabled_StoresNoPreviousValidator()
    {
        await SeedUserAsync();
        var auth = CreateAuthService(new TrustedDeviceSettings { RotationGraceWindowSeconds = 0 });
        var v1 = await TrustBrowserAsync(auth);

        AssertBypassed(await LoginWithCookieAsync(auth, v1));

        var device = await ReloadDeviceAsync(v1);
        Assert.Null(device.PreviousValidatorHash);
        Assert.Null(device.PreviousValidatorExpiresAt);
    }

    [Fact]
    public async Task ECE06_EdgeWithReducedUserAgent_AndClientHints_StaysTrusted()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth, WindowsEdge);
        var device = await ReloadDeviceAsync(cookie);
        Assert.Equal("Edge", device.Browser);
        Assert.Equal("Windows", device.OperatingSystem);

        // Site-compat / reduced User-Agent without "Edg/"; the Client Hints still name Edge on Windows
        var result = await auth.LoginAsync(Credentials(), Ip, WindowsChromeNewer, cookie, EdgeSecChUa, WindowsPlatform);

        AssertBypassed(result);
        Assert.Null((await ReloadDeviceAsync(cookie)).RevokedAt);
    }

    [Fact]
    public async Task ECE06_ClientHintsAtMfa_RecordEdge_EvenWithReducedUserAgent()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();

        var login = await auth.LoginAsync(Credentials(), Ip, WindowsChrome, null, EdgeSecChUa, WindowsPlatform);
        var id = login.Data!.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        Assert.True((await auth.SendMfaEmailOtpAsync(id, token, Ip)).IsSuccess);
        var verify = await auth.VerifyMfaOtpAsync(id, token, _queue.LastOtp, Ip, MfaMethods.Email, rememberDevice: true);

        var cookie = verify.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal("Edge", (await ReloadDeviceAsync(cookie)).Browser);
        AssertBypassed(await auth.LoginAsync(Credentials(), Ip, WindowsEdge, cookie));
    }

    [Fact]
    public async Task ECE07_LegacyEdgeUserAgentToken_MatchesEdgeBinding()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth, WindowsEdge);

        AssertBypassed(await LoginWithCookieAsync(auth, cookie, LegacyWindowsEdge));
    }

    [Fact]
    public async Task ECE09_SameBrowserRetrust_RenewsRowInPlace_WithoutEvictingOtherDevices()
    {
        var user = await SeedUserAsync();
        var now = DateTime.UtcNow;
        var others = Enumerable.Range(0, 4).Select(i =>
        {
            var token = TrustedDeviceTokenHelper.GenerateToken();
            return new TrustedDevice
            {
                UserId = user.Id,
                Selector = token.Selector,
                ValidatorHash = token.ValidatorHash,
                DeviceName = $"Other device {i}",
                CreatedAt = now.AddDays(-10),
                LastUsedAt = now.AddDays(-9 + i),
                ExpiresAt = now.AddDays(20)
            };
        }).ToList();
        _db.TrustedDevices.AddRange(others);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();
        var cookie = await TrustBrowserAsync(auth);
        var original = await ReloadDeviceAsync(cookie);
        Assert.Equal(5, await ActiveDeviceCountAsync(user.Id));

        var retrust = await RetrustWithExistingCookieAsync(auth, cookie);

        Assert.True(retrust.IsSuccess, retrust.Message);
        var renewedCookie = retrust.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal(SelectorOf(cookie), SelectorOf(renewedCookie));
        Assert.NotEqual(cookie, renewedCookie);
        Assert.Equal(5, await ActiveDeviceCountAsync(user.Id));
        Assert.Equal(5, await _db.TrustedDevices.CountAsync(d => d.UserId == user.Id));

        var renewed = await ReloadDeviceAsync(cookie);
        Assert.Equal(original.Id, renewed.Id);
        Assert.NotEqual(original.ValidatorHash, renewed.ValidatorHash);
        Assert.Null(renewed.PreviousValidatorHash);
        Assert.True(renewed.ExpiresAt >= original.ExpiresAt);
        Assert.True(await _db.AuditLogs.AnyAsync(l => l.Description.Contains("Trusted device renewed")));

        AssertBypassed(await LoginWithCookieAsync(auth, renewedCookie));
        AssertMfaRequired(await LoginWithCookieAsync(auth, cookie), clearCookie: true); // old validator, no grace
    }

    [Fact]
    public async Task ECE09_RetrustWithForgedOrForeignCookie_AddsANewRow_AndLeavesTheOtherDeviceAlone()
    {
        var user = await SeedUserAsync();
        await SeedUserAsync("TD-0002", "angela.reyes@speedex.test");
        var auth = CreateAuthService();
        var mine = await TrustBrowserAsync(auth);
        var foreign = await TrustBrowserAsync(auth, LinuxFirefox, "TD-0002");
        var forged = TrustedDeviceTokenHelper.GenerateRotatedValidator(SelectorOf(mine)).CookieValue;
        var mineBefore = await ReloadDeviceAsync(mine);

        var withForged = await RetrustWithExistingCookieAsync(auth, forged);
        var withForeign = await RetrustWithExistingCookieAsync(auth, foreign);

        // The forged token of this user is replaced; the foreign token stays in the jar next to the new one (EC-MA01)
        var forgedJar = JarSelectors(withForged.Data!.IssuedTrustedDeviceCookieValue!);
        var newSelector = Assert.Single(forgedJar);
        Assert.NotEqual(SelectorOf(mine), newSelector);
        var foreignJar = JarSelectors(withForeign.Data!.IssuedTrustedDeviceCookieValue!);
        Assert.Equal(2, foreignJar.Count);
        Assert.Equal(SelectorOf(foreign), foreignJar[0]);
        Assert.NotEqual(SelectorOf(foreign), foreignJar[1]);
        Assert.Equal(3, await ActiveDeviceCountAsync(user.Id));
        Assert.Equal(mineBefore.ValidatorHash, (await ReloadDeviceAsync(mine)).ValidatorHash);
        AssertBypassed(await LoginWithCookieAsync(auth, foreign, LinuxFirefox, "TD-0002"));
    }

    [Fact]
    public async Task ECE14_Diagnostics_LogReasonCodes_WithoutTokensOrHashes()
    {
        await SeedUserAsync();
        var logger = new CapturingLogger<AuthService>();
        var auth = CreateAuthService(logger: logger);
        var v1 = await TrustBrowserAsync(auth);
        var v2 = (await LoginWithCookieAsync(auth, v1)).Data!.IssuedTrustedDeviceCookieValue!;

        await LoginWithCookieAsync(auth, null);
        await LoginWithCookieAsync(auth, "garbage");
        await LoginWithCookieAsync(auth, TrustedDeviceTokenHelper.GenerateToken().CookieValue);
        var v3 = (await LoginWithCookieAsync(auth, v1)).Data!.IssuedTrustedDeviceCookieValue!;

        Assert.Contains(logger.Messages, m => m.Contains(AuthService.TrustedDeviceDiagnosticReasons.NoCookie));
        Assert.Contains(logger.Messages, m => m.Contains(AuthService.TrustedDeviceDiagnosticReasons.MalformedCookie));
        Assert.Contains(logger.Messages, m => m.Contains(AuthService.TrustedDeviceDiagnosticReasons.NotFound));
        Assert.Contains(logger.Messages, m => m.Contains(AuthService.TrustedDeviceDiagnosticReasons.GraceRetrySuccess));

        var device = await ReloadDeviceAsync(v1);
        var secrets = new[] { v1, v2, v3, v1[23..], v2[23..], v3[23..], SelectorOf(v1), device.ValidatorHash, device.PreviousValidatorHash! };
        Assert.DoesNotContain(logger.Messages, m => secrets.Any(m.Contains));
    }

    // ── EC-E08: no-store / Vary headers and Client Hints forwarding ──────────

    private static void AssertNoStoreHeaders(ControllerBase controller)
    {
        Assert.Equal("no-store, private", controller.Response.Headers.CacheControl.ToString());
        Assert.Equal("no-cache", controller.Response.Headers.Pragma.ToString());
        Assert.Contains("Cookie", controller.Response.Headers.Vary.ToString());
    }

    [Fact]
    public async Task ECE08_LoginAndVerify_SendNoStoreHeaders_OnSuccessAndFailure()
    {
        var cookie = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(cookie, trustedUsed: true));
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), "ok", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(IssuedResult(cookie));
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), "bad", It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Failure("wrong code", AuthService.MfaCodeInvalidCode));

        var login = CreateController(service.Object);
        Assert.IsType<OkObjectResult>(await login.Login(new LoginDTO()));
        AssertNoStoreHeaders(login);
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}={cookie}", SetCookie(login));

        var verify = CreateController(service.Object);
        Assert.IsType<OkObjectResult>(await verify.VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "ok", RememberDevice = true }));
        AssertNoStoreHeaders(verify);

        var failed = CreateController(service.Object);
        Assert.IsType<BadRequestObjectResult>(await failed.VerifyMfa(new MfaVerifyRequestDTO { ChallengeToken = "bad" }));
        AssertNoStoreHeaders(failed);
    }

    [Fact]
    public async Task ECE08_TrustedDeviceEndpoints_SendNoStoreHeaders()
    {
        var userId = Guid.NewGuid();
        var service = new Mock<IAuthService>();
        service.Setup(s => s.GetTrustedDevicesAsync(userId, It.IsAny<string?>(), It.IsAny<Guid?>()))
            .ReturnsAsync(ApiResponseDTO<TrustedDevicesListResponseDTO>.Success(new TrustedDevicesListResponseDTO()));
        service.Setup(s => s.RevokeTrustedDeviceAsync(userId, It.IsAny<Guid>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<TrustedDeviceCookieMutation?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(false));
        service.Setup(s => s.RevokeAllTrustedDevicesAsync(userId, It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<TrustedDeviceCookieMutation?>()))
            .ReturnsAsync(ApiResponseDTO<int>.Success(0));

        var list = CreateController(service.Object, userId: userId);
        await list.GetTrustedDevices();
        AssertNoStoreHeaders(list);

        var revoke = CreateController(service.Object, userId: userId);
        await revoke.RevokeTrustedDevice(Guid.NewGuid());
        AssertNoStoreHeaders(revoke);

        var revokeAll = CreateController(service.Object, userId: userId);
        await revokeAll.RevokeAllTrustedDevices();
        AssertNoStoreHeaders(revokeAll);
    }

    [Fact]
    public async Task Controller_Login_ForwardsClientHints_AndVerifyForwardsExistingCookie()
    {
        var incoming = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO { RequiresMfa = true }));
        service.Setup(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO { AccessToken = "a" }));
        var cookieHeader = $"{TrustedDeviceSettings.CookieName}={incoming}";

        var login = CreateController(service.Object, cookieHeader: cookieHeader);
        login.Request.Headers["Sec-CH-UA"] = EdgeSecChUa;
        login.Request.Headers["Sec-CH-UA-Platform"] = WindowsPlatform;
        await login.Login(new LoginDTO());

        var verify = CreateController(service.Object, cookieHeader: cookieHeader);
        await verify.VerifyMfa(new MfaVerifyRequestDTO { RememberDevice = true });

        service.Verify(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), incoming, EdgeSecChUa, WindowsPlatform), Times.Once);
        service.Verify(s => s.VerifyMfaOtpAsync(It.IsAny<Guid>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string>(), true, incoming), Times.Once);
    }

    // ══ Multi-account cookie jar: EC-MA01 .. EC-MA12 (docs/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_PLAN.md) ══

    private const string AccountA = "TD-0001";
    private const string AccountB = "TD-0002";

    private async Task<(User A, User B)> SeedTwoAccountsAsync() =>
        (await SeedUserAsync(AccountA), await SeedUserAsync(AccountB, "angela.reyes@speedex.test"));

    private static List<string> JarSelectors(string? jar) =>
        TrustedDeviceTokenHelper.ParseCookieJar(jar, TrustedDeviceSettings.MaxTokensPerBrowserLimit, out _)
            .Select(e => e.Selector)
            .ToList();

    /// <summary>What a browser holds after the response: a written value, nothing after a delete, otherwise the old jar.</summary>
    private static string? ApplySetCookie(string? jar, AuthResponseDTO? data) =>
        data is null ? jar
        : !string.IsNullOrEmpty(data.IssuedTrustedDeviceCookieValue) ? data.IssuedTrustedDeviceCookieValue
        : data.ClearTrustedDeviceCookie ? null
        : jar;

    private static string? ApplySetCookie(string? jar, TrustedDeviceCookieMutation mutation) =>
        !string.IsNullOrEmpty(mutation.UpdatedCookieValue) ? mutation.UpdatedCookieValue
        : mutation.ClearCookie ? null
        : jar;

    /// <summary>
    /// One browser: the password step with the jar, then MFA with "Trust this device" while sending the jar again
    /// (as the controller does), applying each Set-Cookie. Returns the browser's jar afterwards.
    /// </summary>
    private async Task<string> RememberOnBrowserAsync(AuthService auth, string? jar, string employeeNumber, string userAgent = WindowsChrome)
    {
        var login = await auth.LoginAsync(Credentials(employeeNumber), Ip, userAgent, jar);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);
        jar = ApplySetCookie(jar, login.Data);

        var id = login.Data.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        Assert.True((await auth.SendMfaEmailOtpAsync(id, token, Ip)).IsSuccess);
        var verify = await auth.VerifyMfaOtpAsync(id, token, _queue.LastOtp, Ip, MfaMethods.Email, rememberDevice: true, jar);
        Assert.True(verify.IsSuccess, verify.Message);
        return ApplySetCookie(jar, verify.Data)!;
    }

    /// <summary>EC-MA01 setup: Account A remembers the browser, then Account B remembers the same browser.</summary>
    private async Task<(string Jar, string SelectorA, string SelectorB)> BothAccountsRememberTheBrowserAsync(AuthService auth)
    {
        var jar = await RememberOnBrowserAsync(auth, null, AccountA);
        var selectorA = Assert.Single(JarSelectors(jar));
        jar = await RememberOnBrowserAsync(auth, jar, AccountB);

        var selectors = JarSelectors(jar);
        Assert.Equal(2, selectors.Count);
        Assert.Equal(selectorA, selectors[0]);
        return (jar, selectorA, selectors[1]);
    }

    [Fact]
    public async Task ECMA01_AccountARemembers_ThenAccountBRemembers_AccountAStillSkipsMfa_AndBKeepsItsToken()
    {
        var (a, _) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        var deviceA = await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA);

        var login = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA);

        AssertBypassed(login);
        var rotated = login.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal(new[] { selectorB, selectorA }, JarSelectors(rotated));                    // S_B.V_B1~S_A.V_A2
        Assert.Contains(jar.Split('~')[1], rotated);                                             // B's token untouched
        Assert.DoesNotContain(jar.Split('~')[0], rotated);                                       // A's validator rotated
        Assert.Equal(deviceA.ExpiresAt, login.Data.TrustedDeviceExpiresAt!.Value, TimeSpan.FromSeconds(1)); // JSON stays A's absolute expiry
        Assert.InRange(login.Data.IssuedTrustedDeviceCookieExpiresAt!.Value, DateTime.UtcNow.AddDays(30).AddMinutes(-1), DateTime.UtcNow.AddDays(30).AddMinutes(1));
        Assert.Equal(0, await _db.TrustedDevices.CountAsync(d => d.RevokedAt != null));
        Assert.Equal(1, await ActiveDeviceCountAsync(a.Id));
    }

    [Fact]
    public async Task ECMA02_AccountBLogsInRightAfterAccountA_AlsoSkipsMfa_AndAKeepsItsToken()
    {
        await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        jar = (await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA)).Data!.IssuedTrustedDeviceCookieValue!;

        var login = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountB);

        AssertBypassed(login);
        jar = login.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal(new[] { selectorA, selectorB }, JarSelectors(jar));                         // S_A.V_A2~S_B.V_B2

        // And the ping-pong of RC-1 is gone: each account keeps skipping MFA in turn
        for (var round = 0; round < 3; round++)
        {
            foreach (var account in new[] { AccountA, AccountB })
            {
                var next = await LoginWithCookieAsync(auth, jar, employeeNumber: account);
                AssertBypassed(next);
                jar = next.Data!.IssuedTrustedDeviceCookieValue!;
            }
        }

        Assert.Equal(0, await _db.TrustedDevices.CountAsync(d => d.RevokedAt != null));
    }

    private async Task<List<string>> SeedAccountsAsync(int count)
    {
        var accounts = new List<string>();
        for (var i = 0; i < count; i++)
        {
            var employeeNumber = $"TD-1{i:000}";
            await SeedUserAsync(employeeNumber, $"jar.user{i}@speedex.test");
            accounts.Add(employeeNumber);
        }

        return accounts;
    }

    [Fact]
    public async Task ECMA03_TenAccountsRememberTheSameBrowser_AllStayRemembered_Within692Bytes()
    {
        var accounts = await SeedAccountsAsync(10);
        var auth = CreateAuthService();
        string? jar = null;
        foreach (var account in accounts)
            jar = await RememberOnBrowserAsync(auth, jar, account);

        Assert.Equal(10, JarSelectors(jar).Count);
        Assert.Equal(692, TrustedDeviceSettings.CookieName.Length + jar!.Length);

        foreach (var account in accounts)
        {
            var login = await LoginWithCookieAsync(auth, jar, employeeNumber: account);
            AssertBypassed(login);
            jar = login.Data!.IssuedTrustedDeviceCookieValue!;
            Assert.Equal(10, JarSelectors(jar).Count);
            Assert.Equal(692, TrustedDeviceSettings.CookieName.Length + jar.Length);
        }
    }

    [Fact]
    public async Task ECMA04_EleventhAccount_EvictsTheLeastRecentlyUsedToken_AndTheNewestTenStay()
    {
        var accounts = await SeedAccountsAsync(11);
        var auth = CreateAuthService();
        string? jar = null;
        foreach (var account in accounts.Take(10))
            jar = await RememberOnBrowserAsync(auth, jar, account);
        var oldest = JarSelectors(jar)[0];

        jar = await RememberOnBrowserAsync(auth, jar, accounts[10]);

        var selectors = JarSelectors(jar);
        Assert.Equal(10, selectors.Count);
        Assert.DoesNotContain(oldest, selectors);
        Assert.Equal(692, TrustedDeviceSettings.CookieName.Length + jar.Length);

        // The evicted account verifies again; its jar-less row is not revoked and nobody else is disturbed
        var evicted = await LoginWithCookieAsync(auth, jar, employeeNumber: accounts[0]);
        AssertMfaRequired(evicted, clearCookie: false);
        Assert.Null((await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == oldest)).RevokedAt);
        AssertBypassed(await LoginWithCookieAsync(auth, jar, employeeNumber: accounts[1]));
        AssertBypassed(await LoginWithCookieAsync(auth, jar, employeeNumber: accounts[10]));
    }

    [Fact]
    public async Task ECMA05_LegacySingleTokenCookie_SkipsMfa_AndKeepsTheDeviceExpiryAsCookieExpiry()
    {
        await SeedUserAsync();
        var auth = CreateAuthService();
        var legacy = await TrustBrowserAsync(auth);
        Assert.DoesNotContain(TrustedDeviceTokenHelper.JarSeparator, legacy);

        var login = await LoginWithCookieAsync(auth, legacy);

        AssertBypassed(login);
        Assert.DoesNotContain(TrustedDeviceTokenHelper.JarSeparator, login.Data!.IssuedTrustedDeviceCookieValue!);
        Assert.Null(login.Data.IssuedTrustedDeviceCookieExpiresAt); // single token: the controller uses TrustedDeviceExpiresAt
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ECMA06_AccountARevokedRemotely_RequiresMfa_AndOnlyItsTokenLeavesTheJar(bool cacheWarm)
    {
        var (a, b) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        var deviceA = await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA);
        Assert.True((await auth.RevokeTrustedDeviceAsync(a.Id, deviceA.Id, Ip)).IsSuccess); // from another browser
        if (!cacheWarm)
        {
            _trustedCache.InvalidateUser(a.Id);
            _trustedCache.InvalidateUser(b.Id);
        }

        var login = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA);

        Assert.True(login.Data!.RequiresMfa);
        Assert.False(login.Data.TrustedDeviceUsed);
        Assert.False(login.Data.ClearTrustedDeviceCookie);
        Assert.Equal(jar.Split('~')[1], login.Data.IssuedTrustedDeviceCookieValue);   // only B's token is written back
        Assert.NotNull(login.Data.IssuedTrustedDeviceCookieExpiresAt);
        Assert.Null(login.Data.TrustedDeviceExpiresAt);

        AssertBypassed(await LoginWithCookieAsync(auth, login.Data.IssuedTrustedDeviceCookieValue, employeeNumber: AccountB));
        Assert.Null((await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorB)).RevokedAt);
    }

    [Fact]
    public async Task ECMA07_AccountBRemovesThisDevice_OnlyBsTokenLeavesTheCookie()
    {
        var (_, b) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, _, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        var deviceB = await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorB);
        var mutation = new TrustedDeviceCookieMutation();

        var result = await auth.RevokeTrustedDeviceAsync(b.Id, deviceB.Id, Ip, jar, mutation);

        Assert.True(result.IsSuccess, result.Message);
        Assert.True(result.Data);
        Assert.False(mutation.ClearCookie);
        Assert.Equal(jar.Split('~')[0], mutation.UpdatedCookieValue);
        Assert.InRange(mutation.ExpiresAtUtc!.Value, DateTime.UtcNow.AddDays(30).AddMinutes(-1), DateTime.UtcNow.AddDays(30).AddMinutes(1));
        AssertBypassed(await LoginWithCookieAsync(auth, ApplySetCookie(jar, mutation), employeeNumber: AccountA));
    }

    [Fact]
    public async Task ECMA07_AccountBRevokesAll_OnlyBsTokensLeaveTheCookie_AndAnEmptyJarIsDeleted()
    {
        var (a, b) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, _, _) = await BothAccountsRememberTheBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox, AccountB); // another browser of B, not in this jar

        var mutation = new TrustedDeviceCookieMutation();
        var result = await auth.RevokeAllTrustedDevicesAsync(b.Id, Ip, jar, mutation);

        Assert.Equal(2, result.Data);
        Assert.False(mutation.ClearCookie);
        Assert.Equal(jar.Split('~')[0], mutation.UpdatedCookieValue);
        var loginA = await LoginWithCookieAsync(auth, ApplySetCookie(jar, mutation), employeeNumber: AccountA);
        AssertBypassed(loginA);
        var remaining = loginA.Data!.IssuedTrustedDeviceCookieValue;

        // B holds no token here any more: revoke-all leaves A's token alone
        var untouched = new TrustedDeviceCookieMutation();
        await auth.RevokeAllTrustedDevicesAsync(b.Id, Ip, remaining, untouched);
        Assert.False(untouched.HasMutation);

        // A revokes all: the jar is now empty and the cookie is deleted
        var cleared = new TrustedDeviceCookieMutation();
        Assert.Equal(1, (await auth.RevokeAllTrustedDevicesAsync(a.Id, Ip, remaining, cleared)).Data);
        Assert.True(cleared.ClearCookie);
        Assert.Null(cleared.UpdatedCookieValue);
    }

    [Fact]
    public async Task ECMA07_Controller_RevokeEndpoints_WriteTheRemainingJar_InsteadOfDeletingTheCookie()
    {
        var userId = Guid.NewGuid();
        var other = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var mine = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        var jar = $"{other}~{mine}";
        var cookieHeader = $"{TrustedDeviceSettings.CookieName}={jar}";
        var service = new Mock<IAuthService>();
        service.Setup(s => s.RevokeTrustedDeviceAsync(userId, It.IsAny<Guid>(), It.IsAny<string?>(), jar, It.IsAny<TrustedDeviceCookieMutation?>()))
            .Callback<Guid, Guid, string?, string?, TrustedDeviceCookieMutation?>((_, _, _, _, m) =>
            {
                m!.UpdatedCookieValue = other;
                m.ExpiresAtUtc = DateTime.UtcNow.AddDays(30);
            })
            .ReturnsAsync(ApiResponseDTO<bool>.Success(true));
        service.Setup(s => s.RevokeAllTrustedDevicesAsync(userId, It.IsAny<string?>(), jar, It.IsAny<TrustedDeviceCookieMutation?>()))
            .Callback<Guid, string?, string?, TrustedDeviceCookieMutation?>((_, _, _, m) =>
            {
                m!.UpdatedCookieValue = other;
                m.ExpiresAtUtc = DateTime.UtcNow.AddDays(30);
            })
            .ReturnsAsync(ApiResponseDTO<int>.Success(1));

        var revoke = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await revoke.RevokeTrustedDevice(Guid.NewGuid()));
        var revokeAll = CreateController(service.Object, cookieHeader: cookieHeader, userId: userId);
        Assert.IsType<OkObjectResult>(await revokeAll.RevokeAllTrustedDevices());

        foreach (var controller in new[] { revoke, revokeAll })
        {
            var header = SetCookie(controller);
            Assert.StartsWith($"{TrustedDeviceSettings.CookieName}={other};", header);
            Assert.DoesNotContain("1970", header);
            Assert.Contains("httponly", header, StringComparison.OrdinalIgnoreCase);
            Assert.Contains("max-age=", header, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task ECMA07_Controller_Login_WritesSharedJar_WithItsOwnExpiry()
    {
        var jar = $"{TrustedDeviceTokenHelper.GenerateToken().CookieValue}~{TrustedDeviceTokenHelper.GenerateToken().CookieValue}";
        var service = new Mock<IAuthService>();
        service.Setup(s => s.LoginAsync(It.IsAny<LoginDTO>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO
            {
                RequiresMfa = true,
                IssuedTrustedDeviceCookieValue = jar,
                IssuedTrustedDeviceCookieExpiresAt = DateTime.UtcNow.AddDays(30)
            }));
        var controller = CreateController(service.Object);

        await controller.Login(new LoginDTO());

        var header = SetCookie(controller);
        Assert.StartsWith($"{TrustedDeviceSettings.CookieName}={jar};", header); // '~' needs no percent-encoding
        Assert.Contains("max-age=", header, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task ECMA08_BothAccountsSeeThisDevice_OnTheirOwnRow()
    {
        var (a, b) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        await TrustBrowserAsync(auth, LinuxFirefox, AccountA);

        var listA = (await auth.GetTrustedDevicesAsync(a.Id, jar)).Data!.Devices;
        var listB = (await auth.GetTrustedDevicesAsync(b.Id, jar)).Data!.Devices;

        Assert.Equal(2, listA.Count);
        var currentA = Assert.Single(listA, d => d.IsCurrentDevice);
        Assert.Equal((await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA)).Id, currentA.Id);
        var currentB = Assert.Single(listB, d => d.IsCurrentDevice);
        Assert.Equal((await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorB)).Id, currentB.Id);
        Assert.DoesNotContain(selectorA, JsonSerializer.Serialize(listA));
    }

    [Fact]
    public async Task ECMA09_AccountARetrustsAfterMfa_RenewsItsRowInPlace_AndKeepsB()
    {
        var (a, _) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);
        var original = await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA);

        // The password step went without the cookie; MFA then carries the shared jar
        var retrust = await RetrustWithExistingCookieAsync(auth, jar);

        Assert.True(retrust.IsSuccess, retrust.Message);
        var renewedJar = retrust.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal(new[] { selectorB, selectorA }, JarSelectors(renewedJar));
        Assert.Contains(jar.Split('~')[1], renewedJar);
        Assert.Equal(1, await _db.TrustedDevices.CountAsync(d => d.UserId == a.Id));
        var renewed = await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA);
        Assert.Equal(original.Id, renewed.Id);
        Assert.NotEqual(original.ValidatorHash, renewed.ValidatorHash);
        Assert.NotNull(retrust.Data.IssuedTrustedDeviceCookieExpiresAt);

        AssertBypassed(await LoginWithCookieAsync(auth, renewedJar, employeeNumber: AccountA));
        AssertBypassed(await LoginWithCookieAsync(auth, renewedJar, employeeNumber: AccountB));
    }

    [Fact]
    public async Task ECMA10_TwoTabsOfAccountA_WithASharedJar_BothSkipMfa_AndNobodyIsRevoked()
    {
        await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, _, _) = await BothAccountsRememberTheBrowserAsync(auth);

        var tab1 = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA);
        var tab2 = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA); // rotation grace window

        AssertBypassed(tab1);
        AssertBypassed(tab2);
        Assert.Equal(0, await _db.TrustedDevices.CountAsync(d => d.RevokedAt != null));
        AssertBypassed(await LoginWithCookieAsync(auth, tab1.Data!.IssuedTrustedDeviceCookieValue, employeeNumber: AccountB));
        AssertBypassed(await LoginWithCookieAsync(auth, tab2.Data!.IssuedTrustedDeviceCookieValue, employeeNumber: AccountA));
    }

    [Fact]
    public async Task ECMA11_MalformedSegmentNextToAValidToken_StillWorks_AndIsCleanedOut()
    {
        await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var tokenB = await TrustBrowserAsync(auth, employeeNumber: AccountB);
        var jar = $"bad~{tokenB}";

        // Account B: the valid token still skips MFA, and the rewritten jar drops the junk
        var loginB = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountB);
        AssertBypassed(loginB);
        Assert.Equal(TrustedDeviceTokenHelper.CookieValueLength, loginB.Data!.IssuedTrustedDeviceCookieValue!.Length);
        Assert.Equal(new[] { SelectorOf(tokenB) }, JarSelectors(loginB.Data.IssuedTrustedDeviceCookieValue));

        // Account A on the same jar: verification required, B's token is written back without the junk
        var cleanB = loginB.Data.IssuedTrustedDeviceCookieValue!;
        var loginA = await LoginWithCookieAsync(auth, $"bad~{cleanB}~", employeeNumber: AccountA);
        Assert.True(loginA.Data!.RequiresMfa);
        Assert.False(loginA.Data.ClearTrustedDeviceCookie);
        Assert.Equal(cleanB, loginA.Data.IssuedTrustedDeviceCookieValue);

        // An unchanged jar of other accounts' live tokens produces no Set-Cookie at all
        AssertMfaRequired(await LoginWithCookieAsync(auth, cleanB, employeeNumber: AccountA), clearCookie: false);
    }

    [Fact]
    public async Task ECMA12_AccountAsAbsoluteExpiryPasses_AIsPrunedAndPrompted_WhileBStaysTrusted_AndAIsNotExtended()
    {
        var (a, b) = await SeedTwoAccountsAsync();
        var auth = CreateAuthService();
        var (jar, selectorA, selectorB) = await BothAccountsRememberTheBrowserAsync(auth);

        // B keeps signing in on this browser; that never extends A's absolute window (EC-04)
        jar = (await LoginWithCookieAsync(auth, jar, employeeNumber: AccountB)).Data!.IssuedTrustedDeviceCookieValue!;
        var deviceA = await _db.TrustedDevices.SingleAsync(d => d.Selector == selectorA);
        var expiredAt = DateTime.UtcNow.AddMinutes(-1);
        deviceA.ExpiresAt = expiredAt;
        await _db.SaveChangesAsync();
        _trustedCache.InvalidateUser(a.Id);

        jar = (await LoginWithCookieAsync(auth, jar, employeeNumber: AccountB)).Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Equal(expiredAt, (await _db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == selectorA)).ExpiresAt, TimeSpan.FromMilliseconds(1));

        var loginA = await LoginWithCookieAsync(auth, jar, employeeNumber: AccountA);
        Assert.True(loginA.Data!.RequiresMfa);
        Assert.False(loginA.Data.ClearTrustedDeviceCookie);
        Assert.Equal(new[] { selectorB }, JarSelectors(loginA.Data.IssuedTrustedDeviceCookieValue));

        AssertBypassed(await LoginWithCookieAsync(auth, loginA.Data.IssuedTrustedDeviceCookieValue, employeeNumber: AccountB));
        Assert.Equal(1, await ActiveDeviceCountAsync(b.Id));
    }

    /// <summary>Collects formatted log messages so tests can assert reason codes and the absence of secrets.</summary>
    private sealed class CapturingLogger<T> : ILogger<T>
    {
        private readonly List<string> _messages = new();

        public IReadOnlyList<string> Messages
        {
            get { lock (_messages) return _messages.ToList(); }
        }

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            lock (_messages) _messages.Add(formatter(state, exception));
        }
    }
}
