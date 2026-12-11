using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Backend.Modules.Utilities;
using Backend.Modules.DmsIntegration;
using Backend.Modules.FomsIntegration;

namespace Backend.Modules.AuthenticationAndCredentials;

public class AuthService : IAuthService
{
    private readonly AppDbContext _db;
    private readonly JwtSettings _jwtSettings;
    private readonly IEmailService _emailService;
    private readonly ILogger<AuthService> _logger;
    private readonly IAuditLogService _auditLogService;
    private readonly IDmsIntegrationService? _dmsService;
    private readonly IFomsIntegrationService? _fomsService;
    private readonly ISessionStateCache? _sessionStateCache;
    private readonly IMfaChallengeCache? _mfaChallengeCache;
    private readonly IIpLocationResolver? _ipLocationResolver;
    private readonly SessionSettings _sessionSettings;
    private readonly IEmailBackgroundQueue? _emailQueue;
    private readonly MfaSettings _mfaSettings;
    private readonly Lazy<ITotpSecretProtector> _totpSecretProtector;
    private readonly LockoutSettings _lockoutSettings;
    private readonly ILoginLockoutCache? _loginLockoutCache;
    private readonly TrustedDeviceSettings _trustedDeviceSettings;
    private readonly ITrustedDeviceCache? _trustedDeviceCache;
    private readonly ISystemDiscoveryCache? _systemDiscoveryCache;
    private readonly PasswordHasher<User> _passwordHasher = new();

    public AuthService(
        AppDbContext db,
        IOptions<JwtSettings> jwtSettings,
        IEmailService emailService,
        IAuditLogService auditLogService,
        ILogger<AuthService> logger,
        IDmsIntegrationService? dmsService = null,
        IFomsIntegrationService? fomsService = null,
        ISessionStateCache? sessionStateCache = null,
        IMfaChallengeCache? mfaChallengeCache = null,
        IIpLocationResolver? ipLocationResolver = null,
        IOptions<SessionSettings>? sessionSettings = null,
        IEmailBackgroundQueue? emailQueue = null,
        IOptions<MfaSettings>? mfaSettings = null,
        ITotpSecretProtector? totpSecretProtector = null,
        IOptions<LockoutSettings>? lockoutSettings = null,
        ILoginLockoutCache? loginLockoutCache = null,
        IOptions<TrustedDeviceSettings>? trustedDeviceSettings = null,
        ITrustedDeviceCache? trustedDeviceCache = null,
        ISystemDiscoveryCache? systemDiscoveryCache = null)
    {
        _systemDiscoveryCache = systemDiscoveryCache;
        _db = db;
        _jwtSettings = jwtSettings.Value;
        _emailService = emailService;
        _auditLogService = auditLogService;
        _logger = logger;
        _dmsService = dmsService;
        _fomsService = fomsService;
        _sessionStateCache = sessionStateCache;
        _mfaChallengeCache = mfaChallengeCache;
        _ipLocationResolver = ipLocationResolver;
        _sessionSettings = sessionSettings?.Value ?? new SessionSettings();
        _emailQueue = emailQueue;
        // Secure by default: MFA is on unless configuration explicitly disables it
        _mfaSettings = mfaSettings?.Value ?? new MfaSettings();
        // DI supplies the singleton protector; otherwise derive one from the same keys, only when TOTP is used
        _totpSecretProtector = totpSecretProtector is not null
            ? new Lazy<ITotpSecretProtector>(totpSecretProtector)
            : new Lazy<ITotpSecretProtector>(() => new TotpSecretProtector(Options.Create(_mfaSettings), Options.Create(_jwtSettings)));
        _lockoutSettings = lockoutSettings?.Value ?? new LockoutSettings();
        _loginLockoutCache = loginLockoutCache;
        _trustedDeviceSettings = trustedDeviceSettings?.Value ?? new TrustedDeviceSettings();
        _trustedDeviceCache = trustedDeviceCache;
    }

    /// <summary>Temporary progressive login lockout; the controller maps it to 429 + Retry-After.</summary>
    public const string AuthCodeLockedOut = "AUTH_LOCKED_OUT";
    public const string AuthCodeInvalidCredentials = "STARS_INVALID_CREDENTIALS";
    private const string FailedLoginLockoutReason = "FailedLoginAttempts";

    private int InactivityTimeoutInMinutes =>
        _sessionSettings.InactivityTimeoutInMinutes > 0 ? _sessionSettings.InactivityTimeoutInMinutes : 15;

    public async Task<ApiResponseDTO<AuthResponseDTO>> LoginAsync(
        LoginDTO dto, string? ipAddress = null, string? userAgent = null, string? trustedDeviceToken = null,
        string? secChUa = null, string? secChUaPlatform = null)
    {
        // Fast path: an active temporary lockout is rejected from memory, with no PostgreSQL query and
        // no PBKDF2 work, even when the password is correct (EC-03).
        if (_loginLockoutCache is not null
            && _loginLockoutCache.TryGet(dto.Identifier, out var cachedLockout))
        {
            var cachedNow = DateTime.UtcNow;
            if (cachedLockout.LockoutEndUtc > cachedNow)
            {
                await RecordBlockedLoginAttemptAsync(
                    cachedLockout.UserId, cachedLockout.LockoutTier, ipAddress, userAgent);
                return BuildLoginLockedFailure(cachedLockout.LockoutEndUtc, cachedLockout.LockoutTier, cachedNow);
            }
        }

        var user = await FindUserByIdentifier(dto.Identifier);

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid credentials");

        // Check if user is archived or deactivated
        if (user.IsArchived)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is archived. Please contact your administrator.");

        if (user.IsDeactivated)
        {
            // Legacy rows permanently deactivated by the former 3-attempt rule (EC-12). Temporary lockouts
            // always set LockoutEndUtc, so a later manual deactivation of such a user is not mistaken for one.
            if (string.Equals(user.LockoutReason, FailedLoginLockoutReason, StringComparison.OrdinalIgnoreCase)
                && !user.LockoutEndUtc.HasValue)
            {
                var hasStarsAccess = (user.AllowedSystems ?? "STARS")
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Any(s => string.Equals(s, "STARS", StringComparison.OrdinalIgnoreCase));

                if (user.Role == UserRole.Manager && hasStarsAccess)
                {
                    user.IsDeactivated = false;
                    user.IsActive = true;
                    ClearLoginLockoutState(user);
                    user.UpdatedAt = DateTime.UtcNow;
                    await _db.SaveChangesAsync();
                    _sessionStateCache?.Invalidate(user.Id);
                    _loginLockoutCache?.Invalidate(user.Id);
                }
                else
                {
                    return ApiResponseDTO<AuthResponseDTO>.Failure("Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.");
                }
            }
            else
            {
                return ApiResponseDTO<AuthResponseDTO>.Failure("Account is deactivated. Please contact your administrator.");
            }
        }

        // Check if email is verified (pending accounts fail here first)
        if (!user.IsEmailVerified)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is pending email verification. Please verify your email before logging in.");

        // Check if user is active
        if (!user.IsActive)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is inactive. Please contact your administrator.");

        // Check if account has access to any authorized systems
        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        if (!allowedSystems.Any())
        {
            return ApiResponseDTO<AuthResponseDTO>.Failure("This account does not have access permissions for any Speedex system.");
        }

        // Temporary lockout still active in the database (cache miss, e.g. after a restart):
        // re-warm the cache and reject before PBKDF2, without writing to the database.
        var lockoutCheckAt = DateTime.UtcNow;
        if (user.LockoutEndUtc.HasValue && user.LockoutEndUtc.Value > lockoutCheckAt)
        {
            var activeTier = Math.Max(1, user.LockoutTier);
            _loginLockoutCache?.Set(user, user.LockoutEndUtc.Value, activeTier);
            await RecordBlockedLoginAttemptAsync(user.Id, activeTier, ipAddress, userAgent);
            return BuildLoginLockedFailure(user.LockoutEndUtc.Value, activeTier, lockoutCheckAt);
        }

        // Verify password using PBKDF2 (PasswordHasher)
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.Password, deferSave: true))
        {
            // Every role, Managers included, gets the same temporary lockout. It never deactivates the
            // account and expires on its own, so it cannot strand an administrator.
            return await RegisterFailedLoginAsync(user, ipAddress, userAgent);
        }

        // Checked only after the password matched, so a wrong guess still gets the generic answer (SEC-09)
        if (IsTemporaryPasswordExpired(user, DateTime.UtcNow))
            return ApiResponseDTO<AuthResponseDTO>.Failure(TemporaryPasswordExpiredMessage);

        var now = DateTime.UtcNow;
        // Client Hints first: Edge's reduced or site-compat User-Agent can omit "Edg/" (EC-E06)
        var deviceInfo = DeviceInfoParser.Parse(userAgent, secChUa, secChUaPlatform);
        var location = await ResolveLocationSafeAsync(ipAddress);
        var fullName = GetFullName(user);

        // Password step succeeded: clear the password lockout state (never the MFA counter). Reaching
        // this point means no lockout is active, so no live cache entry exists to invalidate.
        ClearLoginLockoutState(user);

        // STARS accounts must complete MFA (authenticator app or email OTP) before any session is issued.
        // DMS-only / FOMS-only legacy accounts keep the direct path (EC-11).
        if (_mfaSettings.Enabled && allowedSystems.Contains("STARS"))
        {
            if (user.MfaLockedUntil.HasValue && user.MfaLockedUntil.Value > now)
            {
                await _db.SaveChangesAsync();
                return MfaLockedFailure<AuthResponseDTO>(user.MfaLockedUntil.Value, now);
            }

            // Trusted device: evaluated only after the password, account status, login lockout and MFA
            // lockout checks above, so the cookie can only ever replace the second factor (EC-07, EC-08).
            var trustedDevice = await EvaluateTrustedDeviceAsync(user, trustedDeviceToken, deviceInfo, ipAddress, now);
            if (trustedDevice.Device is not null)
                return await CompleteTrustedDeviceLoginAsync(
                    user, trustedDevice.Device, deviceInfo, ipAddress, location, fullName, now,
                    trustedDeviceToken, trustedDevice.UpdatedCookieValue);

            // Any revocation staged by the evaluation is saved together with the challenge
            var challengeResult = await IssueMfaChallengeAsync(user, deviceInfo, ipAddress, location, now);
            // On the rare failed save the revocation is already in the cache, so the next attempt clears the cookie
            if (challengeResult.Data is not null)
            {
                if (trustedDevice.ClearCookie)
                {
                    challengeResult.Data.ClearTrustedDeviceCookie = true;
                }
                else if (trustedDevice.UpdatedCookieValue is not null)
                {
                    // Dead tokens leave the shared cookie; the other accounts' tokens are written back unchanged
                    challengeResult.Data.IssuedTrustedDeviceCookieValue = trustedDevice.UpdatedCookieValue;
                    challengeResult.Data.IssuedTrustedDeviceCookieExpiresAt = TrustedDeviceJarHorizon(now);
                }
            }

            return challengeResult;
        }

        var (session, refreshToken) = AddUserSession(
            user, deviceInfo.DeviceName, deviceInfo.DeviceType, deviceInfo.Browser, deviceInfo.OperatingSystem,
            ipAddress, location, now);

        var accessToken = GenerateJwtToken(user, session.Id);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "User",
            user.Id,
            ipAddress,
            $"User {fullName} logged in from {deviceInfo.DeviceName}",
            "Authentication");

        const string signInMethod = "a password";
        var loginAlert = StageLoginSecurityNotification(user, session, signInMethod, now);

        await _db.SaveChangesAsync();

        // Resolved before the new session joins the cache, so only devices already signed in are told
        var loginAlertId = await PublishLoginAlertAsync(user, session, loginAlert, fullName, signInMethod, now);
        WarmSessionCache(user, session.Id, now);

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName, session.Id);
        response.LoginAlertId = loginAlertId;

        _logger.LogInformation("User logged in: {EmployeeNumber} ({DeviceName})", user.EmployeeNumber, deviceInfo.DeviceName);

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Login successful");
    }

    public const string TemporaryPasswordExpiredMessage =
        "Your temporary password has expired. Please contact your manager to resend your login credentials.";

    /// <summary>
    /// A temporary password (IsPasswordChanged == false) past TempPasswordExpiresAtUtc no longer works
    /// (NIST SP 800-63B-4 / OWASP ASVS 2.3). Accounts without an expiry, e.g. seeded ones, are unaffected.
    /// </summary>
    public static bool IsTemporaryPasswordExpired(User user, DateTime nowUtc) =>
        !user.IsPasswordChanged
        && user.TempPasswordExpiresAtUtc.HasValue
        && user.TempPasswordExpiresAtUtc.Value <= nowUtc;

    // ---- Progressive login lockout (LockoutSettings: 5 attempts per tier, 15 / 30 / 60 minute cap) ----

    /// <summary>
    /// Counts one wrong password. Attempts 1..N-1 return the remaining count; the Nth starts a temporary,
    /// self-expiring lockout of the next tier. The account stays active, sessions on other devices are
    /// kept and DMS/FOMS are not touched, so wrong guesses by someone else cannot become a denial of service.
    /// </summary>
    private async Task<ApiResponseDTO<AuthResponseDTO>> RegisterFailedLoginAsync(User user, string? ipAddress, string? userAgent)
    {
        var failedAt = DateTime.UtcNow;
        var attemptsPerTier = _lockoutSettings.EffectiveAttemptsPerTier;

        // After a clean window the tier decays, so an old lockout does not escalate an unrelated typo (EC-08)
        if (user.LastFailedLoginAt.HasValue
            && failedAt - user.LastFailedLoginAt.Value >= TimeSpan.FromHours(_lockoutSettings.EffectiveTierResetWindowHours))
        {
            user.LockoutTier = 0;
            user.FailedLoginAttempts = 0;
        }

        user.FailedLoginAttempts++;
        user.LastFailedLoginAt = failedAt;
        user.UpdatedAt = failedAt;

        if (user.FailedLoginAttempts < attemptsPerTier)
        {
            await _db.SaveChangesAsync();
            var remainingAttempts = attemptsPerTier - user.FailedLoginAttempts;
            var failure = ApiResponseDTO<AuthResponseDTO>.Failure(
                $"Invalid credentials. {remainingAttempts} attempt(s) remaining.",
                AuthCodeInvalidCredentials);
            failure.RemainingAttempts = remainingAttempts;
            return failure;
        }

        // The stored tier stops at the ceiling tier; its duration is the 60 minute cap (EC-06)
        user.LockoutTier = Math.Min(user.LockoutTier + 1, _lockoutSettings.EffectiveTierDurationsMinutes.Count);
        var durationMinutes = _lockoutSettings.GetLockoutDurationMinutes(user.LockoutTier);
        var lockoutEndUtc = failedAt.AddMinutes(durationMinutes);
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = failedAt;
        user.LockoutEndUtc = lockoutEndUtc;
        user.LockoutReason = FailedLoginLockoutReason;

        var deviceName = DeviceInfoParser.Parse(userAgent).DeviceName;
        var sendAlert = !string.IsNullOrWhiteSpace(user.Email);

        // SEC-18: user id, IP, device, tier and duration only; never the attempted password
        _auditLogService.StageLog(
            user.Id,
            AuditActionType.BlockedAction,
            "User",
            user.Id,
            ipAddress,
            $"Security Alert (authn_login_lock): Persistent failed login attempts reached ceiling ({attemptsPerTier}/{attemptsPerTier}). " +
            $"Account temporarily locked for {durationMinutes} minutes (Tier {user.LockoutTier}) from IP {DisplayIp(ipAddress)} ({deviceName})." +
            (sendAlert ? " Security alert email queued." : string.Empty),
            "Authentication");

        await _db.SaveChangesAsync();
        _loginLockoutCache?.Set(user, lockoutEndUtc, user.LockoutTier);

        // One alert per tier trigger: attempts 1..N-1 and blocked retries never email (anti mail-bombing)
        if (sendAlert)
            await QueueLoginLockoutAlertAsync(user, attemptsPerTier, durationMinutes, deviceName, ipAddress, failedAt);

        _logger.LogWarning(
            "Login temporarily locked for user {UserId}: tier {LockoutTier}, {DurationMinutes} minutes",
            user.Id, user.LockoutTier, durationMinutes);

        return BuildLoginLockedFailure(lockoutEndUtc, user.LockoutTier, failedAt);
    }

    /// <summary>
    /// Counts a login attempt rejected by an active lockout. Writes one authn_login_persistent_retry audit
    /// entry per lockout window, when the count reaches the threshold, so retries are visible without a
    /// database write per request.
    /// </summary>
    private async System.Threading.Tasks.Task RecordBlockedLoginAttemptAsync(
        Guid userId, int lockoutTier, string? ipAddress, string? userAgent)
    {
        if (_loginLockoutCache is null
            || !_loginLockoutCache.RecordBlockedAttemptAndShouldLogPersistentRetry(
                userId, _lockoutSettings.EffectivePersistentRetryLogThreshold))
            return;

        var deviceName = DeviceInfoParser.Parse(userAgent).DeviceName;
        try
        {
            await _auditLogService.LogAsync(
                userId,
                AuditActionType.BlockedAction,
                "User",
                userId,
                ipAddress,
                $"Security Alert (authn_login_persistent_retry): Persistent login attempts continued during active Tier {lockoutTier} lockout " +
                $"from IP {DisplayIp(ipAddress)} ({deviceName})",
                "Authentication");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write persistent login retry audit entry for user {UserId}", userId);
        }
    }

    private async System.Threading.Tasks.Task QueueLoginLockoutAlertAsync(
        User user, int failedAttempts, int durationMinutes, string deviceName, string? ipAddress, DateTime occurredAtUtc)
    {
        var fullName = GetFullName(user);
        var ip = DisplayIp(ipAddress);

        if (_emailQueue != null)
        {
            try
            {
                await _emailQueue.EnqueueAsync(EmailQueueItem.CreateLoginLockoutAlert(
                    user.Email, fullName, failedAttempts, user.LockoutTier, durationMinutes, deviceName, ip, occurredAtUtc));
                return;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to queue login lockout alert for user {UserId}; sending directly", user.Id);
            }
        }

        // No queue (legacy wiring): send in the background so the login response never waits on SMTP
        var toEmail = user.Email;
        var userId = user.Id;
        var lockoutTier = user.LockoutTier;
        _ = System.Threading.Tasks.Task.Run(async () =>
        {
            try
            {
                await _emailService.SendLoginLockoutAlertEmailAsync(
                    toEmail, fullName, failedAttempts, lockoutTier, durationMinutes, deviceName, ip, occurredAtUtc);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to send login lockout alert for user {UserId}", userId);
            }
        });
    }

    private ApiResponseDTO<AuthResponseDTO> BuildLoginLockedFailure(DateTime lockoutEndUtc, int lockoutTier, DateTime now)
    {
        var retryAfterSeconds = Math.Max(1, (int)Math.Ceiling((lockoutEndUtc - now).TotalSeconds));
        var tier = Math.Max(1, lockoutTier);
        var durationMinutes = _lockoutSettings.GetLockoutDurationMinutes(tier);

        var failure = ApiResponseDTO<AuthResponseDTO>.Failure(
            $"Too many failed login attempts. Your account is temporarily locked for {durationMinutes} minutes (Tier {tier}). " +
            $"Please try again in {retryAfterSeconds / 60}m {retryAfterSeconds % 60}s or use Forgot Password.",
            AuthCodeLockedOut);
        failure.RetryAfterSeconds = retryAfterSeconds;
        failure.LockoutEndUtc = DateTime.SpecifyKind(lockoutEndUtc, DateTimeKind.Utc);
        failure.LockoutTier = tier;
        return failure;
    }

    /// <summary>Resets every login lockout field. Callers invalidate ILoginLockoutCache after saving.</summary>
    private static void ClearLoginLockoutState(User user)
    {
        user.FailedLoginAttempts = 0;
        user.LockoutTier = 0;
        user.LockedOutAt = null;
        user.LockoutEndUtc = null;
        user.LockoutReason = null;
        user.LastFailedLoginAt = null;
    }

    private static string DisplayIp(string? ipAddress) =>
        string.IsNullOrWhiteSpace(ipAddress) ? "unknown" : ipAddress;

    public async Task<ApiResponseDTO<bool>> ForgotPasswordAsync(ForgotPasswordDTO dto, string resetUrl)
    {
        const string genericMessage = "If an account matches the provided details, instructions to reset your password have been sent to your registered email address.";

        if (string.IsNullOrWhiteSpace(dto.Email) || string.IsNullOrWhiteSpace(dto.EmployeeNumber))
            return ApiResponseDTO<bool>.Failure("Employee number and email address are required.");

        var cleanEmail = EmailHelper.AutoCorrectEmail(dto.Email.Trim()).ToLowerInvariant();
        var cleanEmpNum = dto.EmployeeNumber.Trim().ToLowerInvariant();

        var user = await _db.Users
            .FirstOrDefaultAsync(u =>
                u.EmployeeNumber.ToLower() == cleanEmpNum &&
                u.Email.ToLower() == cleanEmail);

        // SEC-09: Anti-Enumeration - Return uniform success message whether the user exists, is archived, deactivated, or unverified
        if (user is null || user.IsArchived || user.IsDeactivated || !user.IsEmailVerified)
        {
            _logger.LogInformation("Password reset requested for non-matching or unverified credentials: {EmployeeNumber}", dto.EmployeeNumber);
            return ApiResponseDTO<bool>.Success(true, genericMessage);
        }

        // Generate reset token
        var resetToken = GenerateSecureToken();
        user.PasswordResetToken = TokenHasher.HashToken(resetToken);
        user.PasswordResetTokenExpiry = DateTime.UtcNow.AddHours(
            _jwtSettings.PasswordResetTokenExpirationInHours > 0 ? _jwtSettings.PasswordResetTokenExpirationInHours : 1);
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        // Send email
        var fullName = GetFullName(user);
        await _emailService.SendPasswordResetEmailAsync(user.Email, fullName, resetToken, resetUrl);

        _logger.LogInformation("Password reset requested for employee {EmployeeNumber} ({Email})", user.EmployeeNumber, user.Email);

        await _auditLogService.LogAsync(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"Password reset requested for {fullName} ({user.EmployeeNumber})",
            "Authentication");

        return ApiResponseDTO<bool>.Success(true, genericMessage);
    }

    public async Task<ApiResponseDTO<bool>> ResetPasswordAsync(ResetPasswordDTO dto)
    {
        if (string.IsNullOrWhiteSpace(dto.Token))
            return ApiResponseDTO<bool>.Failure("Reset token is required.");

        var cleanToken = dto.Token.Trim();
        var tokenHash = TokenHasher.HashToken(cleanToken);

        // Find user by reset token (supports hashed token with legacy fallback)
        var user = await _db.Users
            .FirstOrDefaultAsync(u =>
                u.PasswordResetToken != null &&
                (u.PasswordResetToken == tokenHash || u.PasswordResetToken == cleanToken));

        if (user is null)
            return ApiResponseDTO<bool>.Failure("Invalid password reset token. Please request a new reset link.");

        if (user.PasswordResetTokenExpiry.HasValue && user.PasswordResetTokenExpiry.Value < DateTime.UtcNow)
        {
            return ApiResponseDTO<bool>.Failure("The password reset link has expired. Please request a new one.");
        }

        // Validate password meets OWASP requirements
        var (isValid, errors) = PasswordValidator.Validate(dto.NewPassword);
        if (!isValid)
            return ApiResponseDTO<bool>.Failure(string.Join(" ", errors));

        // Hash new password using PBKDF2 (PasswordHasher)
        user.PasswordHash = _passwordHasher.HashPassword(user, dto.NewPassword);
        user.PasswordResetToken = null;
        user.PasswordResetTokenExpiry = null;
        user.IsPasswordChanged = true;
        user.TempPasswordExpiresAtUtc = null;
        // Invalidate all active sessions upon password reset (SEC-17)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        ClearLoginLockoutState(user);
        user.UpdatedAt = now;
        var revokedTrustedDevices = await RevokeAllSessionsAndPendingChallengesAsync(
            user.Id, "PasswordReset", now, TrustedDeviceRevokedReasons.PasswordReset);
        StageTrustedDevicesRevokedLog(user.Id, user.Id, null, revokedTrustedDevices, "a password reset", TrustedDeviceModule);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);
        _loginLockoutCache?.Invalidate(user.Id);

        var fullName = GetFullName(user);

        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        var passwordSyncTasks = new List<System.Threading.Tasks.Task>(2);

        if (allowedSystems.Contains("DMS") && _dmsService != null && _dmsService.IsConfigured)
        {
            passwordSyncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        user.DmsRole ?? "Encoder",
                        null,
                        dto.NewPassword,
                        null);
                    _logger.LogInformation("Password reset successfully synchronized to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to synchronize password reset to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        if (allowedSystems.Contains("FOMS") && _fomsService != null && _fomsService.IsConfigured)
        {
            passwordSyncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _fomsService.SyncPasswordAsync(user.EmployeeNumber, dto.NewPassword);
                    _logger.LogInformation("Password reset successfully synchronized to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to synchronize password reset to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        if (passwordSyncTasks.Count > 0)
        {
            await System.Threading.Tasks.Task.WhenAll(passwordSyncTasks);
        }

        _logger.LogInformation("Password reset completed for employee {EmployeeNumber} ({Email})", user.EmployeeNumber, user.Email);

        await _auditLogService.LogAsync(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"Password reset completed for {fullName} ({user.EmployeeNumber})",
            "Authentication");

        return ApiResponseDTO<bool>.Success(true, "Your password has been reset successfully. You may now log in.");
    }

    public async Task<ApiResponseDTO<bool>> ChangePasswordAsync(Guid userId, ChangePasswordDTO dto)
    {
        var user = await _db.Users.FindAsync(userId);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        // Verify current password using PBKDF2 (PasswordHasher)
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.CurrentPassword))
            return ApiResponseDTO<bool>.Failure("Current password is incorrect");

        // Validate new password meets OWASP requirements
        var (isValid, errors) = PasswordValidator.Validate(dto.NewPassword);
        if (!isValid)
            return ApiResponseDTO<bool>.Failure(string.Join(" ", errors));

        // Hash new password
        user.PasswordHash = _passwordHasher.HashPassword(user, dto.NewPassword);
        user.IsPasswordChanged = true;
        user.TempPasswordExpiresAtUtc = null;
        // Invalidate all active sessions upon password change (SEC-17)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        ClearLoginLockoutState(user);
        user.UpdatedAt = now;
        var revokedTrustedDevices = await RevokeAllSessionsAndPendingChallengesAsync(
            user.Id, "PasswordChanged", now, TrustedDeviceRevokedReasons.PasswordChanged);
        StageTrustedDevicesRevokedLog(user.Id, user.Id, null, revokedTrustedDevices, "a password change", TrustedDeviceModule);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);
        _loginLockoutCache?.Invalidate(user.Id);

        var fullName = GetFullName(user);

        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        var passwordSyncTasks = new List<System.Threading.Tasks.Task>(2);

        if (allowedSystems.Contains("DMS") && _dmsService != null && _dmsService.IsConfigured)
        {
            passwordSyncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        user.DmsRole ?? "Encoder",
                        null,
                        dto.NewPassword,
                        null);
                    _logger.LogInformation("Password change successfully synchronized to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to synchronize password change to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        if (allowedSystems.Contains("FOMS") && _fomsService != null && _fomsService.IsConfigured)
        {
            passwordSyncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _fomsService.SyncPasswordAsync(user.EmployeeNumber, dto.NewPassword);
                    _logger.LogInformation("Password change successfully synchronized to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to synchronize password change to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        if (passwordSyncTasks.Count > 0)
        {
            await System.Threading.Tasks.Task.WhenAll(passwordSyncTasks);
        }

        _logger.LogInformation("Password changed for user: {UserId}", userId);

        await _auditLogService.LogAsync(
            userId,
            AuditActionType.Update,
            "User",
            userId,
            null,
            $"Password changed for {fullName} ({user.EmployeeNumber})",
            "Authentication");

        return ApiResponseDTO<bool>.Success(true, "Password changed successfully");
    }


    public async Task<ApiResponseDTO<bool>> LogoutAsync(Guid userId, Guid? sessionId = null, string? reason = null)
    {
        var user = await _db.Users.FindAsync(userId);
        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);

        if (sessionId.HasValue)
        {
            var session = await _db.UserSessions
                .FirstOrDefaultAsync(s => s.Id == sessionId.Value && s.UserId == userId);

            if (session != null && !session.RevokedAt.HasValue)
            {
                var isInactivity = string.Equals(reason, "inactivity", StringComparison.OrdinalIgnoreCase);
                session.RevokedAt = now;
                session.RevokedReason = isInactivity ? "InactivityTimeout" : "SignedOut";

                _auditLogService.StageLog(
                    userId,
                    AuditActionType.Logout,
                    "UserSession",
                    session.Id,
                    session.IpAddress,
                    isInactivity
                        ? $"Session expired due to inactivity on {session.DeviceName}"
                        : $"Signed out from {session.DeviceName}",
                    "Authentication");
            }

            var remainingActive = await _db.UserSessions
                .Where(s => s.UserId == userId &&
                            s.Id != sessionId.Value &&
                            s.RevokedAt == null &&
                            s.RefreshTokenExpiry > now &&
                            s.LastActivityAt >= inactivityCutoff)
                .OrderByDescending(s => s.LastActivityAt)
                .ToListAsync();

            if (remainingActive.Count == 0)
            {
                // End the session and mark the user Offline (SEC-08)
                user.RefreshToken = null;
                user.RefreshTokenExpiry = null;
                user.LastActivityAt = null;
                user.ActiveSessionId = null;
                user.UpdatedAt = now;

                await _db.SaveChangesAsync();
                _sessionStateCache?.Invalidate(user.Id);
            }
            else
            {
                if (user.ActiveSessionId == sessionId.Value)
                {
                    user.ActiveSessionId = remainingActive[0].Id;
                }
                user.LastActivityAt = remainingActive[0].LastActivityAt;
                user.UpdatedAt = now;

                await _db.SaveChangesAsync();
                _sessionStateCache?.RemoveSession(user.Id, sessionId.Value);
            }

            _sessionStateCache?.BumpSessionsVersion(user.Id);
            return ApiResponseDTO<bool>.Success(true, "Logged out successfully");
        }

        // Legacy/full logout when no specific sessionId is provided
        await RevokeAllSessionsAndPendingChallengesAsync(userId, "SignedOut", now);
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        ClearLoginLockoutState(user);
        user.UpdatedAt = now;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);
        _loginLockoutCache?.Invalidate(user.Id);

        return ApiResponseDTO<bool>.Success(true, "Logged out successfully");
    }

    public async Task<ApiResponseDTO<AuthResponseDTO>> RefreshTokenAsync(string refreshToken)
    {
        var tokenHash = TokenHasher.HashToken(refreshToken);
        var now = DateTime.UtcNow;

        // 1. Multi-session UserSessions lookup first
        var session = await _db.UserSessions
            .Include(s => s.User)
            .FirstOrDefaultAsync(s => s.RefreshTokenHash == tokenHash);

        if (session is not null)
        {
            if (session.RevokedAt.HasValue)
                return ApiResponseDTO<AuthResponseDTO>.Failure("Session has been revoked");

            if (session.RefreshTokenExpiry < now)
                return ApiResponseDTO<AuthResponseDTO>.Failure("Refresh token has expired");

            var sessionUser = session.User;
            if (sessionUser.IsArchived || sessionUser.IsDeactivated || !sessionUser.IsActive)
                return ApiResponseDTO<AuthResponseDTO>.Failure("Account is inactive");

            if ((now - session.LastActivityAt).TotalMinutes > InactivityTimeoutInMinutes)
            {
                var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);
                session.RevokedAt = now;
                session.RevokedReason = "InactivityTimeout";

                _auditLogService.StageLog(
                    sessionUser.Id,
                    AuditActionType.Logout,
                    "UserSession",
                    session.Id,
                    session.IpAddress,
                    $"Session expired due to inactivity on {session.DeviceName}",
                    "Authentication");

                var remainingActive = await _db.UserSessions
                    .Where(s => s.UserId == sessionUser.Id &&
                                s.Id != session.Id &&
                                s.RevokedAt == null &&
                                s.RefreshTokenExpiry > now &&
                                s.LastActivityAt >= inactivityCutoff)
                    .OrderByDescending(s => s.LastActivityAt)
                    .ToListAsync();

                if (remainingActive.Count == 0)
                {
                    sessionUser.RefreshToken = null;
                    sessionUser.RefreshTokenExpiry = null;
                    sessionUser.LastActivityAt = null;
                    sessionUser.ActiveSessionId = null;
                }
                else
                {
                    if (sessionUser.ActiveSessionId == session.Id)
                    {
                        sessionUser.ActiveSessionId = remainingActive[0].Id;
                    }
                    sessionUser.LastActivityAt = remainingActive[0].LastActivityAt;
                }
                sessionUser.UpdatedAt = now;

                await _db.SaveChangesAsync();

                if (remainingActive.Count == 0)
                {
                    _sessionStateCache?.Invalidate(sessionUser.Id);
                }
                else
                {
                    _sessionStateCache?.RemoveSession(sessionUser.Id, session.Id);
                }
                _sessionStateCache?.BumpSessionsVersion(sessionUser.Id);

                return ApiResponseDTO<AuthResponseDTO>.Failure("Session expired due to inactivity. Please log in again.");
            }

            var newSessionRefreshToken = GenerateRefreshToken();
            var newSessionRefreshHash = TokenHasher.HashToken(newSessionRefreshToken);
            var newSessionExpiry = now.AddDays(_jwtSettings.RefreshTokenExpirationInDays);

            session.RefreshTokenHash = newSessionRefreshHash;
            session.RefreshTokenExpiry = newSessionExpiry;
            session.LastActivityAt = now;

            sessionUser.LastActivityAt = now;
            sessionUser.ActiveSessionId ??= session.Id;
            sessionUser.RefreshToken = newSessionRefreshHash;
            sessionUser.RefreshTokenExpiry = newSessionExpiry;

            var sessionAccessToken = GenerateJwtToken(sessionUser, session.Id);
            await _db.SaveChangesAsync();

            _sessionStateCache?.AddOrUpdateSession(sessionUser.Id, session.Id, now);

            var sessionFullName = GetFullName(sessionUser);
            return ApiResponseDTO<AuthResponseDTO>.Success(
                BuildAuthResponse(sessionUser, sessionAccessToken, newSessionRefreshToken, sessionFullName, session.Id),
                "Token refreshed successfully");
        }

        // 2. Legacy fallback to Users.RefreshToken
        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.RefreshToken == tokenHash || u.RefreshToken == refreshToken);

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid refresh token");

        if (user.RefreshTokenExpiry < now)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Refresh token has expired");

        if (user.IsArchived || user.IsDeactivated || !user.IsActive)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is inactive");

        user.ActiveSessionId ??= Guid.NewGuid();

        // Generate new tokens
        var accessToken = GenerateJwtToken(user, user.ActiveSessionId);
        var newRefreshToken = GenerateRefreshToken();

        // Store new refresh token
        user.RefreshToken = TokenHasher.HashToken(newRefreshToken);
        user.RefreshTokenExpiry = now.AddDays(_jwtSettings.RefreshTokenExpirationInDays);
        user.LastActivityAt = now;
        await _db.SaveChangesAsync();

        // Rebuild from the database on the next request rather than caching an entry without
        // the per-session map (that dropped every other device's session).
        _sessionStateCache?.Invalidate(user.Id);

        var fullName = GetFullName(user);

        var response = BuildAuthResponse(user, accessToken, newRefreshToken, fullName, user.ActiveSessionId);

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Token refreshed successfully");
    }

    public async Task<ApiResponseDTO<UserResponseDTO>> GetCurrentUserAsync(Guid userId)
    {
        var user = await _db.Users
            .AsNoTracking()
            .Include(u => u.Department)
            .Include(u => u.JobPosition)
            .FirstOrDefaultAsync(u => u.Id == userId);

        if (user is null)
            return ApiResponseDTO<UserResponseDTO>.Failure("User not found");

        var response = new UserResponseDTO
        {
            Id = user.Id,
            EmployeeNumber = user.EmployeeNumber,
            Username = user.Username,
            Email = user.Email,
            FirstName = user.FirstName,
            MiddleName = user.MiddleName,
            LastName = user.LastName,
            Suffix = user.Suffix,
            ContactNumber = user.ContactNumber,
            Role = user.Role,
            DepartmentId = user.DepartmentId,
            DepartmentName = user.Department?.Name,
            JobPositionId = user.JobPositionId,
            JobPositionName = user.JobPosition?.Name,
            IsActive = user.IsActive,
            IsDeactivated = user.IsDeactivated,
            IsEmailVerified = user.IsEmailVerified,
            PendingEmail = user.PendingEmail,
            PendingEmailRequestedAt = user.PendingEmailRequestedAt,
            IsPasswordChanged = user.IsPasswordChanged,
            CreatedAt = user.CreatedAt,
            FullName = GetFullName(user),
            // Online while the session is active (kept fresh by requests/heartbeat)
            PresenceStatus = user.LastActivityAt.HasValue
                && (DateTime.UtcNow - user.LastActivityAt.Value).TotalMinutes <= 15
                ? "Online"
                : "Offline",
            AllowedSystems = user.AllowedSystems ?? "STARS",
            DmsRole = user.DmsRole ?? ((user.AllowedSystems != null && user.AllowedSystems.Contains("DMS")) ? "Encoder" : null),
            DmsAreas = !string.IsNullOrWhiteSpace(user.DmsAreas)
                ? user.DmsAreas.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).ToList()
                : ((user.AllowedSystems != null && user.AllowedSystems.Contains("DMS")) ? new List<string> { "Manila" } : null),
            FomsRole = user.FomsRole ?? ((user.AllowedSystems != null && user.AllowedSystems.Contains("FOMS")) ? "Accountant" : null)
        };

        return ApiResponseDTO<UserResponseDTO>.Success(response);
    }

    public async Task<ApiResponseDTO<bool>> VerifyPasswordAsync(VerifyPasswordDTO dto)
    {
        var normalizedEmployeeId = dto.EmployeeID.Trim().ToLower();
    
        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.EmployeeNumber.ToLower() == normalizedEmployeeId);

        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        // Verify password using PBKDF2 (PasswordHasher)
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.Password))
            return ApiResponseDTO<bool>.Failure("Incorrect password");

        return ApiResponseDTO<bool>.Success(true, "Password verified");
    }

    public async Task<ApiResponseDTO<bool>> AcceptTermsAsync(Guid userId, string termsVersion)
    {
        var user = await _db.Users.FindAsync(userId);
        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        user.HasAcceptedTerms = true;
        user.TermsVersionAccepted = termsVersion;
        user.TermsAcceptedAt = DateTime.UtcNow;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        var fullName = GetFullName(user);

        await _auditLogService.LogAsync(
            userId,
            AuditActionType.Update,
            "User",
            userId,
            null,
            $"User {fullName} ({user.EmployeeNumber}) accepted Terms & Conditions ({termsVersion})",
            "Authentication");

        return ApiResponseDTO<bool>.Success(true, "Terms accepted successfully");
    }

    private string GenerateJwtToken(User user, Guid? sessionIdOverride = null)
    {
        var tokenHandler = new JwtSecurityTokenHandler();
        var key = Encoding.ASCII.GetBytes(_jwtSettings.SecretKey);

        var claims = new List<Claim>
        {
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim(ClaimTypes.Email, user.Email),
            new Claim(ClaimTypes.Role, user.Role.ToString()),
            new Claim("EmployeeNumber", user.EmployeeNumber),
            new Claim("FullName", GetFullName(user))
        };

        var sid = sessionIdOverride ?? user.ActiveSessionId;
        if (sid.HasValue)
        {
            claims.Add(new Claim(JwtRegisteredClaimNames.Sid, sid.Value.ToString()));
        }

        var tokenDescriptor = new SecurityTokenDescriptor
        {
            Subject = new ClaimsIdentity(claims),
            Expires = DateTime.UtcNow.AddMinutes(_jwtSettings.ExpirationInMinutes),
            Issuer = _jwtSettings.Issuer,
            Audience = _jwtSettings.Audience,
            SigningCredentials = new SigningCredentials(
                new SymmetricSecurityKey(key),
                SecurityAlgorithms.HmacSha256Signature)
        };

        var token = tokenHandler.CreateToken(tokenDescriptor);
        return tokenHandler.WriteToken(token);
    }

    private string GenerateRefreshToken()
    {
        return GenerateSecureToken();
    }

    private string GenerateSecureToken()
    {
        var tokenBytes = new byte[32];
        RandomNumberGenerator.Fill(tokenBytes);
        return Convert.ToBase64String(tokenBytes)
            .Replace("+", "-")
            .Replace("/", "_")
            .TrimEnd('=');
    }

    public async Task<ApiResponseDTO<OnboardingStatusDTO>> GetOnboardingStatusAsync(string employeeNumber)
    {
        if (string.IsNullOrWhiteSpace(employeeNumber))
            return ApiResponseDTO<OnboardingStatusDTO>.Failure("Employee number is required");

        var cleanId = employeeNumber.Trim().ToLowerInvariant();
        var user = await _db.Users
            .AsNoTracking()
            .FirstOrDefaultAsync(u => u.EmployeeNumber.ToLower() == cleanId || (u.Username != null && u.Username.ToLower() == cleanId));

        if (user is null)
            return ApiResponseDTO<OnboardingStatusDTO>.Failure("Employee not found");

        var systems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .Distinct()
            .ToList();

        var dto = new OnboardingStatusDTO
        {
            EmployeeNumber = user.EmployeeNumber,
            IsPasswordChanged = user.IsPasswordChanged,
            IsEmailVerified = user.IsEmailVerified,
            HasAcceptedTerms = user.HasAcceptedTerms,
            AllowedSystems = systems
        };

        return ApiResponseDTO<OnboardingStatusDTO>.Success(dto);
    }

    public async Task<ApiResponseDTO<AuthResponseDTO>> CompleteOnboardingAsync(CompleteOnboardingDTO dto, string? ipAddress = null, string? userAgent = null)
    {
        if (string.IsNullOrWhiteSpace(dto.EmployeeNumber))
            return ApiResponseDTO<AuthResponseDTO>.Failure("Employee number is required");

        var cleanId = dto.EmployeeNumber.Trim().ToLowerInvariant();
        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.EmployeeNumber.ToLower() == cleanId || (u.Username != null && u.Username.ToLower() == cleanId));

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Employee not found");

        // Verify temporary password
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.CurrentPassword))
            return ApiResponseDTO<AuthResponseDTO>.Failure("Current temporary password is incorrect");

        // An expired temporary password cannot be traded for a permanent one either
        if (IsTemporaryPasswordExpired(user, DateTime.UtcNow))
            return ApiResponseDTO<AuthResponseDTO>.Failure(TemporaryPasswordExpiredMessage);

        // Validate new password meets OWASP requirements
        var (isValid, errors) = PasswordValidator.Validate(dto.NewPassword);
        if (!isValid)
            return ApiResponseDTO<AuthResponseDTO>.Failure(string.Join(" ", errors));

        if (dto.NewPassword == dto.CurrentPassword)
            return ApiResponseDTO<AuthResponseDTO>.Failure("New password must be different from your temporary password.");

        // Update profile fields if provided
        if (!string.IsNullOrWhiteSpace(dto.FirstName)) user.FirstName = dto.FirstName.Trim();
        if (!string.IsNullOrWhiteSpace(dto.MiddleName)) user.MiddleName = dto.MiddleName.Trim();
        if (!string.IsNullOrWhiteSpace(dto.LastName)) user.LastName = dto.LastName.Trim();
        if (!string.IsNullOrWhiteSpace(dto.Suffix)) user.Suffix = dto.Suffix.Trim();
        if (!string.IsNullOrWhiteSpace(dto.ContactNumber)) user.ContactNumber = dto.ContactNumber.Trim();

        // Update password and onboarding flag
        user.PasswordHash = _passwordHasher.HashPassword(user, dto.NewPassword);
        user.IsPasswordChanged = true;
        user.TempPasswordExpiresAtUtc = null;
        // Invalidate active sessions upon forced password change (SEC-17 / CWE-613)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        ClearLoginLockoutState(user);
        user.UpdatedAt = now;
        // The temporary password is replaced, so any device trust earned with it ends too
        var revokedTrustedDevices = await RevokeAllSessionsAndPendingChallengesAsync(
            user.Id, "OnboardingCompleted", now, TrustedDeviceRevokedReasons.PasswordChanged);
        StageTrustedDevicesRevokedLog(user.Id, user.Id, ipAddress, revokedTrustedDevices, "a password change", TrustedDeviceModule);

        var deviceInfo = DeviceInfoParser.Parse(userAgent);
        var refreshToken = GenerateRefreshToken();
        var refreshTokenHash = TokenHasher.HashToken(refreshToken);
        var refreshExpiry = now.AddDays(_jwtSettings.RefreshTokenExpirationInDays);

        var session = new UserSession
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            RefreshTokenHash = refreshTokenHash,
            RefreshTokenExpiry = refreshExpiry,
            DeviceName = deviceInfo.DeviceName,
            DeviceType = deviceInfo.DeviceType,
            Browser = deviceInfo.Browser,
            OperatingSystem = deviceInfo.OperatingSystem,
            IpAddress = ipAddress,
            Location = "Unknown",
            CreatedAt = now,
            LastActivityAt = now
        };
        _db.UserSessions.Add(session);

        user.ActiveSessionId = session.Id;
        user.RefreshToken = refreshTokenHash;
        user.RefreshTokenExpiry = refreshExpiry;
        user.LastActivityAt = now;

        var accessToken = GenerateJwtToken(user, session.Id);

        await _db.SaveChangesAsync();
        _loginLockoutCache?.Invalidate(user.Id);

        var activeMap = new Dictionary<Guid, DateTime> { [session.Id] = now };
        _sessionStateCache?.Set(
            user.Id,
            new SessionCacheEntry(user.IsActive, user.IsDeactivated, session.Id, now, activeMap));
        _sessionStateCache?.BumpSessionsVersion(user.Id);

        var fullName = GetFullName(user);

        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        // Cascade permanent password to DMS only if user has DMS access
        if (allowedSystems.Contains("DMS") && _dmsService != null && _dmsService.IsConfigured)
        {
            try
            {
                await _dmsService.ProvisionEmployeeAsync(
                    user.EmployeeNumber,
                    fullName,
                    user.DmsRole ?? "Encoder",
                    null,
                    dto.NewPassword,
                    null);
                _logger.LogInformation("Onboarding permanent password synchronized to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize onboarding password to DMS for {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        // Cascade permanent password to FOMS only if user has FOMS access
        if (allowedSystems.Contains("FOMS") && _fomsService != null && _fomsService.IsConfigured)
        {
            try
            {
                await _fomsService.SyncPasswordAsync(user.EmployeeNumber, dto.NewPassword);
                _logger.LogInformation("Onboarding permanent password synchronized to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize onboarding password to FOMS for {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        await _auditLogService.LogAsync(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            null,
            $"Onboarding completed and permanent password set for {fullName} ({user.EmployeeNumber})",
            "Authentication");

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName, session.Id);

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Onboarding completed successfully. Permanent password saved.");
    }

    public const string SystemStars = "STARS";
    public const string SystemDms = "DMS";
    public const string SystemFoms = "FOMS";
    private const string SuperAdminEmployeeNumber = "0000";

    private static readonly (string Key, string FullName)[] DiscoverableSystems =
    {
        (SystemStars, "Speedex Tasks Allocation and Review System"),
        (SystemDms, "Delivery Management System"),
        (SystemFoms, "Financial Operations Management System"),
    };

    /// <summary>Upper bound on each DMS/FOMS existence check, so a cold companion backend cannot stall the login page.</summary>
    public TimeSpan DiscoveryProbeTimeout { get; set; } = TimeSpan.FromSeconds(3.5);

    public async Task<ApiResponseDTO<DiscoverSystemsResponseDTO>> DiscoverSystemsAsync(
        string identifier, CancellationToken cancellationToken = default)
    {
        var normalized = ISystemDiscoveryCache.Normalize(identifier);
        if (normalized.Length == 0)
            return ApiResponseDTO<DiscoverSystemsResponseDTO>.Failure("Identifier is required.");

        if (_systemDiscoveryCache is not null && _systemDiscoveryCache.TryGet(normalized, out var cached))
            return ApiResponseDTO<DiscoverSystemsResponseDTO>.Success(cached);

        var isEmail = normalized.Contains('@');

        // FOMS matches by Employee ID or email, so it can start alongside the STARS lookup. DMS only knows
        // Employee IDs: for an email it waits for STARS to resolve one, and is skipped when STARS has none.
        var starsTask = FindDiscoveryAccountAsync(normalized, isEmail);
        var fomsTask = ProbeAsync(
            _fomsService?.IsConfigured == true
                ? () => _fomsService!.CheckUserExistsInFomsAsync(isEmail ? normalized : null, isEmail ? null : normalized)
                : null,
            cancellationToken);
        Task<ProbeOutcome>? dmsTask = isEmail
            ? null
            : ProbeAsync(_dmsService?.IsConfigured == true ? () => _dmsService!.CheckEmployeeExistsInDmsAsync(normalized) : null, cancellationToken);

        var account = await starsTask;
        if (dmsTask is null && account is not null && _dmsService?.IsConfigured == true)
        {
            var employeeNumber = account.EmployeeNumber;
            dmsTask = ProbeAsync(() => _dmsService!.CheckEmployeeExistsInDmsAsync(employeeNumber), cancellationToken);
        }

        var foms = await fomsTask;
        var dms = dmsTask is null ? ProbeOutcome.NotFound : await dmsTask;

        var starsSystems = account is null
            ? new HashSet<string>()
            : string.Equals(account.EmployeeNumber, SuperAdminEmployeeNumber, StringComparison.Ordinal)
                ? new HashSet<string> { SystemStars, SystemDms, SystemFoms }
                : (account.AllowedSystems ?? SystemStars)
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Select(s => s.ToUpperInvariant())
                    .ToHashSet();

        var response = new DiscoverSystemsResponseDTO
        {
            NormalizedIdentifier = normalized,
            HasCentralAccount = account is not null
        };

        foreach (var (key, fullName) in DiscoverableSystems)
        {
            // A STARS-provisioned system always signs in through STARS (MFA, lockout, onboarding). Otherwise a
            // native DMS/FOMS account with the same ID is offered and authenticated by that system only.
            string? authProvider = null;
            if (starsSystems.Contains(key))
                authProvider = SystemStars;
            else if (key == SystemDms && dms == ProbeOutcome.Found)
                authProvider = SystemDms;
            else if (key == SystemFoms && foms == ProbeOutcome.Found)
                authProvider = SystemFoms;

            // Only a failed check whose answer matters makes the list incomplete
            if (authProvider is null
                && ((key == SystemDms && dms == ProbeOutcome.Failed) || (key == SystemFoms && foms == ProbeOutcome.Failed)))
            {
                response.Degraded = true;
            }

            if (authProvider is not null)
                response.Systems.Add(new DiscoveredSystemDTO { Key = key, FullName = fullName, AuthProvider = authProvider });
        }

        if (!response.Degraded)
            _systemDiscoveryCache?.Set(normalized, response);

        return ApiResponseDTO<DiscoverSystemsResponseDTO>.Success(response);
    }

    private sealed record DiscoveryAccount(string EmployeeNumber, string? AllowedSystems);

    private enum ProbeOutcome { NotFound, Found, Failed }

    /// <summary>Lightweight, untracked mirror of <see cref="FindUserByIdentifier"/>; archived accounts are retired and skipped.</summary>
    private async Task<DiscoveryAccount?> FindDiscoveryAccountAsync(string normalized, bool isEmail)
    {
        var lower = normalized.ToLowerInvariant();
        var query = _db.Users.AsNoTracking().Where(u => !u.IsArchived);

        if (isEmail)
        {
            var corrected = EmailHelper.AutoCorrectEmail(lower).ToLowerInvariant();
            query = query.Where(u => u.Email.ToLower() == lower || u.Email.ToLower() == corrected);
        }
        else
        {
            query = query.Where(u =>
                u.EmployeeNumber.ToLower() == lower ||
                (u.Username != null && u.Username.ToLower() == lower));
        }

        return await query
            .Select(u => new DiscoveryAccount(u.EmployeeNumber, u.AllowedSystems))
            .FirstOrDefaultAsync();
    }

    /// <summary>
    /// Runs one DMS/FOMS existence check, bounded by <see cref="DiscoveryProbeTimeout"/>. The integration services
    /// report transport errors as a non-match whose message says the check was skipped or failed; those count as Failed.
    /// </summary>
    private async Task<ProbeOutcome> ProbeAsync(Func<Task<ApiResponseDTO<bool>>>? probe, CancellationToken cancellationToken)
    {
        if (probe is null)
            return ProbeOutcome.NotFound;

        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        try
        {
            var probeTask = probe();
            var delayTask = System.Threading.Tasks.Task.Delay(DiscoveryProbeTimeout, timeoutCts.Token);
            if (await System.Threading.Tasks.Task.WhenAny(probeTask, delayTask) != probeTask)
                return ProbeOutcome.Failed;

            timeoutCts.Cancel();
            var result = await probeTask;
            if (!result.IsSuccess)
                return ProbeOutcome.Failed;
            if (result.Data)
                return ProbeOutcome.Found;

            var message = result.Message ?? string.Empty;
            return message.Contains("skipped", StringComparison.OrdinalIgnoreCase)
                || message.Contains("error", StringComparison.OrdinalIgnoreCase)
                    ? ProbeOutcome.Failed
                    : ProbeOutcome.NotFound;
        }
        catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            _logger.LogWarning(ex, "System discovery check failed");
            return ProbeOutcome.Failed;
        }
    }

    private async Task<User?> FindUserByIdentifier(string identifier)
    {
        var normalizedIdentifier = identifier.Trim().ToLowerInvariant();
        if (normalizedIdentifier.Contains('@'))
        {
            var correctedIdentifier = EmailHelper.AutoCorrectEmail(normalizedIdentifier).ToLowerInvariant();
            return await _db.Users
                .FirstOrDefaultAsync(u =>
                    u.Email.ToLower() == normalizedIdentifier ||
                    u.Email.ToLower() == correctedIdentifier);
        }

        return await _db.Users
            .FirstOrDefaultAsync(u =>
                u.EmployeeNumber.ToLower() == normalizedIdentifier ||
                (u.Username != null && u.Username.ToLower() == normalizedIdentifier));
    }

    private string GetFullName(User user)
    {
        var parts = new[] { user.FirstName, user.MiddleName, user.LastName, user.Suffix }
            .Where(p => !string.IsNullOrWhiteSpace(p));
        return string.Join(" ", parts).Trim();
    }

    private async Task<bool> VerifyPasswordAndRehashIfNeeded(User user, string password, bool deferSave = false)
    {
        var result = _passwordHasher.VerifyHashedPassword(user, user.PasswordHash, password);
        
        if (result == PasswordVerificationResult.Failed)
            return false;
        
        if (result == PasswordVerificationResult.SuccessRehashNeeded)
        {
            user.PasswordHash = _passwordHasher.HashPassword(user, password);
            if (!deferSave)
                await _db.SaveChangesAsync();
        }
        
        return true;
    }

    private AuthResponseDTO BuildAuthResponse(User user, string accessToken, string refreshToken, string fullName, Guid? sessionId = null) => new()
    {
        AccessToken = accessToken,
        RefreshToken = refreshToken,
        UserId = user.Id,
        EmployeeNumber = user.EmployeeNumber,
        Email = user.Email,
        FirstName = user.FirstName,
        MiddleName = user.MiddleName,
        LastName = user.LastName,
        Suffix = user.Suffix,
        ContactNumber = user.ContactNumber,
        FullName = fullName,
        Role = user.Role,
        IsPasswordChanged = user.IsPasswordChanged,
        IsEmailVerified = user.IsEmailVerified,
        PendingEmail = user.PendingEmail,
        PendingEmailRequestedAt = user.PendingEmailRequestedAt,
        HasAcceptedTerms = user.HasAcceptedTerms,
        TermsVersionAccepted = user.TermsVersionAccepted,
        AllowedSystems = user.AllowedSystems ?? "STARS",
        ExpiresAt = DateTime.UtcNow.AddMinutes(_jwtSettings.ExpirationInMinutes),
        RefreshTokenExpiresAt = user.RefreshTokenExpiry!.Value,
        SessionId = sessionId ?? user.ActiveSessionId
    };

    public async Task<ApiResponseDTO<SessionsListResponseDTO>> GetSessionsAsync(Guid userId, Guid? currentSessionId, long? sinceVersion = null)
    {
        var currentVersion = _sessionStateCache?.GetSessionsVersion(userId) ?? 1L;
        if (sinceVersion.HasValue && sinceVersion.Value == currentVersion && _sessionStateCache != null)
        {
            return ApiResponseDTO<SessionsListResponseDTO>.Success(new SessionsListResponseDTO
            {
                Version = currentVersion,
                Unchanged = true
            });
        }

        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);

        var rawSessions = await _db.UserSessions
            .AsNoTracking()
            .Where(s => s.UserId == userId)
            .OrderByDescending(s => s.RevokedAt == null)
            .ThenByDescending(s => s.LastActivityAt)
            .Take(25)
            .ToListAsync();

        var items = rawSessions.Select(s =>
        {
            var isExpired = s.RevokedAt == null && (s.RefreshTokenExpiry <= now || s.LastActivityAt < inactivityCutoff);
            var isLoggedIn = s.RevokedAt == null && !isExpired;
            var status = isLoggedIn ? "Logged In" : "Logged Out";
            var revokedReason = s.RevokedReason ?? (isExpired ? "Expired" : null);

            return new SessionItemDTO
            {
                Id = s.Id,
                DeviceName = s.DeviceName,
                DeviceType = s.DeviceType,
                Browser = s.Browser,
                OperatingSystem = s.OperatingSystem,
                IpAddress = s.IpAddress,
                Location = s.Location,
                Status = status,
                IsCurrent = isLoggedIn && currentSessionId.HasValue && s.Id == currentSessionId.Value,
                CreatedAt = s.CreatedAt,
                LastActivityAt = s.LastActivityAt,
                RevokedAt = s.RevokedAt,
                RevokedReason = revokedReason
            };
        }).ToList();

        return ApiResponseDTO<SessionsListResponseDTO>.Success(new SessionsListResponseDTO
        {
            Version = currentVersion,
            Unchanged = false,
            Sessions = items
        });
    }

    public async Task<ApiResponseDTO<SessionLogsResponseDTO>> GetSessionLogsAsync(
        Guid userId,
        int page = 1,
        int pageSize = 10,
        string? search = null,
        long? sinceVersion = null)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 50);

        var currentVersion = _sessionStateCache?.GetSessionsVersion(userId) ?? 1L;
        if (sinceVersion.HasValue && sinceVersion.Value == currentVersion && _sessionStateCache != null)
        {
            return ApiResponseDTO<SessionLogsResponseDTO>.Success(new SessionLogsResponseDTO
            {
                Version = currentVersion,
                Unchanged = true,
                Page = page,
                PageSize = pageSize
            });
        }

        var query = _db.AuditLogs
            .AsNoTracking()
            .Where(l => l.UserId == userId && l.Module == "Authentication");

        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim().ToLowerInvariant();
            query = query.Where(l =>
                l.Description.ToLower().Contains(term) ||
                (l.IpAddress != null && l.IpAddress.ToLower().Contains(term)));
        }

        var totalCount = await query.CountAsync();
        var totalPages = totalCount == 0 ? 0 : (int)Math.Ceiling(totalCount / (double)pageSize);

        var rows = await query
            .OrderByDescending(l => l.Timestamp)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(l => new
            {
                l.Id,
                l.ActionType,
                l.TargetEntity,
                l.Description,
                l.IpAddress,
                l.Timestamp
            })
            .ToListAsync();

        var logs = rows.Select(r => new SessionLogItemDTO
        {
            Id = r.Id,
            EventType = MapSessionLogEventType(r.ActionType, r.TargetEntity, r.Description),
            Description = r.Description,
            IpAddress = r.IpAddress,
            Timestamp = r.Timestamp
        }).ToList();

        return ApiResponseDTO<SessionLogsResponseDTO>.Success(new SessionLogsResponseDTO
        {
            Version = currentVersion,
            Unchanged = false,
            Page = page,
            PageSize = pageSize,
            TotalCount = totalCount,
            TotalPages = totalPages,
            Logs = logs
        });
    }

    private static string MapSessionLogEventType(AuditActionType actionType, string targetEntity, string description)
    {
        if (actionType == AuditActionType.Login)
            return "Login";

        if (description.Contains("inactivity", StringComparison.OrdinalIgnoreCase) ||
            description.Contains("expired", StringComparison.OrdinalIgnoreCase))
            return "Expired";

        if (description.StartsWith("Revoked", StringComparison.OrdinalIgnoreCase))
            return "Revoked";

        if (actionType == AuditActionType.Logout ||
            description.StartsWith("Signed out", StringComparison.OrdinalIgnoreCase))
            return "Signed Out";

        return "Security";
    }

    public async Task<ApiResponseDTO<bool>> RevokeSessionAsync(Guid userId, Guid targetSessionId, Guid? actorSessionId)
    {
        var session = await _db.UserSessions
            .FirstOrDefaultAsync(s => s.Id == targetSessionId && s.UserId == userId);

        if (session is null)
            return ApiResponseDTO<bool>.Failure("Session not found");

        if (session.RevokedAt.HasValue)
            return ApiResponseDTO<bool>.Success(true, "Session already revoked");

        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);
        session.RevokedAt = now;
        session.RevokedReason = "UserRevoked";

        var remainingActive = await _db.UserSessions
            .Where(s => s.UserId == userId &&
                        s.Id != targetSessionId &&
                        s.RevokedAt == null &&
                        s.RefreshTokenExpiry > now &&
                        s.LastActivityAt >= inactivityCutoff)
            .OrderByDescending(s => s.LastActivityAt)
            .ToListAsync();

        var user = await _db.Users.FindAsync(userId);
        if (user != null)
        {
            if (remainingActive.Count == 0)
            {
                user.RefreshToken = null;
                user.RefreshTokenExpiry = null;
                user.LastActivityAt = null;
                user.ActiveSessionId = null;
            }
            else
            {
                if (user.ActiveSessionId == targetSessionId)
                {
                    user.ActiveSessionId = remainingActive[0].Id;
                }
                user.LastActivityAt = remainingActive[0].LastActivityAt;
            }
            user.UpdatedAt = now;
        }

        _auditLogService.StageLog(
            userId,
            AuditActionType.Update,
            "UserSession",
            targetSessionId,
            null,
            $"Revoked session on {session.DeviceName}",
            "Authentication");

        await _db.SaveChangesAsync();

        if (remainingActive.Count == 0)
        {
            _sessionStateCache?.Invalidate(userId);
        }
        else
        {
            _sessionStateCache?.RemoveSession(userId, targetSessionId);
        }
        _sessionStateCache?.BumpSessionsVersion(userId);

        return ApiResponseDTO<bool>.Success(true, "Session revoked successfully");
    }

    public async Task<ApiResponseDTO<int>> RevokeOtherSessionsAsync(Guid userId, Guid? currentSessionId)
    {
        var now = DateTime.UtcNow;
        var otherSessions = await _db.UserSessions
            .Where(s => s.UserId == userId &&
                        s.RevokedAt == null &&
                        (!currentSessionId.HasValue || s.Id != currentSessionId.Value))
            .ToListAsync();

        if (otherSessions.Count == 0)
            return ApiResponseDTO<int>.Success(0, "No other active sessions to revoke");

        foreach (var session in otherSessions)
        {
            session.RevokedAt = now;
            session.RevokedReason = "UserRevokedOthers";
        }

        if (!currentSessionId.HasValue)
        {
            var user = await _db.Users.FindAsync(userId);
            if (user != null)
            {
                user.RefreshToken = null;
                user.RefreshTokenExpiry = null;
                user.LastActivityAt = null;
                user.ActiveSessionId = null;
                user.UpdatedAt = now;
            }
        }
        else
        {
            // Keep ActiveSessionId on the caller's surviving session if it pointed at a revoked one
            var revokedIds = otherSessions.Select(s => s.Id).ToHashSet();
            var user = await _db.Users.FindAsync(userId);
            if (user != null && user.ActiveSessionId.HasValue && revokedIds.Contains(user.ActiveSessionId.Value))
            {
                user.ActiveSessionId = currentSessionId.Value;
                user.UpdatedAt = now;
            }
        }

        _auditLogService.StageLog(
            userId,
            AuditActionType.Update,
            "UserSession",
            userId,
            null,
            $"Revoked {otherSessions.Count} other active session(s)",
            "Authentication");

        await _db.SaveChangesAsync();

        if (!currentSessionId.HasValue)
        {
            _sessionStateCache?.Invalidate(userId);
        }
        else
        {
            foreach (var session in otherSessions)
            {
                _sessionStateCache?.RemoveSession(userId, session.Id);
            }
        }
        _sessionStateCache?.BumpSessionsVersion(userId);

        return ApiResponseDTO<int>.Success(otherSessions.Count, $"Revoked {otherSessions.Count} other session(s)");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Email OTP MFA (NIST SP 800-63B-4 §3.1.3.2)
    // ─────────────────────────────────────────────────────────────────────────

    public const string MfaCodeInvalidRequest = "MFA_INVALID_REQUEST";
    public const string MfaCodeChallengeInvalid = "MFA_CHALLENGE_INVALID";
    public const string MfaCodeInvalidCode = "MFA_INVALID_CODE";
    public const string MfaCodeExpired = "MFA_CODE_EXPIRED";
    public const string MfaCodeAlreadyUsed = "MFA_CODE_ALREADY_USED";
    public const string MfaCodeChallengeCancelled = "MFA_CHALLENGE_CANCELLED";
    public const string MfaCodeLocked = "MFA_LOCKED";
    public const string MfaCodeResendCooldown = "MFA_RESEND_COOLDOWN";
    public const string MfaCodeMaxResends = "MFA_MAX_RESENDS_REACHED";
    public const string MfaCodeTotpNotEnabled = "MFA_TOTP_NOT_ENABLED";
    public const string MfaCodeTotpAlreadyUsed = "MFA_TOTP_ALREADY_USED";
    public const string MfaCodeEmailNotSent = "MFA_EMAIL_NOT_SENT";

    private const string InvalidChallengeMessage = "This verification request is invalid. Please sign in again.";

    /// <summary>Completes a challenge with an authenticator app code (RFC 6238) or an email OTP.</summary>
    public async Task<ApiResponseDTO<AuthResponseDTO>> VerifyMfaOtpAsync(
        Guid challengeId, string challengeToken, string otpCode, string? ipAddress = null, string method = MfaMethods.Email,
        bool rememberDevice = false, string? existingTrustedDeviceToken = null)
    {
        if (challengeId == Guid.Empty || string.IsNullOrWhiteSpace(challengeToken))
            return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var normalizedMethod = NormalizeMfaMethod(method);
        if (normalizedMethod is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Choose a supported verification method.", MfaCodeInvalidRequest);

        var code = otpCode?.Trim() ?? string.Empty;
        if (!IsWellFormedOtp(code))
            return ApiResponseDTO<AuthResponseDTO>.Failure("Enter the 6-digit verification code.", MfaCodeInvalidRequest);

        var now = DateTime.UtcNow;
        var tokenHash = TokenHasher.HashToken(challengeToken.Trim());

        // Cache fast path: bad token, consumed, cancelled, expired, un-sent email and non-enrolled TOTP
        // requests never reach PostgreSQL
        var cacheRejection = RejectFromCache<AuthResponseDTO>(challengeId, tokenHash, now, normalizedMethod);
        if (cacheRejection is not null)
            return cacheRejection;

        var challenge = await _db.MfaChallenges.FirstOrDefaultAsync(c => c.Id == challengeId);
        if (challenge is null || !ConstantTimeEquals(challenge.ChallengeTokenHash, tokenHash))
            return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var user = await _db.Users.FindAsync(challenge.UserId);
        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        if (user.MfaLockedUntil.HasValue && user.MfaLockedUntil.Value > now)
            return MfaLockedFailure<AuthResponseDTO>(user.MfaLockedUntil.Value, now);

        var stateRejection = RejectByChallengeState<AuthResponseDTO>(challenge, now);
        if (stateRejection is not null)
        {
            CacheChallenge(challenge, user);
            return stateRejection;
        }

        // An account disabled while the code was in flight cannot finish signing in
        if (user.IsArchived || user.IsDeactivated || !user.IsActive || !user.IsEmailVerified)
        {
            challenge.Status = MfaChallengeStatus.Cancelled;
            await _db.SaveChangesAsync();
            CacheChallenge(challenge, user);
            return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);
        }

        var fullName = GetFullName(user);
        long? matchedTimeStep = null;

        if (normalizedMethod == MfaMethods.Totp)
        {
            if (!HasActiveTotp(user))
            {
                CacheChallenge(challenge, user);
                return TotpNotEnabledFailure<AuthResponseDTO>();
            }

            if (!TryDecryptTotpSecret(user.Id, user.TotpSecretEncrypted, out var secret))
            {
                // Tampered, cross-user or undecryptable ciphertext (EC-9): fail closed, never count it
                // against the user, and never log the payload (SEC-18)
                _logger.LogWarning("Stored authenticator secret for user {UserId} could not be authenticated", user.Id);
                return ApiResponseDTO<AuthResponseDTO>.Failure(
                    "Authenticator app verification is unavailable for this account. Send a code to your email instead.",
                    MfaCodeTotpNotEnabled);
            }

            TotpVerificationResult totpResult;
            long step;
            try
            {
                totpResult = TotpHelper.VerifyTotp(
                    secret, code, now,
                    _mfaSettings.EffectiveTotpPeriodSeconds,
                    _mfaSettings.EffectiveTotpAllowedClockSkewSteps,
                    user.TotpLastUsedTimeStep,
                    out step);
            }
            finally
            {
                CryptographicOperations.ZeroMemory(secret);
            }

            // RFC 6238 §5.2: a code for an already-accepted step is a replay. Wrong and replayed codes
            // share the one failure counter used by email OTP (NIST SP 800-63B-4 throttling).
            if (totpResult != TotpVerificationResult.Valid)
            {
                return await RegisterFailedOtpAttemptAsync(
                    user, challenge, fullName, ipAddress, now, totpReplay: totpResult == TotpVerificationResult.Replayed);
            }

            matchedTimeStep = step;
        }
        else
        {
            if (!challenge.EmailOtpSentAt.HasValue || string.IsNullOrEmpty(challenge.OtpCodeHash))
            {
                CacheChallenge(challenge, user);
                return EmailNotSentFailure<AuthResponseDTO>();
            }

            if (!ConstantTimeEquals(challenge.OtpCodeHash, ComputeOtpHmac(challenge.Id, code)))
            {
                return await RegisterFailedOtpAttemptAsync(user, challenge, fullName, ipAddress, now);
            }
        }

        // Valid code: consume the challenge and issue the session in one SaveChanges.
        // MfaChallenge.Status is a concurrency token, so a concurrent replay of the same code
        // fails the UPDATE ... WHERE "Status" = 'Pending' and creates no second session (EC-2).
        var (session, refreshToken) = AddUserSession(
            user, challenge.DeviceName, challenge.DeviceType, challenge.Browser, challenge.OperatingSystem,
            ipAddress ?? challenge.IpAddress, challenge.Location, now);

        challenge.Status = MfaChallengeStatus.Verified;
        challenge.ConsumedAt = now;
        challenge.VerifiedSessionId = session.Id;
        challenge.VerifiedMethod = normalizedMethod;

        if (matchedTimeStep.HasValue)
            user.TotpLastUsedTimeStep = matchedTimeStep.Value;

        user.MfaConsecutiveFailedAttempts = 0;
        user.MfaLockedUntil = null;

        var accessToken = GenerateJwtToken(user, session.Id);

        var factor = normalizedMethod == MfaMethods.Totp ? "authenticator app code" : "email verification code";
        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "User",
            user.Id,
            ipAddress,
            $"User {fullName} logged in from {challenge.DeviceName} ({factor} confirmed)",
            "Authentication");

        var signInMethod = $"a password and an {factor}";
        var loginAlert = StageLoginSecurityNotification(user, session, signInMethod, now);

        // Opt-in "Trust this device": recorded only now, after a verified second factor (NIST SP 800-63B-4),
        // and saved in the same SaveChanges as the session
        var issuedDevice = _trustedDeviceSettings.Enabled && rememberDevice
            ? await AddTrustedDeviceAsync(user, challenge, ipAddress ?? challenge.IpAddress, now, existingTrustedDeviceToken)
            : null;
        // Links the session to the device so "Current Device" resolves on origins without the trust cookie
        if (issuedDevice is { } trusted)
            session.TrustedDeviceId = trusted.Device.Id;

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            _db.ChangeTracker.Clear();
            return ApiResponseDTO<AuthResponseDTO>.Failure(
                "This verification code has already been used. Please sign in again.",
                MfaCodeAlreadyUsed);
        }

        CacheChallenge(challenge, user);
        var loginAlertId = await PublishLoginAlertAsync(user, session, loginAlert, fullName, signInMethod, now);
        WarmSessionCache(user, session.Id, now);

        _logger.LogInformation(
            "User logged in after MFA ({Method}): {EmployeeNumber} ({DeviceName})",
            normalizedMethod, user.EmployeeNumber, challenge.DeviceName);

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName, session.Id);
        response.LoginAlertId = loginAlertId;

        if (issuedDevice is { } issued)
        {
            foreach (var evicted in issued.Evicted)
                _trustedDeviceCache?.MarkRevoked(evicted.Selector, evicted.UserId, evicted.ExpiresAt);

            CacheTrustedDevice(issued.Device);
            response.TrustedDeviceExpiresAt = DateTime.SpecifyKind(issued.Device.ExpiresAt, DateTimeKind.Utc);
            response.IssuedTrustedDeviceCookieValue = issued.CookieValue;
            response.IssuedTrustedDeviceCookieExpiresAt = SharedJarCookieExpiresAt(issued.CookieValue, now);
        }

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Login successful");
    }

    /// <summary>
    /// POST /api/Auth/mfa/send-email. The first call dispatches the first email code (login sends none);
    /// later calls are resends under the same cooldown and cap as <see cref="ResendMfaOtpAsync"/>.
    /// </summary>
    public Task<ApiResponseDTO<MfaResendResponseDTO>> SendMfaEmailOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null) =>
        SendOrResendEmailOtpAsync(challengeId, challengeToken, ipAddress);

    /// <summary>
    /// POST /api/Auth/mfa/resend. Rotates the email code under the cooldown and cap; when no code was sent
    /// yet it behaves like the first /mfa/send-email call.
    /// </summary>
    public Task<ApiResponseDTO<MfaResendResponseDTO>> ResendMfaOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null) =>
        SendOrResendEmailOtpAsync(challengeId, challengeToken, ipAddress);

    private async Task<ApiResponseDTO<MfaResendResponseDTO>> SendOrResendEmailOtpAsync(Guid challengeId, string challengeToken, string? ipAddress)
    {
        if (challengeId == Guid.Empty || string.IsNullOrWhiteSpace(challengeToken))
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var now = DateTime.UtcNow;
        var tokenHash = TokenHasher.HashToken(challengeToken.Trim());
        var maxResends = _mfaSettings.EffectiveMaxResendsPerChallenge;

        var cached = _mfaChallengeCache?.Get(challengeId);
        if (cached is not null)
        {
            if (!ConstantTimeEquals(cached.ChallengeTokenHash, tokenHash))
                return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

            if (cached.Status != MfaChallengeStatus.Pending && cached.Status != MfaChallengeStatus.LockedOut)
                return TerminalStatusFailure<MfaResendResponseDTO>(cached.Status);

            if (cached.Status == MfaChallengeStatus.Pending)
            {
                var cachedRejection = cached.EmailCodeSent
                    ? RejectResendThrottle(cached.ResendAvailableAt, cached.ResendCount, maxResends, now)
                    : (cached.ExpiresAt <= now ? ChallengeWindowExpiredFailure<MfaResendResponseDTO>() : null);
                if (cachedRejection is not null)
                    return cachedRejection;
            }
        }

        var challenge = await _db.MfaChallenges.FirstOrDefaultAsync(c => c.Id == challengeId);
        if (challenge is null || !ConstantTimeEquals(challenge.ChallengeTokenHash, tokenHash))
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var user = await _db.Users.FindAsync(challenge.UserId);
        if (user is null)
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        if (user.MfaLockedUntil.HasValue && user.MfaLockedUntil.Value > now)
            return MfaLockedFailure<MfaResendResponseDTO>(user.MfaLockedUntil.Value, now);

        if (challenge.Status != MfaChallengeStatus.Pending)
        {
            CacheChallenge(challenge, user);
            return TerminalStatusFailure<MfaResendResponseDTO>(challenge.Status);
        }

        if (user.IsArchived || user.IsDeactivated || !user.IsActive || !user.IsEmailVerified)
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var firstSend = !challenge.EmailOtpSentAt.HasValue;
        if (firstSend)
        {
            // The method choice must be made inside the challenge window opened by the password step
            if (challenge.ExpiresAt <= now)
            {
                CacheChallenge(challenge, user);
                return ChallengeWindowExpiredFailure<MfaResendResponseDTO>();
            }
        }
        else
        {
            // A time-expired but still Pending challenge may be resent: the fresh code gets a new window,
            // bounded by the resend cap and cooldown.
            var throttle = RejectResendThrottle(challenge.ResendAvailableAt, challenge.ResendCount, maxResends, now);
            if (throttle is not null)
            {
                CacheChallenge(challenge, user);
                return throttle;
            }
        }

        // Issue or rotate the code. A rotated code replaces the old one immediately (EC-6).
        // NIST SP 800-63B-4 §3.1.3.2: sending never resets User.MfaConsecutiveFailedAttempts (EC-5).
        var otpCode = GenerateOtpCode();
        challenge.OtpCodeHash = ComputeOtpHmac(challenge.Id, otpCode);
        if (firstSend)
            challenge.EmailOtpSentAt = now;
        else
            challenge.ResendCount++;
        challenge.ExpiresAt = now.AddSeconds(_mfaSettings.EffectiveOtpLifetimeSeconds);
        challenge.LastSentAt = now;
        challenge.ResendAvailableAt = now.AddSeconds(_mfaSettings.EffectiveResendCooldownSeconds);

        var fullName = GetFullName(user);
        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            firstSend
                ? $"Sign-in verification code sent to {MaskEmail(user.Email)} for {challenge.DeviceName}"
                : $"Sign-in verification code resent to {MaskEmail(user.Email)}",
            "Authentication");

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            _db.ChangeTracker.Clear();
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);
        }

        CacheChallenge(challenge, user);
        await DispatchMfaOtpEmailAsync(user, fullName, otpCode, challenge);

        return ApiResponseDTO<MfaResendResponseDTO>.Success(new MfaResendResponseDTO
        {
            ExpiresAt = challenge.ExpiresAt,
            RemainingSeconds = _mfaSettings.EffectiveOtpLifetimeSeconds,
            ResendCooldownSeconds = _mfaSettings.EffectiveResendCooldownSeconds,
            ResendsRemaining = Math.Max(0, maxResends - challenge.ResendCount)
        }, firstSend
            ? "A verification code has been sent to your registered email address."
            : "A new verification code has been sent.");
    }

    public async Task<ApiResponseDTO<bool>> CancelMfaChallengeAsync(Guid challengeId, string challengeToken)
    {
        if (challengeId == Guid.Empty || string.IsNullOrWhiteSpace(challengeToken))
            return ApiResponseDTO<bool>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        var tokenHash = TokenHasher.HashToken(challengeToken.Trim());

        var cached = _mfaChallengeCache?.Get(challengeId);
        if (cached is not null)
        {
            if (!ConstantTimeEquals(cached.ChallengeTokenHash, tokenHash))
                return ApiResponseDTO<bool>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

            if (cached.Status != MfaChallengeStatus.Pending)
                return ApiResponseDTO<bool>.Success(true, "Verification cancelled.");
        }

        var challenge = await _db.MfaChallenges.FirstOrDefaultAsync(c => c.Id == challengeId);
        if (challenge is null || !ConstantTimeEquals(challenge.ChallengeTokenHash, tokenHash))
            return ApiResponseDTO<bool>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        if (challenge.Status == MfaChallengeStatus.Pending)
        {
            challenge.Status = MfaChallengeStatus.Cancelled;
            try
            {
                await _db.SaveChangesAsync();
            }
            catch (DbUpdateConcurrencyException)
            {
                // Already verified or cancelled by a concurrent request: nothing left to cancel
                _db.ChangeTracker.Clear();
                _mfaChallengeCache?.Invalidate(challengeId);
                return ApiResponseDTO<bool>.Success(true, "Verification cancelled.");
            }
        }

        CacheChallenge(challenge);
        return ApiResponseDTO<bool>.Success(true, "Verification cancelled.");
    }

    /// <summary>
    /// Opens a challenge after the password step without sending any email: the user first chooses
    /// the authenticator app or POST /api/Auth/mfa/send-email, so abandoned logins cost no SMTP work.
    /// </summary>
    private async Task<ApiResponseDTO<AuthResponseDTO>> IssueMfaChallengeAsync(
        User user, ParsedDeviceInfo deviceInfo, string? ipAddress, string location, DateTime now)
    {
        // Only one live challenge per user: a new sign-in supersedes any earlier pending code
        var priorChallenges = await _db.MfaChallenges
            .Where(c => c.UserId == user.Id && c.Status == MfaChallengeStatus.Pending)
            .ToListAsync();
        foreach (var prior in priorChallenges)
        {
            prior.Status = MfaChallengeStatus.Expired;
        }

        var challengeToken = GenerateSecureToken();
        var challenge = new MfaChallenge
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            ChallengeTokenHash = TokenHasher.HashToken(challengeToken),
            Status = MfaChallengeStatus.Pending,
            DeviceName = Truncate(deviceInfo.DeviceName, 120, "Unknown Device"),
            DeviceType = Truncate(deviceInfo.DeviceType, 30, "Desktop"),
            Browser = Truncate(deviceInfo.Browser, 60, "Unknown Browser"),
            OperatingSystem = Truncate(deviceInfo.OperatingSystem, 60, "Unknown OS"),
            IpAddress = string.IsNullOrWhiteSpace(ipAddress) ? null : Truncate(ipAddress, 64, string.Empty),
            Location = Truncate(location, 160, "Approximate location unavailable"),
            CreatedAt = now,
            ExpiresAt = now.AddSeconds(_mfaSettings.EffectiveOtpLifetimeSeconds),
            LastSentAt = now,
            // No email yet: an empty hash never matches, and the first /mfa/send-email is allowed at once
            OtpCodeHash = string.Empty,
            EmailOtpSentAt = null,
            ResendAvailableAt = now
        };
        _db.MfaChallenges.Add(challenge);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            $"Password verified; sign-in verification required for {challenge.DeviceName}",
            "Authentication");

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            // A superseded challenge was consumed concurrently; retrying from the login form is safe
            _db.ChangeTracker.Clear();
            return ApiResponseDTO<AuthResponseDTO>.Failure("Sign-in could not be completed. Please try again.");
        }

        foreach (var prior in priorChallenges)
        {
            _mfaChallengeCache?.Invalidate(prior.Id);
        }
        CacheChallenge(challenge, user);

        _logger.LogInformation(
            "MFA challenge {ChallengeId} issued for {EmployeeNumber} ({DeviceName})",
            challenge.Id, user.EmployeeNumber, challenge.DeviceName);

        // SEC-09: the available methods are revealed only after the password was verified
        var methods = HasActiveTotp(user)
            ? new List<string> { MfaMethods.Totp, MfaMethods.Email }
            : new List<string> { MfaMethods.Email };

        var response = new AuthResponseDTO
        {
            RequiresMfa = true,
            MfaChallengeId = challenge.Id,
            MfaChallengeToken = challengeToken,
            MaskedEmail = MaskEmail(user.Email),
            MfaExpiresAt = challenge.ExpiresAt,
            RemainingSeconds = _mfaSettings.EffectiveOtpLifetimeSeconds,
            ResendCooldownSeconds = _mfaSettings.EffectiveResendCooldownSeconds,
            AvailableMfaMethods = methods,
            EmailCodeSent = false,
            AllowedSystems = user.AllowedSystems ?? "STARS"
        };

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Password verified. Choose how to verify your sign-in.");
    }

    private async Task<ApiResponseDTO<AuthResponseDTO>> RegisterFailedOtpAttemptAsync(
        User user, MfaChallenge challenge, string fullName, string? ipAddress, DateTime now, bool totpReplay = false)
    {
        var maxAttempts = _mfaSettings.EffectiveMaxConsecutiveFailedAttempts;
        user.MfaConsecutiveFailedAttempts++;
        user.UpdatedAt = now;

        if (user.MfaConsecutiveFailedAttempts >= maxAttempts)
        {
            var lockedUntil = now.AddMinutes(_mfaSettings.EffectiveLockoutDurationMinutes);
            user.MfaLockedUntil = lockedUntil;
            challenge.Status = MfaChallengeStatus.LockedOut;

            _auditLogService.StageLog(
                user.Id,
                AuditActionType.Update,
                "User",
                user.Id,
                ipAddress,
                $"Sign-in verification locked for {_mfaSettings.EffectiveLockoutDurationMinutes} minutes after {user.MfaConsecutiveFailedAttempts} consecutive invalid codes",
                "Authentication");

            try
            {
                await _db.SaveChangesAsync();
            }
            catch (DbUpdateConcurrencyException)
            {
                _db.ChangeTracker.Clear();
                return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);
            }

            CacheChallenge(challenge, user);
            _logger.LogWarning("MFA locked for {EmployeeNumber} after {Attempts} invalid codes", user.EmployeeNumber, user.MfaConsecutiveFailedAttempts);
            return MfaLockedFailure<AuthResponseDTO>(lockedUntil, now);
        }

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            totpReplay
                ? $"Reused authenticator app code rejected ({user.MfaConsecutiveFailedAttempts} of {maxAttempts})"
                : $"Invalid sign-in verification code entered ({user.MfaConsecutiveFailedAttempts} of {maxAttempts})",
            "Authentication");

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            _db.ChangeTracker.Clear();
            return ApiResponseDTO<AuthResponseDTO>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);
        }

        var remaining = maxAttempts - user.MfaConsecutiveFailedAttempts;
        var failure = totpReplay
            ? ApiResponseDTO<AuthResponseDTO>.Failure(
                $"This authenticator code was already used. Wait for the next code in your app. {remaining} attempt(s) remaining.",
                MfaCodeTotpAlreadyUsed)
            : ApiResponseDTO<AuthResponseDTO>.Failure(
                $"Invalid verification code. {remaining} attempt(s) remaining.",
                MfaCodeInvalidCode);
        failure.RemainingAttempts = remaining;
        return failure;
    }

    private ApiResponseDTO<T>? RejectFromCache<T>(Guid challengeId, string tokenHash, DateTime now, string method)
    {
        var cached = _mfaChallengeCache?.Get(challengeId);
        if (cached is null)
            return null;

        if (!ConstantTimeEquals(cached.ChallengeTokenHash, tokenHash))
            return ApiResponseDTO<T>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid);

        // LockedOut needs the user's lockout end time, so it is answered from the database
        if (cached.Status == MfaChallengeStatus.LockedOut)
            return null;

        if (cached.Status != MfaChallengeStatus.Pending)
            return TerminalStatusFailure<T>(cached.Status);

        if (cached.ExpiresAt <= now)
            return ExpiredFailure<T>();

        if (method == MfaMethods.Totp && !cached.TotpEnabled)
            return TotpNotEnabledFailure<T>();

        if (method == MfaMethods.Email && !cached.EmailCodeSent)
            return EmailNotSentFailure<T>();

        return null;
    }

    private static ApiResponseDTO<T> TotpNotEnabledFailure<T>() => ApiResponseDTO<T>.Failure(
        "Authenticator app verification is not set up for this account. Send a code to your email instead.",
        MfaCodeTotpNotEnabled);

    private static ApiResponseDTO<T> EmailNotSentFailure<T>() => ApiResponseDTO<T>.Failure(
        "No email code has been sent for this sign-in yet. Choose \"Send code to email\" first.",
        MfaCodeEmailNotSent);

    private static ApiResponseDTO<T> ChallengeWindowExpiredFailure<T>() => ApiResponseDTO<T>.Failure(
        "This verification request has expired. Please sign in again.", MfaCodeExpired);

    /// <summary>Lower-cases the requested method; null/blank means "email" for older clients, unknown values are rejected.</summary>
    private static string? NormalizeMfaMethod(string? method)
    {
        if (string.IsNullOrWhiteSpace(method))
            return MfaMethods.Email;

        return method.Trim().ToLowerInvariant() switch
        {
            MfaMethods.Totp => MfaMethods.Totp,
            MfaMethods.Email => MfaMethods.Email,
            _ => null
        };
    }

    private static bool HasActiveTotp(User user) =>
        user.IsTotpEnabled && !string.IsNullOrEmpty(user.TotpSecretEncrypted);

    /// <summary>Decrypts a secret bound to the user's id; never throws and never exposes why it failed.</summary>
    private bool TryDecryptTotpSecret(Guid userId, string? protectedPayload, out byte[] secret)
    {
        try
        {
            return _totpSecretProtector.Value.TryUnprotect(userId, protectedPayload, out secret);
        }
        catch (InvalidOperationException ex)
        {
            // Misconfigured master key: TOTP is unavailable, email OTP still works
            _logger.LogError(ex, "TOTP secret protector is not configured");
            secret = Array.Empty<byte>();
            return false;
        }
    }

    private static ApiResponseDTO<T>? RejectByChallengeState<T>(MfaChallenge challenge, DateTime now)
    {
        if (challenge.Status != MfaChallengeStatus.Pending || challenge.ConsumedAt.HasValue)
            return TerminalStatusFailure<T>(challenge.ConsumedAt.HasValue ? MfaChallengeStatus.Verified : challenge.Status);

        if (challenge.ExpiresAt <= now)
            return ExpiredFailure<T>();

        return null;
    }

    private static ApiResponseDTO<T> TerminalStatusFailure<T>(string status) => status switch
    {
        MfaChallengeStatus.Verified => ApiResponseDTO<T>.Failure(
            "This verification code has already been used. Please sign in again.", MfaCodeAlreadyUsed),
        MfaChallengeStatus.Expired => ApiResponseDTO<T>.Failure(
            "This verification code has expired. Please sign in again.", MfaCodeExpired),
        MfaChallengeStatus.Cancelled => ApiResponseDTO<T>.Failure(
            "This verification request was cancelled. Please sign in again.", MfaCodeChallengeCancelled),
        MfaChallengeStatus.LockedOut => ApiResponseDTO<T>.Failure(
            "Too many invalid verification codes. Please sign in again later.", MfaCodeLocked),
        _ => ApiResponseDTO<T>.Failure(InvalidChallengeMessage, MfaCodeChallengeInvalid)
    };

    private static ApiResponseDTO<T> ExpiredFailure<T>() => ApiResponseDTO<T>.Failure(
        "This verification code has expired. Request a new code or sign in again.", MfaCodeExpired);

    private static ApiResponseDTO<T> MfaLockedFailure<T>(DateTime lockedUntil, DateTime now)
    {
        var seconds = Math.Max(1, (int)Math.Ceiling((lockedUntil - now).TotalSeconds));
        var minutes = (int)Math.Ceiling(seconds / 60.0);
        var failure = ApiResponseDTO<T>.Failure(
            $"Too many invalid verification codes. Please try again in {minutes} minute(s).",
            MfaCodeLocked);
        failure.RetryAfterSeconds = seconds;
        return failure;
    }

    private static ApiResponseDTO<MfaResendResponseDTO>? RejectResendThrottle(
        DateTime resendAvailableAt, int resendCount, int maxResends, DateTime now)
    {
        if (resendCount >= maxResends)
        {
            return ApiResponseDTO<MfaResendResponseDTO>.Failure(
                "You have reached the maximum number of code resends. Please sign in again.",
                MfaCodeMaxResends);
        }

        if (resendAvailableAt > now)
        {
            var wait = Math.Max(1, (int)Math.Ceiling((resendAvailableAt - now).TotalSeconds));
            var failure = ApiResponseDTO<MfaResendResponseDTO>.Failure(
                $"Please wait {wait} second(s) before requesting a new code.",
                MfaCodeResendCooldown);
            failure.RetryAfterSeconds = wait;
            return failure;
        }

        return null;
    }

    /// <summary>
    /// Caches the challenge's hot-path view. TotpEnabled comes from <paramref name="user"/> when it is loaded,
    /// otherwise it is carried over from the existing entry (only terminal states are cached without a user).
    /// </summary>
    private void CacheChallenge(MfaChallenge challenge, User? user = null)
    {
        if (_mfaChallengeCache is null)
            return;

        var totpEnabled = user is not null
            ? HasActiveTotp(user)
            : _mfaChallengeCache.Get(challenge.Id)?.TotpEnabled ?? false;

        _mfaChallengeCache.Set(new MfaChallengeCacheSnapshot(
            challenge.Id,
            challenge.UserId,
            challenge.ChallengeTokenHash,
            challenge.Status,
            challenge.ExpiresAt,
            challenge.ResendAvailableAt,
            challenge.ResendCount,
            EmailCodeSent: challenge.EmailOtpSentAt.HasValue || !string.IsNullOrEmpty(challenge.OtpCodeHash),
            TotpEnabled: totpEnabled));
    }

    private async System.Threading.Tasks.Task DispatchMfaOtpEmailAsync(User user, string fullName, string otpCode, MfaChallenge challenge)
    {
        var expiresInMinutes = (int)Math.Ceiling(_mfaSettings.EffectiveOtpLifetimeSeconds / 60.0);

        // SEC-18: the OTP is never written to logs; failures log only the challenge id
        if (_emailQueue != null)
        {
            try
            {
                await _emailQueue.EnqueueAsync(EmailQueueItem.CreateMfaOtp(
                    user.Email, fullName, otpCode, expiresInMinutes, challenge.DeviceName, challenge.Location));
                return;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to queue MFA email for challenge {ChallengeId}; sending directly", challenge.Id);
            }
        }

        try
        {
            await _emailService.SendMfaOtpEmailAsync(
                user.Email, fullName, otpCode, expiresInMinutes, challenge.DeviceName, challenge.Location);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to send MFA email for challenge {ChallengeId}", challenge.Id);
        }
    }

    /// <summary>Uniform 6-digit code from the OS CSPRNG (no modulo bias).</summary>
    private static string GenerateOtpCode() => RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6");

    private static bool IsWellFormedOtp(string code) => code.Length == 6 && code.All(char.IsAsciiDigit);

    /// <summary>HMAC-SHA256 keyed with the JWT secret and bound to the challenge id (SEC-06).</summary>
    private string ComputeOtpHmac(Guid challengeId, string otpCode)
    {
        var key = Encoding.UTF8.GetBytes(_jwtSettings.SecretKey);
        var payload = Encoding.UTF8.GetBytes($"{challengeId:N}:{otpCode}");
        return Convert.ToHexString(HMACSHA256.HashData(key, payload));
    }

    internal static string MaskEmail(string? email)
    {
        if (string.IsNullOrWhiteSpace(email))
            return string.Empty;

        var at = email.IndexOf('@');
        if (at <= 0)
            return "***";

        var local = email[..at];
        var domain = email[at..];
        var masked = local.Length <= 2
            ? $"{local[0]}***"
            : $"{local[0]}***{local[^1]}";
        return masked + domain;
    }

    private static string Truncate(string? value, int maxLength, string fallback)
    {
        if (string.IsNullOrWhiteSpace(value))
            return fallback;
        return value.Length <= maxLength ? value : value[..maxLength];
    }

    private (UserSession Session, string RefreshToken) AddUserSession(
        User user, string deviceName, string deviceType, string browser, string operatingSystem,
        string? ipAddress, string location, DateTime now)
    {
        // Concurrent sessions are allowed: each successful sign-in gets its own UserSession
        var refreshToken = GenerateRefreshToken();
        var refreshTokenHash = TokenHasher.HashToken(refreshToken);
        var refreshExpiry = now.AddDays(_jwtSettings.RefreshTokenExpirationInDays);

        var session = new UserSession
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            RefreshTokenHash = refreshTokenHash,
            RefreshTokenExpiry = refreshExpiry,
            DeviceName = deviceName,
            DeviceType = deviceType,
            Browser = browser,
            OperatingSystem = operatingSystem,
            IpAddress = ipAddress,
            Location = location,
            CreatedAt = now,
            LastActivityAt = now
        };
        _db.UserSessions.Add(session);

        // Keep User columns synchronized for backward compatibility (SEC-08 / presence)
        user.ActiveSessionId = session.Id;
        user.RefreshToken = refreshTokenHash;
        user.RefreshTokenExpiry = refreshExpiry;
        user.LastActivityAt = now;
        ClearLoginLockoutState(user);

        return (session, refreshToken);
    }

    private void WarmSessionCache(User user, Guid sessionId, DateTime now)
    {
        // Add the new session to the cached map; never replace it. Replacing it dropped every other
        // device's sid, so their next request got 401 SESSION_REVOKED although their rows were active.
        // With no cached entry, the middleware rebuilds the full map from UserSessions on the next request.
        _sessionStateCache?.AddOrUpdateSession(user.Id, sessionId, now);
        _sessionStateCache?.BumpSessionsVersion(user.Id);
    }

    // ---- New sign-in security alert (NIST SP 800-63B, OWASP Authentication Cheat Sheet) ----
    // Every authorised sign-in stages a SecurityAlert notification in the same SaveChanges as the session
    // (no extra round trip), so the Security & Logins history stays complete. After the save, and only when
    // other sessions were already signed in, RecordLoginAlert puts it in ISessionStateCache targeted at exactly
    // those sessions (they pick it up on their next GET /api/Auth/ping without touching the database) and the
    // owner gets an out-of-band email. A solo sign-in writes no alert and sends no email, so nobody is ever
    // warned about their own sign-in.

    public const string LoginAlertTitle = "New sign-in to your account";

    private LoginAlertEvent StageLoginSecurityNotification(User user, UserSession session, string signInMethod, DateTime now)
    {
        var deviceName = Truncate(session.DeviceName, 100, "Unknown device");
        var browser = Truncate(session.Browser, 60, "Unknown browser");
        var operatingSystem = Truncate(session.OperatingSystem, 60, "Unknown OS");
        var location = Truncate(session.Location, 160, "Approximate location unavailable");
        var ipAddress = Truncate(session.IpAddress, 64, "unknown IP");

        var message =
            $"Your account was signed in on {deviceName} ({browser} on {operatingSystem}) from {location} " +
            $"(IP {ipAddress}) at {now:yyyy-MM-dd HH:mm} UTC using {signInMethod}. " +
            "If this wasn't you, review your active sessions, sign out any device you don't recognise and change your password.";

        var notification = new Notification
        {
            Id = Guid.NewGuid(),
            RecipientId = user.Id,
            Type = NotificationType.SecurityAlert,
            Title = LoginAlertTitle,
            Message = message.Length > 1000 ? message[..1000] : message,
            RelatedTaskId = null,
            IsRead = false,
            CreatedAt = now
        };
        _db.Notifications.Add(notification);

        return new LoginAlertEvent(
            notification.Id, session.Id, notification.Title, notification.Message, deviceName, location, now);
    }

    /// <summary>
    /// Publishes the alert to the sessions that were signed in before <paramref name="session"/> and queues the
    /// new sign-in email. Returns the alert id for the response, or null on a solo sign-in (nothing published).
    /// </summary>
    private async Task<Guid?> PublishLoginAlertAsync(
        User user, UserSession session, LoginAlertEvent alert, string fullName, string signInMethod, DateTime now)
    {
        var otherSessionIds = await ResolveOtherActiveSessionIdsAsync(user.Id, session.Id, now);
        if (otherSessionIds.Count == 0)
            return null;

        _sessionStateCache?.RecordLoginAlert(user.Id, alert with { TargetSessionIds = otherSessionIds });
        await EnqueueNewSignInAlertEmailAsync(user, session, fullName, signInMethod, now);
        return alert.NotificationId;
    }

    /// <summary>
    /// Live sessions of the user other than <paramref name="excludeSessionId"/>. Reads the cached session map
    /// (no database access); only when it is not cached runs one query on IX_UserSessions_UserId_RevokedAt.
    /// </summary>
    private async Task<HashSet<Guid>> ResolveOtherActiveSessionIdsAsync(Guid userId, Guid excludeSessionId, DateTime now)
    {
        var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);

        var cachedSessions = _sessionStateCache?.Get(userId)?.ActiveSessions;
        if (cachedSessions != null)
        {
            return cachedSessions
                .Where(s => s.Key != excludeSessionId && s.Value >= inactivityCutoff)
                .Select(s => s.Key)
                .ToHashSet();
        }

        var ids = await _db.UserSessions
            .AsNoTracking()
            .Where(s => s.UserId == userId
                        && s.Id != excludeSessionId
                        && s.RevokedAt == null
                        && s.RefreshTokenExpiry > now
                        && s.LastActivityAt >= inactivityCutoff)
            .Select(s => s.Id)
            .ToListAsync();
        return ids.ToHashSet();
    }

    /// <summary>
    /// Queues the new sign-in email (never awaited on SMTP). Sent only to a verified address of an active,
    /// non-archived account; a failure is logged and never fails the sign-in. Holds no token (SEC-18).
    /// </summary>
    private async System.Threading.Tasks.Task EnqueueNewSignInAlertEmailAsync(User user, UserSession session, string fullName, string signInMethod, DateTime now)
    {
        if (!user.IsEmailVerified || user.IsDeactivated || user.IsArchived || string.IsNullOrWhiteSpace(user.Email))
            return;

        var toEmail = user.Email;
        var userId = user.Id;
        var deviceName = Truncate(session.DeviceName, 100, "Unknown device");
        var browser = Truncate(session.Browser, 60, "Unknown browser");
        var operatingSystem = Truncate(session.OperatingSystem, 60, "Unknown OS");
        var location = Truncate(session.Location, 160, "Approximate location unavailable");
        var ipAddress = DisplayIp(session.IpAddress);
        var method = string.IsNullOrEmpty(signInMethod) ? "Password" : char.ToUpperInvariant(signInMethod[0]) + signInMethod[1..];

        if (_emailQueue != null)
        {
            try
            {
                await _emailQueue.EnqueueAsync(EmailQueueItem.CreateNewSignInAlert(
                    toEmail, fullName, deviceName, browser, operatingSystem, location, ipAddress, method, now));
                return;
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to queue new sign-in alert for user {UserId}; sending directly", userId);
            }
        }

        // No queue (legacy wiring): send in the background so the login response never waits on SMTP
        _ = System.Threading.Tasks.Task.Run(async () =>
        {
            try
            {
                await _emailService.SendNewSignInAlertEmailAsync(
                    toEmail, fullName, deviceName, browser, operatingSystem, location, ipAddress, method, now);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to send new sign-in alert for user {UserId}", userId);
            }
        });
    }

    // ---- Trusted devices ("Remember this device", TrustedDeviceSettings) ----
    // Split-token cookie "{selector}.{validator}" (OWASP), SHA-256(validator) at rest compared in constant
    // time, rotation on every use with reuse detection (IETF RFC 9700 §4.14.2), 30-day absolute lifetime,
    // Browser + OS binding and a bounded number of devices per user (OWASP ASVS v4.0.3 §3.3).
    // SEC-18: tokens and validator hashes never reach an audit entry or a log line.

    public const string TrustedDeviceCodeNotFound = "TRUSTED_DEVICE_NOT_FOUND";

    private const string TrustedDeviceModule = "Authentication";

    /// <summary>
    /// Outcome of checking a trusted-device cookie jar at sign-in: <see cref="Device"/> is set when the second
    /// factor may be skipped; <see cref="ClearCookie"/> asks the controller to delete a cookie with no live token
    /// left. <see cref="UpdatedCookieValue"/> is the jar without its dead tokens: with a device, the jar the rotated
    /// token is written into; without one, set only when the jar changed and other tokens remain.
    /// </summary>
    private readonly record struct TrustedDeviceEvaluation(TrustedDevice? Device, bool ClearCookie, string? UpdatedCookieValue = null)
    {
        /// <summary>No usable cookie, or only other users' trust on a shared browser: leave it in place.</summary>
        public static TrustedDeviceEvaluation Ignore => default;

        /// <summary>Malformed, unknown, revoked, expired or compromised, with nothing else left: delete the cookie.</summary>
        public static TrustedDeviceEvaluation Reject => new(null, true);
    }

    private sealed record IssuedTrustedDevice(TrustedDevice Device, string CookieValue, IReadOnlyList<TrustedDevice> Evicted);

    /// <summary>
    /// Validates the browser's cookie jar (one token per account that trusts this browser). Pass 1 settles every
    /// token it can from <see cref="ITrustedDeviceCache"/> without PostgreSQL: other users' live tokens are skipped,
    /// this user's revoked or expired ones are marked dead. Pass 2 loads all remaining selectors in one indexed
    /// query (Npgsql: WHERE "Selector" = ANY(@p) on IX_TrustedDevices_Selector), so k tokens never cost k queries.
    /// Mismatches revoke the device and stage a security alert; the caller's SaveChanges persists them. Dead tokens
    /// leave the jar one by one; other accounts' live tokens are never touched (RC-1, RC-2).
    /// </summary>
    private async Task<TrustedDeviceEvaluation> EvaluateTrustedDeviceAsync(
        User user, string? trustedDeviceToken, ParsedDeviceInfo deviceInfo, string? ipAddress, DateTime now)
    {
        // No cookie: no cache lookup and no query
        if (!_trustedDeviceSettings.Enabled)
            return TrustedDeviceEvaluation.Ignore;

        if (string.IsNullOrEmpty(trustedDeviceToken))
        {
            LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.NoCookie, user.Id, null, LogLevel.Debug);
            return TrustedDeviceEvaluation.Ignore;
        }

        // EC-16 / EC-MA11: malformed or tampered segments are dropped before any cache or database work
        var maxTokens = _trustedDeviceSettings.EffectiveMaxTokensPerBrowser;
        var entries = TrustedDeviceTokenHelper.ParseCookieJar(trustedDeviceToken, maxTokens, out _);
        if (entries.Count == 0)
        {
            LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.MalformedCookie, user.Id, null);
            return TrustedDeviceEvaluation.Reject;
        }

        HashSet<string>? dead = null;
        List<string>? lookup = null;
        var crossUser = false;

        // Pass 1, newest token first. EC-17: revoked, expired and other users' selectors are settled from memory
        for (var i = entries.Count - 1; i >= 0; i--)
        {
            var selector = entries[i].Selector;
            if (_trustedDeviceCache is not null && _trustedDeviceCache.TryGet(selector, out var cached))
            {
                // EC-05: another user's token on a shared browser is skipped and their trust is left intact
                if (cached.UserId != user.Id)
                {
                    crossUser = true;
                    continue;
                }

                if (cached.IsRevoked)
                {
                    LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.CacheRevoked, user.Id, cached.DeviceId);
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
                    continue;
                }

                if (cached.ExpiresAt <= now)
                {
                    LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.CacheExpired, user.Id, cached.DeviceId);
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
                    continue;
                }
            }

            (lookup ??= new List<string>(entries.Count)).Add(selector);
        }

        // Pass 2: at most one query, and none when the cache settled every token
        TrustedDevice? matched = null;
        if (lookup is not null)
        {
            var rows = lookup.Count == 1
                ? await _db.TrustedDevices.Where(d => d.Selector == lookup[0]).ToListAsync()
                : await _db.TrustedDevices.Where(d => lookup.Contains(d.Selector)).ToListAsync();
            var rowsBySelector = rows.ToDictionary(d => d.Selector, StringComparer.Ordinal);

            foreach (var selector in lookup)
            {
                if (!rowsBySelector.TryGetValue(selector, out var device))
                {
                    _trustedDeviceCache?.MarkRevoked(selector, user.Id);
                    LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.NotFound, user.Id, null);
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
                    continue;
                }

                if (device.UserId != user.Id)
                {
                    if (device.RevokedAt is null && device.ExpiresAt > now)
                        CacheTrustedDevice(device);
                    crossUser = true;
                    continue;
                }

                if (device.RevokedAt.HasValue)
                {
                    _trustedDeviceCache?.MarkRevoked(device.Selector, device.UserId, device.ExpiresAt);
                    LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.DbRevoked, user.Id, device.Id);
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
                    continue;
                }

                // EC-04 / EC-MA12: the 30-day lifetime is absolute; use (by anyone on this browser) never extends it
                if (device.ExpiresAt <= now)
                {
                    LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.DbExpired, user.Id, device.Id);
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
                    continue;
                }

                // The newest valid token of this user wins; an older one of the same user is left as it is
                if (matched is not null)
                    continue;

                var validator = entries.First(e => e.Selector == selector).Validator;
                if (ValidateOwnTrustedDevice(user, device, validator, deviceInfo, ipAddress, now))
                    matched = device;
                else
                    (dead ??= new HashSet<string>(StringComparer.Ordinal)).Add(selector);
            }
        }

        // Only dead tokens leave the jar; every other account's token stays where it is
        var remaining = dead is null ? entries : entries.Where(e => !dead.Contains(e.Selector)).ToList();
        var normalizedJar = TrustedDeviceTokenHelper.FormatCookieJar(remaining, maxTokens);

        if (matched is not null)
            return new TrustedDeviceEvaluation(matched, false, normalizedJar);

        if (crossUser)
            LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.CrossUser, user.Id, null);

        if (normalizedJar is null)
            return TrustedDeviceEvaluation.Reject;

        // Unchanged jar (e.g. only other users' live tokens): no Set-Cookie at all
        return string.Equals(normalizedJar, trustedDeviceToken, StringComparison.Ordinal)
            ? TrustedDeviceEvaluation.Ignore
            : new TrustedDeviceEvaluation(null, false, normalizedJar);
    }

    /// <summary>
    /// Checks one live device of <paramref name="user"/> against the presented validator and the browser binding.
    /// On a mismatch the device is revoked (alert staged, the caller saves) and false is returned.
    /// </summary>
    private bool ValidateOwnTrustedDevice(
        User user, TrustedDevice device, string validator, ParsedDeviceInfo deviceInfo, string? ipAddress, DateTime now)
    {
        // EC-03: a known selector with the wrong validator is a replayed (already rotated) or forged cookie.
        // EC-E01 / EC-E02: the immediately preceding validator stays valid for the short rotation grace
        // window, so a lost Set-Cookie or a second tab does not self-revoke the device. Anything else, or
        // the previous validator after the window, still revokes (IETF RFC 9700 §4.14.2).
        var matchedCurrent = TrustedDeviceTokenHelper.ValidatorMatches(validator, device.ValidatorHash);
        var matchedGrace = !matchedCurrent && MatchesPreviousValidatorWithinGrace(device, validator, now);
        if (!matchedCurrent && !matchedGrace)
        {
            RevokeCompromisedTrustedDevice(
                device, TrustedDeviceRevokedReasons.TokenMismatch, "authn_trusted_device_mismatch",
                "presented an invalid or previously used token", ipAddress, now);
            LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.TokenMismatch, user.Id, device.Id, LogLevel.Warning);
            return false;
        }

        // EC-06 / EC-E05: the cookie was copied to another browser family or operating system (also inside the grace window)
        if (_trustedDeviceSettings.EnforceDeviceBinding && !MatchesDeviceBinding(device, deviceInfo))
        {
            RevokeCompromisedTrustedDevice(
                device, TrustedDeviceRevokedReasons.DeviceMismatch, "authn_trusted_device_context_mismatch",
                $"was presented from a different browser or operating system ({deviceInfo.Browser} on {deviceInfo.OperatingSystem})",
                ipAddress, now);
            LogTrustedDeviceDiagnostic(TrustedDeviceDiagnosticReasons.DeviceMismatch, user.Id, device.Id, LogLevel.Warning);
            return false;
        }

        if (matchedGrace)
        {
            _logger.LogInformation(
                "Trusted device {DeviceId} accepted via rotation grace window ({TrustedDeviceReason})",
                device.Id, TrustedDeviceDiagnosticReasons.GraceRetrySuccess);
        }

        return true;
    }

    /// <summary>
    /// Expiry of a cookie jar that holds other accounts' tokens: the newest trust horizon any of them can have
    /// (now + the clamped trust duration, at most 30 days). Each device's server-side ExpiresAt stays absolute.
    /// </summary>
    private DateTime TrustedDeviceJarHorizon(DateTime now) =>
        DateTime.SpecifyKind(now.AddDays(_trustedDeviceSettings.EffectiveTrustDurationDays), DateTimeKind.Utc);

    /// <summary>The jar horizon when <paramref name="cookieValue"/> holds more than one token; null keeps the device's own expiry.</summary>
    private DateTime? SharedJarCookieExpiresAt(string? cookieValue, DateTime now) =>
        cookieValue is not null && cookieValue.Contains(TrustedDeviceTokenHelper.JarSeparator)
            ? TrustedDeviceJarHorizon(now)
            : null;

    /// <summary>
    /// True when <paramref name="validator"/> is the immediately preceding (rotated-out) validator and its
    /// grace window is still open. Disabled when the configured window is 0.
    /// </summary>
    private bool MatchesPreviousValidatorWithinGrace(TrustedDevice device, string validator, DateTime now) =>
        _trustedDeviceSettings.EffectiveRotationGraceWindowSeconds > 0
        && !string.IsNullOrEmpty(device.PreviousValidatorHash)
        && device.PreviousValidatorExpiresAt.HasValue
        && device.PreviousValidatorExpiresAt.Value > now
        && TrustedDeviceTokenHelper.ValidatorMatches(validator, device.PreviousValidatorHash);

    /// <summary>
    /// Non-sensitive reason codes for why a trusted-device cookie did or did not skip MFA. They make
    /// browser-specific fallbacks visible in server logs (OWASP Logging Cheat Sheet; NIST SP 800-53 AU-2)
    /// and never carry a token, selector or hash (SEC-18), nor reach the client (SEC-09).
    /// </summary>
    public static class TrustedDeviceDiagnosticReasons
    {
        public const string NoCookie = "NoCookie";
        public const string MalformedCookie = "MalformedCookie";
        public const string CacheRevoked = "CacheRevoked";
        public const string CacheExpired = "CacheExpired";
        public const string CrossUser = "CrossUser";
        public const string NotFound = "NotFound";
        public const string DbRevoked = "DbRevoked";
        public const string DbExpired = "DbExpired";
        public const string TokenMismatch = "TokenMismatch";
        public const string DeviceMismatch = "DeviceMismatch";
        public const string GraceRetrySuccess = "GraceRetrySuccess";
    }

    private void LogTrustedDeviceDiagnostic(string reason, Guid userId, Guid? deviceId, LogLevel level = LogLevel.Information)
    {
        if (!_logger.IsEnabled(level))
            return;

        _logger.Log(
            level,
            "Trusted device not used for user {UserId}: {TrustedDeviceReason} (device {DeviceId}); verification required",
            userId, reason, deviceId);
    }

    /// <summary>Browser family and OS must match the ones recorded at issuance (IP is audited, not bound).</summary>
    private static bool MatchesDeviceBinding(TrustedDevice device, ParsedDeviceInfo deviceInfo) =>
        string.Equals(device.Browser, Truncate(deviceInfo.Browser, 60, "Unknown Browser"), StringComparison.OrdinalIgnoreCase)
        && string.Equals(device.OperatingSystem, Truncate(deviceInfo.OperatingSystem, 60, "Unknown OS"), StringComparison.OrdinalIgnoreCase);

    private void RevokeCompromisedTrustedDevice(
        TrustedDevice device, string reason, string alertCode, string detail, string? ipAddress, DateTime now)
    {
        TrustedDeviceRevocation.Revoke(device, _trustedDeviceCache, reason, now);

        _auditLogService.StageLog(
            device.UserId,
            AuditActionType.BlockedAction,
            "TrustedDevice",
            device.Id,
            ipAddress,
            $"Security Alert ({alertCode}): Trusted device {device.DeviceName} {detail} from IP {DisplayIp(ipAddress)}. " +
            "Device trust revoked; sign-in verification required.",
            TrustedDeviceModule);

        _logger.LogWarning(
            "Trusted device {DeviceId} of user {UserId} revoked: {Reason}", device.Id, device.UserId, reason);
    }

    /// <summary>
    /// EC-02: signs in without a second factor, rotating the validator (the absolute ExpiresAt is kept)
    /// and creating the session in one SaveChanges. EC-MA01 / EC-MA02: the rotated token replaces the old one
    /// inside <paramref name="normalizedJar"/> as the most recently used entry; other accounts' tokens stay.
    /// </summary>
    private async Task<ApiResponseDTO<AuthResponseDTO>> CompleteTrustedDeviceLoginAsync(
        User user, TrustedDevice device, ParsedDeviceInfo deviceInfo, string? ipAddress, string location,
        string fullName, DateTime now, string? presentedCookie = null, string? normalizedJar = null)
    {
        string? rotatedCookieValue = null;
        if (_trustedDeviceSettings.RotateTokenOnUse)
        {
            var rotated = TrustedDeviceTokenHelper.GenerateRotatedValidator(device.Selector);
            // Only the immediately preceding hash is kept, and only for the grace window
            var graceSeconds = _trustedDeviceSettings.EffectiveRotationGraceWindowSeconds;
            if (graceSeconds > 0)
            {
                device.PreviousValidatorHash = device.ValidatorHash;
                device.PreviousValidatorExpiresAt = now.AddSeconds(graceSeconds);
            }
            else
            {
                device.PreviousValidatorHash = null;
                device.PreviousValidatorExpiresAt = null;
            }

            device.ValidatorHash = rotated.ValidatorHash;
            rotatedCookieValue = TrustedDeviceTokenHelper.UpsertToken(
                normalizedJar, rotated.CookieValue, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser);
        }
        else if (normalizedJar is not null && !string.IsNullOrEmpty(presentedCookie)
                 && !string.Equals(normalizedJar, presentedCookie, StringComparison.Ordinal))
        {
            // Nothing rotates, but dead or malformed tokens still leave the jar
            rotatedCookieValue = normalizedJar;
        }

        device.LastUsedAt = now;
        if (!string.IsNullOrWhiteSpace(ipAddress))
            device.IpAddress = Truncate(ipAddress, 64, string.Empty);
        device.Location = Truncate(location, 160, "Approximate location unavailable");

        var (session, refreshToken) = AddUserSession(
            user, deviceInfo.DeviceName, deviceInfo.DeviceType, deviceInfo.Browser, deviceInfo.OperatingSystem,
            ipAddress, location, now);
        session.TrustedDeviceId = device.Id;

        var accessToken = GenerateJwtToken(user, session.Id);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "User",
            user.Id,
            ipAddress,
            $"User {fullName} logged in from {deviceInfo.DeviceName} (trusted device — MFA bypassed)",
            TrustedDeviceModule);

        const string signInMethod = "a password on a trusted device";
        var loginAlert = StageLoginSecurityNotification(user, session, signInMethod, now);

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            // ValidatorHash is a concurrency token: a simultaneous sign-in with the same cookie already
            // rotated it. Nothing is revoked; the browser keeps the winner's cookie.
            _db.ChangeTracker.Clear();
            return ApiResponseDTO<AuthResponseDTO>.Failure("Sign-in could not be completed. Please try again.");
        }

        CacheTrustedDevice(device);
        var loginAlertId = await PublishLoginAlertAsync(user, session, loginAlert, fullName, signInMethod, now);
        WarmSessionCache(user, session.Id, now);

        _logger.LogInformation(
            "User logged in with a trusted device: {EmployeeNumber} ({DeviceName})", user.EmployeeNumber, deviceInfo.DeviceName);

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName, session.Id);
        response.LoginAlertId = loginAlertId;
        response.TrustedDeviceUsed = true;
        response.TrustedDeviceExpiresAt = DateTime.SpecifyKind(device.ExpiresAt, DateTimeKind.Utc);
        response.IssuedTrustedDeviceCookieValue = rotatedCookieValue;
        response.IssuedTrustedDeviceCookieExpiresAt = SharedJarCookieExpiresAt(rotatedCookieValue, now);

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Login successful");
    }

    /// <summary>
    /// Stages a new trusted device for the browser that completed <paramref name="challenge"/>. EC-14: at the
    /// cap, the least recently used devices are revoked in the same save. The caller saves and, afterwards,
    /// updates the cache for the device and the evicted ones. EC-E09 / EC-MA09: when the browser already holds a
    /// valid token of an active device of the same user, that row is renewed in place instead (no duplicate, no
    /// eviction). EC-MA01 / EC-MA03 / EC-MA04: the issued token joins the browser's cookie jar as the most recently
    /// used entry; other accounts' tokens are kept and only the oldest leaves past the per-browser cap.
    /// </summary>
    private async Task<IssuedTrustedDevice> AddTrustedDeviceAsync(
        User user, MfaChallenge challenge, string? ipAddress, DateTime now, string? existingTrustedDeviceToken = null)
    {
        var maxDevices = _trustedDeviceSettings.EffectiveMaxDevicesPerUser;
        var trustDays = _trustedDeviceSettings.EffectiveTrustDurationDays;
        var maxTokens = _trustedDeviceSettings.EffectiveMaxTokensPerBrowser;

        // One indexed query tells which jar tokens are this user's (to renew or replace) and which are unknown
        var jar = TrustedDeviceTokenHelper.ParseCookieJar(existingTrustedDeviceToken, maxTokens, out _);
        var replacedSelectors = new HashSet<string>(StringComparer.Ordinal);
        TrustedDevice? renewable = null;
        if (jar.Count > 0)
        {
            var selectors = jar.Select(e => e.Selector).ToList();
            var rows = (await _db.TrustedDevices.Where(d => selectors.Contains(d.Selector)).ToListAsync())
                .ToDictionary(d => d.Selector, StringComparer.Ordinal);

            for (var i = jar.Count - 1; i >= 0; i--)
            {
                var entry = jar[i];
                if (!rows.TryGetValue(entry.Selector, out var row))
                {
                    replacedSelectors.Add(entry.Selector); // unknown: dead weight in the cookie
                    continue;
                }

                if (row.UserId != user.Id)
                    continue; // another account's trust on this browser is left alone

                // Every token of this user leaves the jar; the renewed or new one is appended as the newest
                replacedSelectors.Add(entry.Selector);
                if (renewable is null && IsRenewable(row, entry.Validator, now))
                    renewable = row;
            }
        }

        if (renewable is not null)
        {
            var renewed = RenewTrustedDevice(user, renewable, challenge, ipAddress, now, trustDays);
            return renewed with
            {
                CookieValue = TrustedDeviceTokenHelper.UpsertToken(
                    existingTrustedDeviceToken, renewed.CookieValue, maxTokens, replacedSelectors)
            };
        }

        var active = await _db.TrustedDevices
            .Where(d => d.UserId == user.Id && d.RevokedAt == null && d.ExpiresAt > now)
            .OrderBy(d => d.LastUsedAt)
            .ThenBy(d => d.CreatedAt)
            .ToListAsync();

        var evicted = active.Take(Math.Max(0, active.Count - maxDevices + 1)).ToList();
        foreach (var old in evicted)
        {
            old.RevokedAt = now;
            old.RevokedReason = TrustedDeviceRevokedReasons.DeviceLimitEvicted;
        }

        var token = TrustedDeviceTokenHelper.GenerateToken();
        var device = new TrustedDevice
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            Selector = token.Selector,
            ValidatorHash = token.ValidatorHash,
            DeviceName = challenge.DeviceName,
            DeviceType = challenge.DeviceType,
            Browser = challenge.Browser,
            OperatingSystem = challenge.OperatingSystem,
            IpAddress = string.IsNullOrWhiteSpace(ipAddress) ? null : Truncate(ipAddress, 64, string.Empty),
            Location = challenge.Location,
            CreatedAt = now,
            LastUsedAt = now,
            ExpiresAt = now.AddDays(trustDays)
        };
        _db.TrustedDevices.Add(device);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Create,
            "TrustedDevice",
            device.Id,
            ipAddress,
            $"Trusted device added: {device.DeviceName} (valid for {trustDays} days)" +
            (evicted.Count > 0
                ? $"; {evicted.Count} least recently used trusted device(s) removed (limit {maxDevices})"
                : string.Empty),
            TrustedDeviceModule);

        var cookieValue = TrustedDeviceTokenHelper.UpsertToken(
            existingTrustedDeviceToken, token.CookieValue, maxTokens, replacedSelectors);
        return new IssuedTrustedDevice(device, cookieValue, evicted);
    }

    /// <summary>
    /// Only an active device whose validator matches (current, or previous within the grace window) may be renewed;
    /// anything else falls back to a new row, so a bare or forged selector can never take over a device.
    /// </summary>
    private bool IsRenewable(TrustedDevice device, string validator, DateTime now) =>
        device.RevokedAt is null
        && device.ExpiresAt > now
        && (TrustedDeviceTokenHelper.ValidatorMatches(validator, device.ValidatorHash)
            || MatchesPreviousValidatorWithinGrace(device, validator, now));

    /// <summary>
    /// Renews the browser's own active device of <paramref name="user"/> after a fresh MFA ceremony: new validator
    /// for the same selector, a new 30-day lifetime from now and no grace validator. The caller saves.
    /// </summary>
    private IssuedTrustedDevice RenewTrustedDevice(
        User user, TrustedDevice device, MfaChallenge challenge, string? ipAddress, DateTime now, int trustDays)
    {
        var rotated = TrustedDeviceTokenHelper.GenerateRotatedValidator(device.Selector);
        device.ValidatorHash = rotated.ValidatorHash;
        device.PreviousValidatorHash = null;
        device.PreviousValidatorExpiresAt = null;
        device.DeviceName = challenge.DeviceName;
        device.DeviceType = challenge.DeviceType;
        device.Browser = challenge.Browser;
        device.OperatingSystem = challenge.OperatingSystem;
        if (!string.IsNullOrWhiteSpace(ipAddress))
            device.IpAddress = Truncate(ipAddress, 64, string.Empty);
        device.Location = challenge.Location;
        device.LastUsedAt = now;
        device.ExpiresAt = now.AddDays(trustDays);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "TrustedDevice",
            device.Id,
            ipAddress,
            $"Trusted device renewed: {device.DeviceName} (valid for {trustDays} days)",
            TrustedDeviceModule);

        return new IssuedTrustedDevice(device, rotated.CookieValue, Array.Empty<TrustedDevice>());
    }

    private void CacheTrustedDevice(TrustedDevice device) =>
        _trustedDeviceCache?.Set(new TrustedDeviceCacheEntry(
            device.Id,
            device.UserId,
            device.Selector,
            device.ValidatorHash,
            device.Browser,
            device.OperatingSystem,
            DateTime.SpecifyKind(device.ExpiresAt, DateTimeKind.Utc),
            PreviousValidatorHash: device.PreviousValidatorHash,
            PreviousValidatorExpiresAt: device.PreviousValidatorExpiresAt.HasValue
                ? DateTime.SpecifyKind(device.PreviousValidatorExpiresAt.Value, DateTimeKind.Utc)
                : null));

    /// <summary>Stages one audit entry for a bulk revocation triggered by a security event (none when nothing was revoked).</summary>
    private void StageTrustedDevicesRevokedLog(Guid? actorUserId, Guid userId, string? ipAddress, int count, string cause, string module)
    {
        if (count <= 0)
            return;

        _auditLogService.StageLog(
            actorUserId,
            AuditActionType.Update,
            "TrustedDevice",
            userId,
            ipAddress,
            $"{count} trusted device(s) revoked after {cause}; sign-in verification is required on those browsers",
            module);
    }

    public async Task<ApiResponseDTO<TrustedDevicesListResponseDTO>> GetTrustedDevicesAsync(
        Guid userId, string? currentDeviceToken = null, Guid? currentSessionId = null)
    {
        var now = DateTime.UtcNow;
        // EC-MA08: every account that trusts this browser sees "This device" on its own row
        var currentSelectors = TrustedDeviceTokenHelper
            .ParseCookieJar(currentDeviceToken, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser, out _)
            .Select(e => e.Selector)
            .ToList();

        var devices = await _db.TrustedDevices
            .AsNoTracking()
            .Where(d => d.UserId == userId && d.RevokedAt == null && d.ExpiresAt > now)
            .OrderByDescending(d => d.LastUsedAt)
            .Select(d => new TrustedDeviceItemDTO
            {
                Id = d.Id,
                DeviceName = d.DeviceName,
                DeviceType = d.DeviceType,
                Browser = d.Browser,
                OperatingSystem = d.OperatingSystem,
                IpAddress = d.IpAddress,
                Location = d.Location,
                CreatedAt = d.CreatedAt,
                LastUsedAt = d.LastUsedAt,
                ExpiresAt = d.ExpiresAt,
                IsCurrentDevice = currentSelectors.Contains(d.Selector)
            })
            .ToListAsync();

        // The trust cookie is host-locked, so a browser that signed in through another origin (Speedex
        // Portal SSO) never sends it here. The signed-in session then identifies the device instead.
        if (currentSessionId.HasValue && devices.Count > 0 && !devices.Any(d => d.IsCurrentDevice))
        {
            var session = await _db.UserSessions
                .AsNoTracking()
                .Where(s => s.Id == currentSessionId.Value && s.UserId == userId && s.RevokedAt == null)
                .Select(s => new { s.TrustedDeviceId, s.CreatedAt, s.Browser, s.OperatingSystem, s.DeviceType })
                .FirstOrDefaultAsync();

            var current = session is null
                ? null
                : session.TrustedDeviceId.HasValue
                    ? devices.FirstOrDefault(d => d.Id == session.TrustedDeviceId.Value)
                    // Sessions created before TrustedDeviceId existed: a trusted sign-in stamps the device's
                    // LastUsedAt with the session's CreatedAt, so an untrusted session never matches
                    : devices.FirstOrDefault(d =>
                        d.LastUsedAt == session.CreatedAt
                        && d.Browser == session.Browser
                        && d.OperatingSystem == session.OperatingSystem
                        && d.DeviceType == session.DeviceType);

            if (current is not null)
                current.IsCurrentDevice = true;
        }

        // Current device first; the rest keep the most-recently-used order (OrderBy is stable)
        devices = devices.OrderByDescending(d => d.IsCurrentDevice).ToList();

        return ApiResponseDTO<TrustedDevicesListResponseDTO>.Success(new TrustedDevicesListResponseDTO
        {
            Devices = devices,
            MaxTrustedDevices = _trustedDeviceSettings.EffectiveMaxDevicesPerUser,
            TrustDurationDays = _trustedDeviceSettings.EffectiveTrustDurationDays
        });
    }

    public async Task<ApiResponseDTO<bool>> RevokeTrustedDeviceAsync(
        Guid userId, Guid deviceId, string? ipAddress = null, string? currentDeviceToken = null,
        TrustedDeviceCookieMutation? cookieMutation = null)
    {
        var now = DateTime.UtcNow;
        var device = await _db.TrustedDevices
            .FirstOrDefaultAsync(d => d.Id == deviceId && d.UserId == userId && d.RevokedAt == null);

        if (device is null || device.ExpiresAt <= now)
            return ApiResponseDTO<bool>.Failure("Trusted device not found or already removed.", TrustedDeviceCodeNotFound);

        var isCurrentDevice = TrustedDeviceTokenHelper
            .ParseCookieJar(currentDeviceToken, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser, out _)
            .Exists(e => e.Selector == device.Selector);

        TrustedDeviceRevocation.Revoke(device, _trustedDeviceCache, TrustedDeviceRevokedReasons.UserRevoked, now);

        _auditLogService.StageLog(
            userId,
            AuditActionType.Update,
            "TrustedDevice",
            device.Id,
            ipAddress,
            $"Trusted device removed: {device.DeviceName}",
            TrustedDeviceModule);

        await _db.SaveChangesAsync();
        _sessionStateCache?.BumpSessionsVersion(userId);

        // EC-MA07: only this device's token leaves the cookie
        if (isCurrentDevice && cookieMutation is not null)
            StageTrustedDeviceCookieRemoval(cookieMutation, currentDeviceToken, new HashSet<string>(StringComparer.Ordinal) { device.Selector }, now);

        return ApiResponseDTO<bool>.Success(isCurrentDevice,
            "Trusted device removed. Signing in from it will require a verification code again.");
    }

    public async Task<ApiResponseDTO<int>> RevokeAllTrustedDevicesAsync(
        Guid userId, string? ipAddress = null, string? currentDeviceToken = null,
        TrustedDeviceCookieMutation? cookieMutation = null)
    {
        var now = DateTime.UtcNow;
        var revoked = await TrustedDeviceRevocation.RevokeAllActiveAsync(
            _db, _trustedDeviceCache, userId, TrustedDeviceRevokedReasons.UserRevokedAll, now);

        // EC-MA07: only this user's tokens leave the cookie; another account's trust on this browser stays
        if (cookieMutation is not null)
        {
            var jarSelectors = TrustedDeviceTokenHelper
                .ParseCookieJar(currentDeviceToken, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser, out _)
                .Select(e => e.Selector)
                .ToList();
            if (jarSelectors.Count > 0)
            {
                var ownSelectors = await _db.TrustedDevices
                    .AsNoTracking()
                    .Where(d => d.UserId == userId && jarSelectors.Contains(d.Selector))
                    .Select(d => d.Selector)
                    .ToListAsync();
                if (ownSelectors.Count > 0)
                    StageTrustedDeviceCookieRemoval(
                        cookieMutation, currentDeviceToken, new HashSet<string>(ownSelectors, StringComparer.Ordinal), now);
            }
        }

        if (revoked > 0)
        {
            _auditLogService.StageLog(
                userId,
                AuditActionType.Update,
                "TrustedDevice",
                userId,
                ipAddress,
                $"All trusted devices removed ({revoked})",
                TrustedDeviceModule);

            await _db.SaveChangesAsync();
            _sessionStateCache?.BumpSessionsVersion(userId);
        }

        return ApiResponseDTO<int>.Success(revoked,
            revoked > 0
                ? "All trusted devices removed. Every browser will require a verification code at the next sign-in."
                : "You have no trusted devices.");
    }

    /// <summary>
    /// Tells the controller to write the jar back without <paramref name="selectors"/>, or to delete the cookie
    /// when no token is left (RC-2: a revocation never wipes another account's trust on the same browser).
    /// </summary>
    private void StageTrustedDeviceCookieRemoval(
        TrustedDeviceCookieMutation mutation, string? currentJar, IReadOnlySet<string> selectors, DateTime now)
    {
        var remaining = TrustedDeviceTokenHelper.RemoveSelectors(
            currentJar, selectors, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser);
        if (remaining is null)
        {
            mutation.ClearCookie = true;
            return;
        }

        mutation.UpdatedCookieValue = remaining;
        mutation.ExpiresAtUtc = TrustedDeviceJarHorizon(now);
    }

    // ---- Authenticator app (RFC 6238 TOTP) enrollment ----
    // OWASP MFA Cheat Sheet: re-authenticate with the current password before setup and disable, and
    // require a live code before a new factor is activated, so an abandoned setup never locks anyone out.

    public const string TotpCodeInvalidPassword = "TOTP_INVALID_PASSWORD";
    public const string TotpCodeSetupNotStarted = "TOTP_SETUP_NOT_STARTED";
    public const string TotpCodeUserNotFound = "TOTP_USER_NOT_FOUND";
    public const string TotpCodeUnavailable = "TOTP_UNAVAILABLE";

    private const string TotpModule = "Authentication";

    public async Task<ApiResponseDTO<TotpStatusResponseDTO>> GetTotpStatusAsync(Guid userId)
    {
        var status = await _db.Users.AsNoTracking()
            .Where(u => u.Id == userId && !u.IsArchived && !u.IsDeactivated && u.IsActive)
            .Select(u => new
            {
                Enabled = u.IsTotpEnabled && u.TotpSecretEncrypted != null && u.TotpSecretEncrypted != "",
                u.TotpEnrolledAt
            })
            .FirstOrDefaultAsync();

        if (status is null)
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("User not found", TotpCodeUserNotFound);

        return ApiResponseDTO<TotpStatusResponseDTO>.Success(new TotpStatusResponseDTO
        {
            IsEnabled = status.Enabled,
            EnrolledAt = status.Enabled ? status.TotpEnrolledAt : null,
            Issuer = _mfaSettings.EffectiveTotpIssuer
        });
    }

    /// <summary>
    /// POST /api/Auth/mfa/totp/setup. Stores a fresh encrypted secret as pending (an existing enrollment stays
    /// active until the new one is confirmed) and returns it once for local QR rendering. Never logged (SEC-18).
    /// </summary>
    public async Task<ApiResponseDTO<TotpSetupResponseDTO>> BeginTotpSetupAsync(Guid userId, string currentPassword, string? ipAddress = null)
    {
        var user = await FindActiveUserForTotpAsync(userId);
        if (user is null)
            return ApiResponseDTO<TotpSetupResponseDTO>.Failure("User not found", TotpCodeUserNotFound);

        if (string.IsNullOrEmpty(currentPassword) || !await VerifyPasswordAndRehashIfNeeded(user, currentPassword, deferSave: true))
            return ApiResponseDTO<TotpSetupResponseDTO>.Failure("Current password is incorrect.", TotpCodeInvalidPassword);

        var now = DateTime.UtcNow;
        var secret = TotpHelper.GenerateSecret(_mfaSettings.EffectiveTotpSecretBytes);
        try
        {
            string protectedSecret;
            try
            {
                protectedSecret = _totpSecretProtector.Value.Protect(user.Id, secret);
            }
            catch (InvalidOperationException ex)
            {
                _logger.LogError(ex, "TOTP secret protector is not configured");
                return ApiResponseDTO<TotpSetupResponseDTO>.Failure(
                    "Authenticator app setup is unavailable right now. Please try again later.", TotpCodeUnavailable);
            }

            var issuer = _mfaSettings.EffectiveTotpIssuer;
            var accountName = TotpAccountLabel(user);
            var periodSeconds = _mfaSettings.EffectiveTotpPeriodSeconds;
            var manualEntryKey = TotpHelper.ToBase32(secret);

            user.TotpPendingSecretEncrypted = protectedSecret;
            user.UpdatedAt = now;

            _auditLogService.StageLog(
                user.Id,
                AuditActionType.Update,
                "User",
                user.Id,
                ipAddress,
                $"Authenticator app setup started for {GetFullName(user)} ({user.EmployeeNumber})",
                TotpModule);

            await _db.SaveChangesAsync();

            return ApiResponseDTO<TotpSetupResponseDTO>.Success(new TotpSetupResponseDTO
            {
                ManualEntryKey = manualEntryKey,
                OtpauthUri = TotpHelper.BuildOtpAuthUri(issuer, accountName, manualEntryKey, MfaSettings.TotpDigits, periodSeconds),
                Issuer = issuer,
                AccountName = accountName,
                Algorithm = "SHA1",
                Digits = MfaSettings.TotpDigits,
                PeriodSeconds = periodSeconds
            }, "Scan the QR code with your authenticator app, then enter the 6-digit code it shows.");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }
    }

    /// <summary>
    /// POST /api/Auth/mfa/totp/confirm. Proves possession of the pending secret with a live code, then
    /// activates it. Wrong codes here are not counted toward sign-in lockout: the user already holds the secret.
    /// </summary>
    public async Task<ApiResponseDTO<TotpStatusResponseDTO>> ConfirmTotpSetupAsync(Guid userId, string code, string? ipAddress = null)
    {
        var user = await FindActiveUserForTotpAsync(userId);
        if (user is null)
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("User not found", TotpCodeUserNotFound);

        var normalizedCode = code?.Trim() ?? string.Empty;
        if (!IsWellFormedOtp(normalizedCode))
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("Enter the 6-digit code from your authenticator app.", MfaCodeInvalidRequest);

        if (string.IsNullOrEmpty(user.TotpPendingSecretEncrypted))
            return SetupNotStartedFailure();

        var now = DateTime.UtcNow;
        if (!TryDecryptTotpSecret(user.Id, user.TotpPendingSecretEncrypted, out var secret))
        {
            _logger.LogWarning("Pending authenticator secret for user {UserId} could not be authenticated", user.Id);
            user.TotpPendingSecretEncrypted = null;
            user.UpdatedAt = now;
            await _db.SaveChangesAsync();
            return SetupNotStartedFailure();
        }

        TotpVerificationResult result;
        long matchedTimeStep;
        try
        {
            result = TotpHelper.VerifyTotp(
                secret, normalizedCode, now,
                _mfaSettings.EffectiveTotpPeriodSeconds,
                _mfaSettings.EffectiveTotpAllowedClockSkewSteps,
                lastUsedTimeStep: null,
                out matchedTimeStep);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }

        if (result != TotpVerificationResult.Valid)
        {
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure(
                "That code did not match. Make sure your phone's time is set automatically, then enter the current code.",
                MfaCodeInvalidCode);
        }

        var replacedExisting = HasActiveTotp(user);
        user.TotpSecretEncrypted = user.TotpPendingSecretEncrypted;
        user.TotpPendingSecretEncrypted = null;
        user.IsTotpEnabled = true;
        user.TotpEnrolledAt = now;
        // The confirming code is spent: it cannot be replayed at the next sign-in (RFC 6238 §5.2)
        user.TotpLastUsedTimeStep = matchedTimeStep;
        user.UpdatedAt = now;

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            replacedExisting
                ? $"Authenticator app replaced for {GetFullName(user)} ({user.EmployeeNumber})"
                : $"Authenticator app enabled for {GetFullName(user)} ({user.EmployeeNumber})",
            TotpModule,
            oldValue: $"{{\"IsTotpEnabled\":\"{(replacedExisting ? "true" : "false")}\"}}",
            newValue: "{\"IsTotpEnabled\":\"true\"}");

        await _db.SaveChangesAsync();
        await InvalidatePendingChallengeCacheAsync(user.Id);

        _logger.LogInformation("Authenticator app enabled for user {UserId}", user.Id);
        return ApiResponseDTO<TotpStatusResponseDTO>.Success(BuildTotpStatus(user), "Authenticator app is now enabled.");
    }

    /// <summary>
    /// POST /api/Auth/mfa/totp/disable. Requires the current password and a live code; wrong codes share the
    /// sign-in failure counter and lockout (NIST SP 800-63B-4 throttling) so this cannot be used to guess codes.
    /// </summary>
    public async Task<ApiResponseDTO<TotpStatusResponseDTO>> DisableTotpAsync(Guid userId, string currentPassword, string? totpCode, string? ipAddress = null)
    {
        var user = await FindActiveUserForTotpAsync(userId);
        if (user is null)
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("User not found", TotpCodeUserNotFound);

        var now = DateTime.UtcNow;
        if (user.MfaLockedUntil.HasValue && user.MfaLockedUntil.Value > now)
            return MfaLockedFailure<TotpStatusResponseDTO>(user.MfaLockedUntil.Value, now);

        if (string.IsNullOrEmpty(currentPassword) || !await VerifyPasswordAndRehashIfNeeded(user, currentPassword, deferSave: true))
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("Current password is incorrect.", TotpCodeInvalidPassword);

        if (!HasActiveTotp(user))
            return TotpNotEnabledFailure<TotpStatusResponseDTO>();

        var normalizedCode = totpCode?.Trim() ?? string.Empty;
        if (!IsWellFormedOtp(normalizedCode))
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure("Enter the 6-digit code from your authenticator app.", MfaCodeInvalidRequest);

        if (!TryDecryptTotpSecret(user.Id, user.TotpSecretEncrypted, out var secret))
        {
            _logger.LogWarning("Stored authenticator secret for user {UserId} could not be authenticated", user.Id);
            return ApiResponseDTO<TotpStatusResponseDTO>.Failure(
                "Your authenticator app cannot be verified. Ask a manager to reset it.", TotpCodeUnavailable);
        }

        TotpVerificationResult result;
        try
        {
            result = TotpHelper.VerifyTotp(
                secret, normalizedCode, now,
                _mfaSettings.EffectiveTotpPeriodSeconds,
                _mfaSettings.EffectiveTotpAllowedClockSkewSteps,
                user.TotpLastUsedTimeStep,
                out _);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }

        if (result != TotpVerificationResult.Valid)
            return await RegisterFailedTotpManagementAttemptAsync(user, ipAddress, now, result == TotpVerificationResult.Replayed);

        ClearTotpEnrollment(user);
        user.MfaConsecutiveFailedAttempts = 0;
        user.MfaLockedUntil = null;
        user.UpdatedAt = now;

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            $"Authenticator app disabled for {GetFullName(user)} ({user.EmployeeNumber})",
            TotpModule,
            oldValue: "{\"IsTotpEnabled\":\"true\"}",
            newValue: "{\"IsTotpEnabled\":\"false\"}");

        // EC-13: trust earned with the removed authenticator ends with it
        var revokedTrustedDevices = await TrustedDeviceRevocation.RevokeAllActiveAsync(
            _db, _trustedDeviceCache, user.Id, TrustedDeviceRevokedReasons.MfaMethodChanged, now);
        StageTrustedDevicesRevokedLog(user.Id, user.Id, ipAddress, revokedTrustedDevices, "the authenticator app was disabled", TotpModule);

        await _db.SaveChangesAsync();
        await InvalidatePendingChallengeCacheAsync(user.Id);

        _logger.LogInformation("Authenticator app disabled for user {UserId}", user.Id);
        return ApiResponseDTO<TotpStatusResponseDTO>.Success(BuildTotpStatus(user),
            "Authenticator app disabled. Sign-in codes will be sent to your email.");
    }

    /// <summary>
    /// POST /api/User/{id}/reset-totp (Manager only). Lost-phone recovery: clears the enrollment and cancels
    /// the user's pending sign-in challenges so the next sign-in starts fresh with email codes.
    /// </summary>
    public async Task<ApiResponseDTO<bool>> AdminResetUserTotpAsync(Guid targetUserId, Guid actorUserId, string? ipAddress = null)
    {
        if (targetUserId == actorUserId)
        {
            return ApiResponseDTO<bool>.Failure(
                "Use Profile → Security to manage your own authenticator app.", MfaCodeInvalidRequest);
        }

        var user = await _db.Users.FindAsync(targetUserId);
        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found", TotpCodeUserNotFound);

        if (!user.IsTotpEnabled && string.IsNullOrEmpty(user.TotpSecretEncrypted) && string.IsNullOrEmpty(user.TotpPendingSecretEncrypted))
        {
            return ApiResponseDTO<bool>.Failure(
                "This user has not set up an authenticator app.", MfaCodeTotpNotEnabled);
        }

        var now = DateTime.UtcNow;
        ClearTotpEnrollment(user);
        user.UpdatedAt = now;

        var pendingChallenges = await _db.MfaChallenges
            .Where(c => c.UserId == user.Id && c.Status == MfaChallengeStatus.Pending)
            .ToListAsync();

        foreach (var challenge in pendingChallenges)
            challenge.Status = MfaChallengeStatus.Cancelled;

        _auditLogService.StageLog(
            actorUserId,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            $"Authenticator app reset for {GetFullName(user)} ({user.EmployeeNumber}) by a manager",
            "UserManagement",
            oldValue: "{\"IsTotpEnabled\":\"true\"}",
            newValue: "{\"IsTotpEnabled\":\"false\"}");

        // EC-13: a lost or compromised phone also ends every browser's device trust
        var revokedTrustedDevices = await TrustedDeviceRevocation.RevokeAllActiveAsync(
            _db, _trustedDeviceCache, user.Id, TrustedDeviceRevokedReasons.AdminTotpReset, now);
        StageTrustedDevicesRevokedLog(actorUserId, user.Id, ipAddress, revokedTrustedDevices, "a manager reset the authenticator app", "UserManagement");

        await _db.SaveChangesAsync();

        foreach (var challenge in pendingChallenges)
            _mfaChallengeCache?.Invalidate(challenge.Id);

        _logger.LogInformation("Authenticator app reset for user {UserId} by manager {ActorUserId}", user.Id, actorUserId);
        return ApiResponseDTO<bool>.Success(true,
            "Authenticator app reset. The user can sign in with an email code and set it up again.");
    }

    private async Task<User?> FindActiveUserForTotpAsync(Guid userId)
    {
        var user = await _db.Users.FindAsync(userId);
        return user is null || user.IsArchived || user.IsDeactivated || !user.IsActive ? null : user;
    }

    private async Task<ApiResponseDTO<TotpStatusResponseDTO>> RegisterFailedTotpManagementAttemptAsync(
        User user, string? ipAddress, DateTime now, bool replay)
    {
        var maxAttempts = _mfaSettings.EffectiveMaxConsecutiveFailedAttempts;
        user.MfaConsecutiveFailedAttempts++;
        user.UpdatedAt = now;

        if (user.MfaConsecutiveFailedAttempts >= maxAttempts)
        {
            var lockedUntil = now.AddMinutes(_mfaSettings.EffectiveLockoutDurationMinutes);
            user.MfaLockedUntil = lockedUntil;

            _auditLogService.StageLog(
                user.Id,
                AuditActionType.Update,
                "User",
                user.Id,
                ipAddress,
                $"Sign-in verification locked for {_mfaSettings.EffectiveLockoutDurationMinutes} minutes after {user.MfaConsecutiveFailedAttempts} consecutive invalid codes (authenticator app disable)",
                TotpModule);

            await _db.SaveChangesAsync();
            _logger.LogWarning("MFA locked for {EmployeeNumber} after {Attempts} invalid codes", user.EmployeeNumber, user.MfaConsecutiveFailedAttempts);
            return MfaLockedFailure<TotpStatusResponseDTO>(lockedUntil, now);
        }

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Update,
            "User",
            user.Id,
            ipAddress,
            $"Invalid authenticator app code entered while disabling it ({user.MfaConsecutiveFailedAttempts} of {maxAttempts})",
            TotpModule);

        await _db.SaveChangesAsync();

        var remaining = maxAttempts - user.MfaConsecutiveFailedAttempts;
        var failure = replay
            ? ApiResponseDTO<TotpStatusResponseDTO>.Failure(
                $"This authenticator code was already used. Wait for the next code in your app. {remaining} attempt(s) remaining.",
                MfaCodeTotpAlreadyUsed)
            : ApiResponseDTO<TotpStatusResponseDTO>.Failure(
                $"Invalid verification code. {remaining} attempt(s) remaining.",
                MfaCodeInvalidCode);
        failure.RemainingAttempts = remaining;
        return failure;
    }

    /// <summary>Pending challenges cache whether TOTP is enabled; drop them so the next request re-reads the user.</summary>
    private async System.Threading.Tasks.Task InvalidatePendingChallengeCacheAsync(Guid userId)
    {
        if (_mfaChallengeCache is null)
            return;

        var pendingIds = await _db.MfaChallenges
            .Where(c => c.UserId == userId && c.Status == MfaChallengeStatus.Pending)
            .Select(c => c.Id)
            .ToListAsync();

        foreach (var id in pendingIds)
            _mfaChallengeCache.Invalidate(id);
    }

    private static void ClearTotpEnrollment(User user)
    {
        user.IsTotpEnabled = false;
        user.TotpSecretEncrypted = null;
        user.TotpPendingSecretEncrypted = null;
        user.TotpEnrolledAt = null;
        user.TotpLastUsedTimeStep = null;
    }

    private TotpStatusResponseDTO BuildTotpStatus(User user) => new()
    {
        IsEnabled = HasActiveTotp(user),
        EnrolledAt = HasActiveTotp(user) ? user.TotpEnrolledAt : null,
        Issuer = _mfaSettings.EffectiveTotpIssuer
    };

    /// <summary>The otpauth label's account part: the email (or employee number), without the reserved ':'.</summary>
    private static string TotpAccountLabel(User user)
    {
        var label = (string.IsNullOrWhiteSpace(user.Email) ? user.EmployeeNumber : user.Email).Replace(":", string.Empty).Trim();
        return string.IsNullOrEmpty(label) ? user.Id.ToString("N") : label;
    }

    private static ApiResponseDTO<TotpStatusResponseDTO> SetupNotStartedFailure() => ApiResponseDTO<TotpStatusResponseDTO>.Failure(
        "Authenticator app setup has not been started or has expired. Start the setup again.", TotpCodeSetupNotStarted);

    /// <summary>
    /// SEC-17 / SEC-20: revokes every session, cancels pending MFA challenges and discards any
    /// unconfirmed authenticator enrollment. With <paramref name="trustedDeviceRevokedReason"/> (password
    /// change, reset, onboarding) every trusted device is revoked too; a plain sign-out passes null, so the
    /// browser keeps its device trust (EC-09). The caller saves.
    /// </summary>
    /// <returns>The number of trusted devices revoked.</returns>
    private async Task<int> RevokeAllSessionsAndPendingChallengesAsync(
        Guid userId, string reason, DateTime now, string? trustedDeviceRevokedReason = null)
    {
        var user = await _db.Users.FindAsync(userId);
        if (user is not null)
            user.TotpPendingSecretEncrypted = null;

        var activeSessions = await _db.UserSessions
            .Where(s => s.UserId == userId && s.RevokedAt == null)
            .ToListAsync();

        foreach (var session in activeSessions)
        {
            session.RevokedAt = now;
            session.RevokedReason = reason;
        }

        var pendingChallenges = await _db.MfaChallenges
            .Where(c => c.UserId == userId && c.Status == MfaChallengeStatus.Pending)
            .ToListAsync();

        foreach (var challenge in pendingChallenges)
        {
            challenge.Status = MfaChallengeStatus.Cancelled;
            _mfaChallengeCache?.Invalidate(challenge.Id);
        }

        return trustedDeviceRevokedReason is null
            ? 0
            : await TrustedDeviceRevocation.RevokeAllActiveAsync(_db, _trustedDeviceCache, userId, trustedDeviceRevokedReason, now);
    }

    private async Task<string> ResolveLocationSafeAsync(string? ipAddress)
    {
        if (_ipLocationResolver != null)
        {
            try
            {
                return await _ipLocationResolver.ResolveLocationAsync(ipAddress);
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "IP location resolution failed for {IpAddress}", ipAddress);
            }
        }

        if (string.IsNullOrWhiteSpace(ipAddress))
            return "Approximate location unavailable";

        return "Local Network";
    }

    private static bool ConstantTimeEquals(string a, string b)
    {
        var aBytes = Encoding.UTF8.GetBytes(a);
        var bBytes = Encoding.UTF8.GetBytes(b);
        return CryptographicOperations.FixedTimeEquals(aBytes, bBytes);
    }
}
