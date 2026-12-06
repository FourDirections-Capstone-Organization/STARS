using System.Security.Claims;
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
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Self-service authenticator app enrollment (status / setup / confirm / disable) and the Manager
/// lost-phone reset: Phase 4 of docs/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md (EC-8, EC-10).
/// </summary>
public class TotpEnrollmentTests : IDisposable
{
    private const string Password = "Password123!";
    private const string UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";
    private const string EmployeeNumber = "TOTP-ENR-01";
    private const string Email = "kristian.mendoza@speedex.test";

    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly MemorySessionStateCache _sessionCache;
    private readonly CapturingEmailQueue _queue = new();
    private readonly TotpSecretProtector _protector = new("totp-enrollment-tests-master-key-0123456789abcdef");
    private readonly Mock<IAuditLogService> _audit = new();
    private readonly AppDbContext _db;

    public TotpEnrollmentTests()
    {
        _mfaCache = new MemoryMfaChallengeCache(_memoryCache);
        _sessionCache = new MemorySessionStateCache(_memoryCache);
        _db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(_dbName).Options);
    }

    public void Dispose()
    {
        _db.Dispose();
        _memoryCache.Dispose();
    }

    private AuthService CreateAuthService(MfaSettings? settings = null) => new(
        _db,
        Options.Create(new JwtSettings
        {
            SecretKey = "totp-enrollment-tests-jwt-secret-key-1234567890",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        }),
        Mock.Of<IEmailService>(),
        _audit.Object,
        NullLogger<AuthService>.Instance,
        sessionStateCache: _sessionCache,
        mfaChallengeCache: _mfaCache,
        emailQueue: _queue,
        mfaSettings: Options.Create(settings ?? new MfaSettings()),
        totpSecretProtector: _protector);

    private async Task<User> SeedUserAsync(string employeeNumber = EmployeeNumber, UserRole role = UserRole.Coordinator)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = employeeNumber == EmployeeNumber ? Email : $"{employeeNumber.ToLowerInvariant()}@speedex.test",
            Username = employeeNumber.ToLowerInvariant(),
            FirstName = "Kristian",
            LastName = "Mendoza",
            Role = role,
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

    private async Task<(User User, byte[] Secret)> SeedEnrolledUserAsync()
    {
        var user = await SeedUserAsync();
        var secret = MfaTestHelper.EnrollTotp(user, _protector);
        await _db.SaveChangesAsync();
        return (user, secret);
    }

    /// <summary>Runs setup + confirm and returns the plaintext secret the "phone" now holds.</summary>
    private static async Task<byte[]> EnrollThroughApiAsync(AuthService auth, Guid userId)
    {
        var setup = await auth.BeginTotpSetupAsync(userId, Password);
        Assert.True(setup.IsSuccess, setup.Message);
        var secret = TotpHelper.FromBase32(setup.Data!.ManualEntryKey);

        var confirm = await auth.ConfirmTotpSetupAsync(userId, MfaTestHelper.CurrentTotp(secret));
        Assert.True(confirm.IsSuccess, confirm.Message);
        return secret;
    }

    private static async Task<AuthResponseDTO> LoginAsync(AuthService auth)
    {
        var login = await auth.LoginAsync(new LoginDTO { Identifier = EmployeeNumber, Password = Password }, "203.0.113.5", UserAgent);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);
        return login.Data;
    }

    private async Task<User> ReloadAsync(Guid userId)
    {
        _db.ChangeTracker.Clear();
        return await _db.Users.AsNoTracking().SingleAsync(u => u.Id == userId);
    }

    // ---- status ----

    [Fact]
    public async Task Status_NotEnrolled_ReportsDisabledWithIssuer()
    {
        var user = await SeedUserAsync();

        var result = await CreateAuthService().GetTotpStatusAsync(user.Id);

        Assert.True(result.IsSuccess);
        Assert.False(result.Data!.IsEnabled);
        Assert.Null(result.Data.EnrolledAt);
        Assert.Equal("Speedex STARS", result.Data.Issuer);
    }

    [Fact]
    public async Task Status_Enrolled_ReportsEnabledWithEnrollmentDate()
    {
        var (user, _) = await SeedEnrolledUserAsync();

        var result = await CreateAuthService().GetTotpStatusAsync(user.Id);

        Assert.True(result.Data!.IsEnabled);
        Assert.NotNull(result.Data.EnrolledAt);
    }

    [Fact]
    public async Task Status_DeactivatedOrUnknownUser_NotFound()
    {
        var user = await SeedUserAsync();
        user.IsDeactivated = true;
        user.IsActive = false;
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();

        Assert.Equal(AuthService.TotpCodeUserNotFound, (await auth.GetTotpStatusAsync(user.Id)).Code);
        Assert.Equal(AuthService.TotpCodeUserNotFound, (await auth.GetTotpStatusAsync(Guid.NewGuid())).Code);
    }

    // ---- setup ----

    [Fact]
    public async Task Setup_WrongPassword_RejectedAndStoresNothing()
    {
        var user = await SeedUserAsync();

        var result = await CreateAuthService().BeginTotpSetupAsync(user.Id, "WrongPassword1!");

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.TotpCodeInvalidPassword, result.Code);
        Assert.Null((await ReloadAsync(user.Id)).TotpPendingSecretEncrypted);
    }

    [Fact]
    public async Task Setup_ValidPassword_StoresEncryptedPendingSecretAndReturnsProvisioningData()
    {
        var user = await SeedUserAsync();

        var result = await CreateAuthService().BeginTotpSetupAsync(user.Id, Password);

        Assert.True(result.IsSuccess, result.Message);
        var data = result.Data!;
        Assert.Equal(32, data.ManualEntryKey.Length); // 160-bit secret, unpadded Base32
        Assert.Matches("^[A-Z2-7]{32}$", data.ManualEntryKey);
        Assert.Equal("Speedex STARS", data.Issuer);
        Assert.Equal(Email, data.AccountName);
        Assert.Equal(("SHA1", 6, 30), (data.Algorithm, data.Digits, data.PeriodSeconds));
        Assert.Equal(
            $"otpauth://totp/Speedex%20STARS:{Uri.EscapeDataString(Email)}?secret={data.ManualEntryKey}&issuer=Speedex%20STARS&algorithm=SHA1&digits=6&period=30",
            data.OtpauthUri);

        // SEC-06: stored encrypted (never plaintext), bound to this user, and not yet active
        var stored = await ReloadAsync(user.Id);
        Assert.False(stored.IsTotpEnabled);
        Assert.Null(stored.TotpSecretEncrypted);
        Assert.StartsWith(TotpSecretProtector.PayloadPrefix, stored.TotpPendingSecretEncrypted);
        Assert.DoesNotContain(data.ManualEntryKey, stored.TotpPendingSecretEncrypted);
        Assert.Equal(TotpHelper.FromBase32(data.ManualEntryKey), _protector.Unprotect(user.Id, stored.TotpPendingSecretEncrypted!));

        _audit.Verify(a => a.StageLog(user.Id, AuditActionType.Update, "User", user.Id, It.IsAny<string?>(),
            It.Is<string>(d => d.Contains("setup started") && !d.Contains(data.ManualEntryKey)),
            It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task Setup_EachCallGeneratesAFreshSecret()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var first = await auth.BeginTotpSetupAsync(user.Id, Password);
        var second = await auth.BeginTotpSetupAsync(user.Id, Password);

        Assert.NotEqual(first.Data!.ManualEntryKey, second.Data!.ManualEntryKey);
        // Only the latest secret can be confirmed
        var stale = await auth.ConfirmTotpSetupAsync(user.Id, MfaTestHelper.CurrentTotp(TotpHelper.FromBase32(first.Data.ManualEntryKey)));
        Assert.Equal(AuthService.MfaCodeInvalidCode, stale.Code);
    }

    // ---- EC-8: abandoned setup ----

    [Fact]
    public async Task AbandonedSetup_DoesNotEnableTotp_SignInStillOffersEmailOnly()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        Assert.True((await auth.BeginTotpSetupAsync(user.Id, Password)).IsSuccess);

        var login = await LoginAsync(auth);

        Assert.Equal(new[] { MfaMethods.Email }, login.AvailableMfaMethods);
        var verify = await MfaTestHelper.LoginSendEmailAndVerifyAsync(auth, _queue,
            new LoginDTO { Identifier = EmployeeNumber, Password = Password }, "203.0.113.5", UserAgent);
        Assert.True(verify.IsSuccess, verify.Message);
    }

    // ---- confirm ----

    [Fact]
    public async Task Confirm_WithoutSetup_Rejected()
    {
        var user = await SeedUserAsync();

        var result = await CreateAuthService().ConfirmTotpSetupAsync(user.Id, "123456");

        Assert.Equal(AuthService.TotpCodeSetupNotStarted, result.Code);
    }

    [Fact]
    public async Task Confirm_MalformedCode_RejectedAsInvalidRequest()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        await auth.BeginTotpSetupAsync(user.Id, Password);

        Assert.Equal(AuthService.MfaCodeInvalidRequest, (await auth.ConfirmTotpSetupAsync(user.Id, "12ab56")).Code);
        Assert.Equal(AuthService.MfaCodeInvalidRequest, (await auth.ConfirmTotpSetupAsync(user.Id, "")).Code);
    }

    [Fact]
    public async Task Confirm_WrongCode_KeepsTotpDisabledAndDoesNotCountTowardLockout()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var setup = await auth.BeginTotpSetupAsync(user.Id, Password);
        var secret = TotpHelper.FromBase32(setup.Data!.ManualEntryKey);
        var wrong = MfaTestHelper.CurrentTotp(secret, stepOffset: 5);

        for (var i = 0; i < 6; i++)
        {
            var result = await auth.ConfirmTotpSetupAsync(user.Id, wrong);
            Assert.Equal(AuthService.MfaCodeInvalidCode, result.Code);
        }

        var stored = await ReloadAsync(user.Id);
        Assert.False(stored.IsTotpEnabled);
        Assert.NotNull(stored.TotpPendingSecretEncrypted); // user can still finish setup
        Assert.Equal(0, stored.MfaConsecutiveFailedAttempts);
        Assert.Null(stored.MfaLockedUntil);
    }

    [Fact]
    public async Task Confirm_ValidCode_ActivatesPromotesSecretAndAudits()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var secret = await EnrollThroughApiAsync(auth, user.Id);

        var stored = await ReloadAsync(user.Id);
        Assert.True(stored.IsTotpEnabled);
        Assert.NotNull(stored.TotpEnrolledAt);
        Assert.Null(stored.TotpPendingSecretEncrypted);
        Assert.Equal(secret, _protector.Unprotect(user.Id, stored.TotpSecretEncrypted!));
        Assert.NotNull(stored.TotpLastUsedTimeStep);
        Assert.True(stored.TotpLastUsedTimeStep >= TotpHelper.GetTimeStep(DateTime.UtcNow) - 1);

        var status = await auth.GetTotpStatusAsync(user.Id);
        Assert.True(status.Data!.IsEnabled);

        _audit.Verify(a => a.StageLog(user.Id, AuditActionType.Update, "User", user.Id, It.IsAny<string?>(),
            It.Is<string>(d => d.Contains("Authenticator app enabled")),
            It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task Confirm_ThenSignIn_OffersTotp_RejectsReplayOfConfirmCode_AcceptsNextCode()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var setup = await auth.BeginTotpSetupAsync(user.Id, Password);
        var secret = TotpHelper.FromBase32(setup.Data!.ManualEntryKey);
        var confirmCode = MfaTestHelper.CurrentTotp(secret);
        Assert.True((await auth.ConfirmTotpSetupAsync(user.Id, confirmCode)).IsSuccess);

        var login = await LoginAsync(auth);
        Assert.Equal(new[] { MfaMethods.Totp, MfaMethods.Email }, login.AvailableMfaMethods);

        // RFC 6238 §5.2: the code spent on confirmation cannot be reused to sign in
        var replay = await auth.VerifyMfaOtpAsync(login.MfaChallengeId!.Value, login.MfaChallengeToken!, confirmCode, null, MfaMethods.Totp);
        Assert.Equal(AuthService.MfaCodeTotpAlreadyUsed, replay.Code);

        var next = await auth.VerifyMfaOtpAsync(login.MfaChallengeId.Value, login.MfaChallengeToken!,
            MfaTestHelper.CurrentTotp(secret, stepOffset: 1), null, MfaMethods.Totp);
        Assert.True(next.IsSuccess, next.Message);
    }

    [Fact]
    public async Task Confirm_RefreshesCachedPendingChallenge_SoTotpWorksWithoutSigningInAgain()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var login = await LoginAsync(auth);
        Assert.False(_mfaCache.Get(login.MfaChallengeId!.Value)!.TotpEnabled);

        var secret = await EnrollThroughApiAsync(auth, user.Id);

        var verify = await auth.VerifyMfaOtpAsync(login.MfaChallengeId.Value, login.MfaChallengeToken!,
            MfaTestHelper.CurrentTotp(secret, stepOffset: 1), null, MfaMethods.Totp);
        Assert.True(verify.IsSuccess, verify.Message);
    }

    [Fact]
    public async Task ReSetup_WhileEnrolled_KeepsOldSecretActiveUntilNewOneIsConfirmed()
    {
        var (user, oldSecret) = await SeedEnrolledUserAsync();
        var auth = CreateAuthService();

        var setup = await auth.BeginTotpSetupAsync(user.Id, Password);
        var stored = await ReloadAsync(user.Id);
        Assert.True(stored.IsTotpEnabled);
        Assert.Equal(oldSecret, _protector.Unprotect(user.Id, stored.TotpSecretEncrypted!));

        var newSecret = TotpHelper.FromBase32(setup.Data!.ManualEntryKey);
        Assert.True((await auth.ConfirmTotpSetupAsync(user.Id, MfaTestHelper.CurrentTotp(newSecret))).IsSuccess);

        stored = await ReloadAsync(user.Id);
        Assert.Equal(newSecret, _protector.Unprotect(user.Id, stored.TotpSecretEncrypted!));
        _audit.Verify(a => a.StageLog(user.Id, AuditActionType.Update, "User", user.Id, It.IsAny<string?>(),
            It.Is<string>(d => d.Contains("Authenticator app replaced")),
            It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task PasswordChange_DiscardsUnconfirmedSetup()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var setup = await auth.BeginTotpSetupAsync(user.Id, Password);

        var change = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO { CurrentPassword = Password, NewPassword = "NewPassword456!" });
        Assert.True(change.IsSuccess, change.Message);

        var confirm = await auth.ConfirmTotpSetupAsync(user.Id, MfaTestHelper.CurrentTotp(TotpHelper.FromBase32(setup.Data!.ManualEntryKey)));
        Assert.Equal(AuthService.TotpCodeSetupNotStarted, confirm.Code);
    }

    // ---- disable ----

    [Fact]
    public async Task Disable_WrongPassword_RejectedAndStaysEnabled()
    {
        var (user, secret) = await SeedEnrolledUserAsync();

        var result = await CreateAuthService().DisableTotpAsync(user.Id, "WrongPassword1!", MfaTestHelper.CurrentTotp(secret));

        Assert.Equal(AuthService.TotpCodeInvalidPassword, result.Code);
        Assert.True((await ReloadAsync(user.Id)).IsTotpEnabled);
    }

    [Fact]
    public async Task Disable_MissingCode_RejectedAndStaysEnabled()
    {
        var (user, _) = await SeedEnrolledUserAsync();

        var result = await CreateAuthService().DisableTotpAsync(user.Id, Password, null);

        Assert.Equal(AuthService.MfaCodeInvalidRequest, result.Code);
        Assert.True((await ReloadAsync(user.Id)).IsTotpEnabled);
    }

    [Fact]
    public async Task Disable_NotEnrolled_Rejected()
    {
        var user = await SeedUserAsync();

        var result = await CreateAuthService().DisableTotpAsync(user.Id, Password, "123456");

        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, result.Code);
    }

    [Fact]
    public async Task Disable_ValidPasswordAndCode_ClearsEnrollment_SignInOffersEmailOnly()
    {
        var (user, secret) = await SeedEnrolledUserAsync();
        var auth = CreateAuthService();

        var result = await auth.DisableTotpAsync(user.Id, Password, MfaTestHelper.CurrentTotp(secret));

        Assert.True(result.IsSuccess, result.Message);
        Assert.False(result.Data!.IsEnabled);
        var stored = await ReloadAsync(user.Id);
        Assert.False(stored.IsTotpEnabled);
        Assert.Null(stored.TotpSecretEncrypted);
        Assert.Null(stored.TotpPendingSecretEncrypted);
        Assert.Null(stored.TotpEnrolledAt);
        Assert.Null(stored.TotpLastUsedTimeStep);

        var login = await LoginAsync(auth);
        Assert.Equal(new[] { MfaMethods.Email }, login.AvailableMfaMethods);
    }

    [Fact]
    public async Task Disable_ReplayedCode_Rejected()
    {
        var (user, secret) = await SeedEnrolledUserAsync();
        var auth = CreateAuthService();
        var code = MfaTestHelper.CurrentTotp(secret);
        var login = await LoginAsync(auth);
        Assert.True((await auth.VerifyMfaOtpAsync(login.MfaChallengeId!.Value, login.MfaChallengeToken!, code, null, MfaMethods.Totp)).IsSuccess);

        var result = await auth.DisableTotpAsync(user.Id, Password, code);

        Assert.Equal(AuthService.MfaCodeTotpAlreadyUsed, result.Code);
        Assert.True((await ReloadAsync(user.Id)).IsTotpEnabled);
    }

    [Fact]
    public async Task Disable_WrongCodes_ShareSignInFailureCounterAndLockOut()
    {
        var (user, secret) = await SeedEnrolledUserAsync();
        var auth = CreateAuthService();
        var wrong = MfaTestHelper.CurrentTotp(secret, stepOffset: 5);

        for (var i = 1; i < 5; i++)
        {
            var failed = await auth.DisableTotpAsync(user.Id, Password, wrong);
            Assert.Equal(AuthService.MfaCodeInvalidCode, failed.Code);
            Assert.Equal(5 - i, failed.RemainingAttempts);
        }

        var locked = await auth.DisableTotpAsync(user.Id, Password, wrong);
        Assert.Equal(AuthService.MfaCodeLocked, locked.Code);

        // Locked: even the correct code is refused, and sign-in verification is locked too
        var correct = await auth.DisableTotpAsync(user.Id, Password, MfaTestHelper.CurrentTotp(secret));
        Assert.Equal(AuthService.MfaCodeLocked, correct.Code);
        var stored = await ReloadAsync(user.Id);
        Assert.True(stored.IsTotpEnabled);
        Assert.True(stored.MfaLockedUntil > DateTime.UtcNow);
    }

    // ---- EC-10: Manager lost-phone reset ----

    [Fact]
    public async Task AdminReset_ClearsEnrollmentCancelsPendingChallengesAndAuditsActor()
    {
        var (user, _) = await SeedEnrolledUserAsync();
        var manager = await SeedUserAsync("MGR-0001", UserRole.Manager);
        var auth = CreateAuthService();
        var login = await LoginAsync(auth);

        var result = await auth.AdminResetUserTotpAsync(user.Id, manager.Id, "198.51.100.7");

        Assert.True(result.IsSuccess, result.Message);
        var stored = await ReloadAsync(user.Id);
        Assert.False(stored.IsTotpEnabled);
        Assert.Null(stored.TotpSecretEncrypted);
        Assert.Null(stored.TotpLastUsedTimeStep);
        Assert.Equal(MfaChallengeStatus.Cancelled,
            (await _db.MfaChallenges.AsNoTracking().SingleAsync(c => c.Id == login.MfaChallengeId)).Status);

        _audit.Verify(a => a.StageLog(manager.Id, AuditActionType.Update, "User", user.Id, "198.51.100.7",
            It.Is<string>(d => d.Contains("Authenticator app reset")),
            "UserManagement", It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);

        // The user signs in again with email only
        var next = await LoginAsync(auth);
        Assert.Equal(new[] { MfaMethods.Email }, next.AvailableMfaMethods);
    }

    [Fact]
    public async Task AdminReset_RejectsSelfUnknownAndNotEnrolledUsers()
    {
        var manager = await SeedUserAsync("MGR-0001", UserRole.Manager);
        var notEnrolled = await SeedUserAsync();
        var auth = CreateAuthService();

        Assert.Equal(AuthService.MfaCodeInvalidRequest, (await auth.AdminResetUserTotpAsync(manager.Id, manager.Id)).Code);
        Assert.Equal(AuthService.TotpCodeUserNotFound, (await auth.AdminResetUserTotpAsync(Guid.NewGuid(), manager.Id)).Code);
        Assert.Equal(AuthService.MfaCodeTotpNotEnabled, (await auth.AdminResetUserTotpAsync(notEnrolled.Id, manager.Id)).Code);
    }

    [Fact]
    public async Task AdminReset_ClearsAnUnconfirmedSetup()
    {
        var user = await SeedUserAsync();
        var manager = await SeedUserAsync("MGR-0001", UserRole.Manager);
        var auth = CreateAuthService();
        await auth.BeginTotpSetupAsync(user.Id, Password);

        var result = await auth.AdminResetUserTotpAsync(user.Id, manager.Id);

        Assert.True(result.IsSuccess, result.Message);
        Assert.Null((await ReloadAsync(user.Id)).TotpPendingSecretEncrypted);
    }

    // ---- controllers ----

    private static ClaimsPrincipal Principal(Guid userId) =>
        new(new ClaimsIdentity(new[] { new Claim(ClaimTypes.NameIdentifier, userId.ToString()) }, "Test"));

    private static AuthController CreateAuthController(IAuthService service, ClaimsPrincipal? user = null)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var context = new DefaultHttpContext();
        if (user is not null) context.User = user;
        return new AuthController(service, config) { ControllerContext = new ControllerContext { HttpContext = context } };
    }

    [Fact]
    public async Task Controller_Setup_ReturnsNoStoreHeaders_WrongPasswordIs400()
    {
        var user = await SeedUserAsync();
        var controller = CreateAuthController(CreateAuthService(), Principal(user.Id));

        var ok = await controller.BeginTotpSetup(new TotpSetupRequestDTO { CurrentPassword = Password });
        Assert.IsType<OkObjectResult>(ok);
        Assert.Equal("no-store", controller.Response.Headers.CacheControl.ToString());

        var bad = await CreateAuthController(CreateAuthService(), Principal(user.Id))
            .BeginTotpSetup(new TotpSetupRequestDTO { CurrentPassword = "WrongPassword1!" });
        Assert.IsType<BadRequestObjectResult>(bad);
    }

    [Fact]
    public async Task Controller_WithoutUserClaim_IsUnauthorized()
    {
        var controller = CreateAuthController(CreateAuthService());

        Assert.IsType<UnauthorizedObjectResult>(await controller.GetTotpStatus());
        Assert.IsType<UnauthorizedObjectResult>(await controller.ConfirmTotpSetup(new TotpConfirmRequestDTO { Code = "123456" }));
    }

    [Fact]
    public async Task Controller_DisableLockout_Returns429WithRetryAfter()
    {
        var (user, secret) = await SeedEnrolledUserAsync();
        var auth = CreateAuthService(new MfaSettings { MaxConsecutiveFailedAttempts = 1 });
        var controller = CreateAuthController(auth, Principal(user.Id));

        var result = await controller.DisableTotp(new TotpDisableRequestDTO
        {
            CurrentPassword = Password,
            Code = MfaTestHelper.CurrentTotp(secret, stepOffset: 5)
        });

        var objectResult = Assert.IsType<ObjectResult>(result);
        Assert.Equal(StatusCodes.Status429TooManyRequests, objectResult.StatusCode);
        Assert.True(controller.Response.Headers.ContainsKey("Retry-After"));
    }

    [Fact]
    public async Task UserController_ResetTotp_OkForEnrolledUser_NotFoundForUnknown()
    {
        var (user, _) = await SeedEnrolledUserAsync();
        var manager = await SeedUserAsync("MGR-0001", UserRole.Manager);
        var controller = new UserController(Mock.Of<IUserService>(), CreateAuthService())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext { User = Principal(manager.Id) } }
        };

        Assert.IsType<OkObjectResult>(await controller.ResetTotp(user.Id));
        Assert.IsType<NotFoundObjectResult>(await controller.ResetTotp(Guid.NewGuid()));
        Assert.False((await ReloadAsync(user.Id)).IsTotpEnabled);
    }
}
