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
    private readonly ILoginApprovalCache? _loginApprovalCache;
    private readonly IIpLocationResolver? _ipLocationResolver;
    private readonly SessionSettings _sessionSettings;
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
        ILoginApprovalCache? loginApprovalCache = null,
        IIpLocationResolver? ipLocationResolver = null,
        IOptions<SessionSettings>? sessionSettings = null)
    {
        _db = db;
        _jwtSettings = jwtSettings.Value;
        _emailService = emailService;
        _auditLogService = auditLogService;
        _logger = logger;
        _dmsService = dmsService;
        _fomsService = fomsService;
        _sessionStateCache = sessionStateCache;
        _loginApprovalCache = loginApprovalCache;
        _ipLocationResolver = ipLocationResolver;
        _sessionSettings = sessionSettings?.Value ?? new SessionSettings();
    }

    private const int MaxFailedLoginAttempts = 3;

    private int InactivityTimeoutInMinutes =>
        _sessionSettings.InactivityTimeoutInMinutes > 0 ? _sessionSettings.InactivityTimeoutInMinutes : 15;

    public async Task<ApiResponseDTO<AuthResponseDTO>> LoginAsync(LoginDTO dto, string? ipAddress = null, string? userAgent = null)
    {     
        var user = await FindUserByIdentifier(dto.Identifier);

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid credentials");

        // Check if user is archived or deactivated
        if (user.IsArchived)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is archived. Please contact your administrator.");

        if (user.IsDeactivated)
        {
            if (string.Equals(user.LockoutReason, "FailedLoginAttempts", StringComparison.OrdinalIgnoreCase))
            {
                var hasStarsAccess = (user.AllowedSystems ?? "STARS")
                    .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                    .Any(s => string.Equals(s, "STARS", StringComparison.OrdinalIgnoreCase));

                if (user.Role == UserRole.Manager && hasStarsAccess)
                {
                    user.IsDeactivated = false;
                    user.IsActive = true;
                    user.FailedLoginAttempts = 0;
                    user.LockedOutAt = null;
                    user.LockoutReason = null;
                    user.UpdatedAt = DateTime.UtcNow;
                    await _db.SaveChangesAsync();
                    _sessionStateCache?.Invalidate(user.Id);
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

        // Verify password using PBKDF2 (PasswordHasher)
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.Password, deferSave: true))
        {
            if (user.Role == UserRole.Manager && allowedSystems.Contains("STARS"))
            {
                return ApiResponseDTO<AuthResponseDTO>.Failure(
                    "Invalid credentials",
                    "STARS_INVALID_CREDENTIALS");
            }

            var failedAt = DateTime.UtcNow;
            user.FailedLoginAttempts++;
            user.UpdatedAt = failedAt;

            if (user.FailedLoginAttempts >= MaxFailedLoginAttempts)
            {
                user.IsDeactivated = true;
                user.IsActive = false;
                user.LockedOutAt = failedAt;
                user.LockoutReason = "FailedLoginAttempts";
                user.RefreshToken = null;
                user.RefreshTokenExpiry = null;
                user.LastActivityAt = null;
                user.ActiveSessionId = null;

                await RevokeAllSessionsAndPendingApprovalsAsync(user.Id, "AccountLockedOut", failedAt);

                _auditLogService.StageLog(
                    user.Id,
                    AuditActionType.Update,
                    "User",
                    user.Id,
                    ipAddress,
                    $"Account locked after {MaxFailedLoginAttempts} consecutive failed login attempts",
                    "Authentication");

                await _db.SaveChangesAsync();
                _sessionStateCache?.Invalidate(user.Id);
                _sessionStateCache?.BumpSessionsVersion(user.Id);

                await SyncCompanionLockoutStatusAsync(user);

                return ApiResponseDTO<AuthResponseDTO>.Failure(
                    "Your account has been locked due to 3 consecutive failed login attempts. Please contact your Manager to reactivate your account.");
            }

            await _db.SaveChangesAsync();
            var remainingAttempts = MaxFailedLoginAttempts - user.FailedLoginAttempts;
            return ApiResponseDTO<AuthResponseDTO>.Failure(
                $"Invalid credentials. {remainingAttempts} attempt(s) remaining.",
                "STARS_INVALID_CREDENTIALS");
        }

        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddMinutes(-InactivityTimeoutInMinutes);
        var deviceInfo = DeviceInfoParser.Parse(userAgent);
        var location = await ResolveLocationSafeAsync(ipAddress);
        var fullName = GetFullName(user);

        // Check if user already has >= 1 active, non-revoked, non-expired session
        var activeSessions = await _db.UserSessions
            .Where(s => s.UserId == user.Id &&
                        s.RevokedAt == null &&
                        s.RefreshTokenExpiry > now &&
                        s.LastActivityAt >= inactivityCutoff)
            .ToListAsync();

        var allowedSystemsList = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var requiresStarsApproval = allowedSystemsList.Contains("STARS", StringComparer.OrdinalIgnoreCase);

        if (activeSessions.Count > 0 && requiresStarsApproval && _loginApprovalCache != null)
        {
            var cacheUptime = now - _loginApprovalCache.CacheStartedAtUtc;
            var orphanedSessions = new List<UserSession>();

            foreach (var sessionCandidate in activeSessions)
            {
                var lastPoll = _loginApprovalCache.GetLastApproverPollUtc(sessionCandidate.Id);
                var sessionAge = now - sessionCandidate.CreatedAt;

                var isSameDevice =
                    string.Equals(sessionCandidate.DeviceName, deviceInfo.DeviceName, StringComparison.Ordinal) &&
                    string.Equals(sessionCandidate.Browser, deviceInfo.Browser, StringComparison.Ordinal) &&
                    string.Equals(sessionCandidate.OperatingSystem, deviceInfo.OperatingSystem, StringComparison.Ordinal) &&
                    string.Equals(sessionCandidate.IpAddress, ipAddress, StringComparison.Ordinal);

                var isSameDeviceDeadSession =
                    isSameDevice &&
                    (lastPoll == null || now - lastPoll.Value > TimeSpan.FromSeconds(20)) &&
                    (sessionAge > TimeSpan.FromSeconds(15) || (lastPoll == null && cacheUptime > TimeSpan.FromSeconds(90)));

                var isNeverOpenedStarsSession =
                    cacheUptime > TimeSpan.FromSeconds(90) &&
                    sessionAge > TimeSpan.FromSeconds(30) &&
                    lastPoll == null;

                if (isSameDeviceDeadSession || isNeverOpenedStarsSession)
                {
                    orphanedSessions.Add(sessionCandidate);
                }
            }

            if (orphanedSessions.Count > 0)
            {
                foreach (var orphan in orphanedSessions)
                {
                    orphan.RevokedAt = now;
                    orphan.RevokedReason = "OrphanedSessionReplaced";
                    activeSessions.Remove(orphan);
                }

                _sessionStateCache?.Invalidate(user.Id);
                _sessionStateCache?.BumpSessionsVersion(user.Id);
            }
        }

        if (activeSessions.Count > 0 && requiresStarsApproval)
        {
            // Auto-expire any superseded Pending requests from the same device so repeated attempts never stack modals
            var stalePending = await _db.LoginApprovalRequests
                .Where(r => r.UserId == user.Id &&
                            r.Status == "Pending" &&
                            r.DeviceName == deviceInfo.DeviceName)
                .ToListAsync();

            foreach (var stale in stalePending)
            {
                stale.Status = "Expired";
                stale.RespondedAt = now;
                _loginApprovalCache?.RemovePendingForUser(user.Id, stale.Id);
                _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                    stale.Id, user.Id, stale.ApprovalTokenHash, "Expired", stale.ExpiresAt));
            }

            // Device 2+ login: require approval from an already signed-in device without kicking existing sessions
            var approvalToken = GenerateSecureToken();
            var approvalTokenHash = TokenHasher.HashToken(approvalToken);
            var expiresAt = now.AddSeconds(120);

            var approvalRequest = new LoginApprovalRequest
            {
                Id = Guid.NewGuid(),
                UserId = user.Id,
                ApprovalTokenHash = approvalTokenHash,
                Status = "Pending",
                DeviceName = deviceInfo.DeviceName,
                DeviceType = deviceInfo.DeviceType,
                Browser = deviceInfo.Browser,
                OperatingSystem = deviceInfo.OperatingSystem,
                IpAddress = ipAddress,
                Location = location,
                CreatedAt = now,
                ExpiresAt = expiresAt
            };

            _db.LoginApprovalRequests.Add(approvalRequest);
            user.FailedLoginAttempts = 0;
            user.LockedOutAt = null;
            user.LockoutReason = null;
            _auditLogService.StageLog(
                user.Id,
                AuditActionType.Login,
                "LoginApprovalRequest",
                approvalRequest.Id,
                ipAddress,
                $"Login approval requested for {fullName} from {deviceInfo.DeviceName}",
                "Authentication");

            await _db.SaveChangesAsync();

            _loginApprovalCache?.AddPendingForUser(user.Id, new PendingLoginApprovalDTO
            {
                RequestId = approvalRequest.Id,
                DeviceName = approvalRequest.DeviceName,
                DeviceType = approvalRequest.DeviceType,
                Browser = approvalRequest.Browser,
                OperatingSystem = approvalRequest.OperatingSystem,
                IpAddress = approvalRequest.IpAddress,
                Location = approvalRequest.Location,
                CreatedAt = approvalRequest.CreatedAt,
                ExpiresAt = approvalRequest.ExpiresAt,
                RemainingSeconds = 120
            });
            _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                approvalRequest.Id,
                user.Id,
                approvalTokenHash,
                "Pending",
                expiresAt));

            _logger.LogInformation("Login approval requested for user {EmployeeNumber} from {DeviceName}", user.EmployeeNumber, deviceInfo.DeviceName);

            return ApiResponseDTO<AuthResponseDTO>.Success(new AuthResponseDTO
            {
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
                HasAcceptedTerms = user.HasAcceptedTerms,
                TermsVersionAccepted = user.TermsVersionAccepted,
                AllowedSystems = user.AllowedSystems ?? "STARS",
                RequiresApproval = true,
                ApprovalRequestId = approvalRequest.Id,
                ApprovalToken = approvalToken,
                ApprovalExpiresAt = expiresAt
            }, "Login approval required");
        }

        // First active session: create UserSession and issue tokens immediately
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
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = null;
        user.LockoutReason = null;

        var accessToken = GenerateJwtToken(user, session.Id);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "User",
            user.Id,
            ipAddress,
            $"User {fullName} logged in from {deviceInfo.DeviceName}",
            "Authentication");

        await _db.SaveChangesAsync();

        var activeMap = new Dictionary<Guid, DateTime> { [session.Id] = now };
        _sessionStateCache?.Set(
            user.Id,
            new SessionCacheEntry(user.IsActive, user.IsDeactivated, session.Id, now, activeMap));
        _sessionStateCache?.BumpSessionsVersion(user.Id);

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName, session.Id);

        _logger.LogInformation("User logged in: {EmployeeNumber} ({DeviceName})", user.EmployeeNumber, deviceInfo.DeviceName);

        return ApiResponseDTO<AuthResponseDTO>.Success(response, "Login successful");
    }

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
        // Invalidate all active sessions upon password reset (SEC-17)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = null;
        user.LockoutReason = null;
        user.UpdatedAt = now;
        await RevokeAllSessionsAndPendingApprovalsAsync(user.Id, "PasswordReset", now);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);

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
        // Invalidate all active sessions upon password change (SEC-17)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = null;
        user.LockoutReason = null;
        user.UpdatedAt = now;
        await RevokeAllSessionsAndPendingApprovalsAsync(user.Id, "PasswordChanged", now);

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);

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
        await RevokeAllSessionsAndPendingApprovalsAsync(userId, "SignedOut", now);
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = null;
        user.LockoutReason = null;
        user.UpdatedAt = now;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);
        _sessionStateCache?.BumpSessionsVersion(user.Id);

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

        _sessionStateCache?.Set(
            user.Id,
            new SessionCacheEntry(user.IsActive, user.IsDeactivated, user.ActiveSessionId, user.LastActivityAt));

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

    private string GenerateTempPassword()
    {
        const string upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
        const string lower = "abcdefghjkmnpqrstuvwxyz";
        const string digits = "23456789";
        const string special = "!@#$%^&*";

        var random = new Random();
        var password = new char[16];

        password[0] = upper[random.Next(upper.Length)];
        password[1] = lower[random.Next(lower.Length)];
        password[2] = digits[random.Next(digits.Length)];
        password[3] = special[random.Next(special.Length)];

        const string allChars = upper + lower + digits + special;
        for (int i = 4; i < 16; i++)
            password[i] = allChars[random.Next(allChars.Length)];

        return new string(password.OrderBy(_ => random.Next()).ToArray());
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
        // Invalidate active sessions upon forced password change (SEC-17 / CWE-613)
        var now = DateTime.UtcNow;
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.FailedLoginAttempts = 0;
        user.LockedOutAt = null;
        user.LockoutReason = null;
        user.UpdatedAt = now;
        await RevokeAllSessionsAndPendingApprovalsAsync(user.Id, "OnboardingCompleted", now);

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
        if (targetEntity == "LoginApprovalRequest")
        {
            if (description.StartsWith("Login approval requested", StringComparison.OrdinalIgnoreCase))
                return "Approval Requested";
            if (description.StartsWith("Approved", StringComparison.OrdinalIgnoreCase))
                return "Approved";
            if (description.StartsWith("Denied", StringComparison.OrdinalIgnoreCase))
                return "Denied";
            if (description.StartsWith("Cancelled", StringComparison.OrdinalIgnoreCase))
                return "Cancelled";
        }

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

    public async Task<ApiResponseDTO<List<PendingLoginApprovalDTO>>> GetPendingLoginApprovalsAsync(Guid userId, Guid? sessionId = null)
    {
        if (sessionId.HasValue && sessionId.Value != Guid.Empty)
        {
            _loginApprovalCache?.RecordApproverPoll(userId, sessionId.Value, DateTime.UtcNow);
        }

        var cached = _loginApprovalCache?.GetPendingForUser(userId);
        if (cached != null)
        {
            return ApiResponseDTO<List<PendingLoginApprovalDTO>>.Success(cached.ToList());
        }

        var now = DateTime.UtcNow;
        var pending = await _db.LoginApprovalRequests
            .AsNoTracking()
            .Where(r => r.UserId == userId && r.Status == "Pending" && r.ExpiresAt > now)
            .OrderByDescending(r => r.CreatedAt)
            .Select(r => new PendingLoginApprovalDTO
            {
                RequestId = r.Id,
                DeviceName = r.DeviceName,
                DeviceType = r.DeviceType,
                Browser = r.Browser,
                OperatingSystem = r.OperatingSystem,
                IpAddress = r.IpAddress,
                Location = r.Location,
                CreatedAt = r.CreatedAt,
                ExpiresAt = r.ExpiresAt,
                RemainingSeconds = (int)Math.Max(0, Math.Ceiling((r.ExpiresAt - now).TotalSeconds))
            })
            .ToListAsync();

        _loginApprovalCache?.SetPendingForUser(userId, pending);

        return ApiResponseDTO<List<PendingLoginApprovalDTO>>.Success(pending);
    }

    public async Task<ApiResponseDTO<bool>> RespondToLoginApprovalAsync(Guid userId, Guid requestId, bool approve, Guid? responderSessionId)
    {
        var request = await _db.LoginApprovalRequests
            .FirstOrDefaultAsync(r => r.Id == requestId && r.UserId == userId);

        if (request is null)
            return ApiResponseDTO<bool>.Failure("Login approval request not found");

        var now = DateTime.UtcNow;

        if (request.Status != "Pending")
            return ApiResponseDTO<bool>.Failure($"Login request has already been {request.Status.ToLowerInvariant()}.");

        if (request.ExpiresAt <= now)
        {
            request.Status = "Expired";
            await _db.SaveChangesAsync();
            _loginApprovalCache?.RemovePendingForUser(userId, requestId);
            _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                request.Id, userId, request.ApprovalTokenHash, "Expired", request.ExpiresAt));
            return ApiResponseDTO<bool>.Failure("Login approval request has expired.");
        }

        request.Status = approve ? "Approved" : "Denied";
        request.RespondedAt = now;
        request.RespondedBySessionId = responderSessionId;

        _auditLogService.StageLog(
            userId,
            AuditActionType.Update,
            "LoginApprovalRequest",
            request.Id,
            request.IpAddress,
            $"{(approve ? "Approved" : "Denied")} login request from {request.DeviceName}",
            "Authentication");

        await _db.SaveChangesAsync();

        _loginApprovalCache?.RemovePendingForUser(userId, requestId);
        _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
            request.Id, userId, request.ApprovalTokenHash, request.Status, request.ExpiresAt));

        return ApiResponseDTO<bool>.Success(true, approve ? "Login request approved" : "Login request denied");
    }

    public async Task<ApiResponseDTO<bool>> CancelLoginApprovalAsync(Guid requestId, string approvalToken)
    {
        if (string.IsNullOrWhiteSpace(approvalToken))
            return ApiResponseDTO<bool>.Failure("Approval token is required");

        var providedHash = TokenHasher.HashToken(approvalToken.Trim());
        var request = await _db.LoginApprovalRequests
            .FirstOrDefaultAsync(r => r.Id == requestId);

        if (request is null)
            return ApiResponseDTO<bool>.Failure("Login approval request not found");

        if (!ConstantTimeEquals(request.ApprovalTokenHash, providedHash))
            return ApiResponseDTO<bool>.Failure("Invalid approval token");

        if (request.Status == "Cancelled" || request.Status == "Expired" || request.Status == "Denied")
        {
            _loginApprovalCache?.RemovePendingForUser(request.UserId, request.Id);
            _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                request.Id, request.UserId, request.ApprovalTokenHash, request.Status, request.ExpiresAt));
            return ApiResponseDTO<bool>.Success(true, $"Login request already {request.Status.ToLowerInvariant()}");
        }

        if (request.Status != "Pending")
            return ApiResponseDTO<bool>.Failure($"Login request has already been {request.Status.ToLowerInvariant()}.");

        var now = DateTime.UtcNow;
        request.Status = "Cancelled";
        request.RespondedAt = now;

        _auditLogService.StageLog(
            request.UserId,
            AuditActionType.Update,
            "LoginApprovalRequest",
            request.Id,
            request.IpAddress,
            $"Cancelled login request from {request.DeviceName}",
            "Authentication");

        await _db.SaveChangesAsync();

        _loginApprovalCache?.RemovePendingForUser(request.UserId, request.Id);
        _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
            request.Id, request.UserId, request.ApprovalTokenHash, "Cancelled", request.ExpiresAt));

        return ApiResponseDTO<bool>.Success(true, "Login request cancelled");
    }

    public async Task<ApiResponseDTO<LoginApprovalStatusResponseDTO>> CheckLoginApprovalStatusAsync(Guid requestId, string approvalToken)
    {
        if (string.IsNullOrWhiteSpace(approvalToken))
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Approval token is required");

        var providedHash = TokenHasher.HashToken(approvalToken.Trim());
        var now = DateTime.UtcNow;

        // Fast-path cache check while Pending/Denied/Expired/Redeemed
        var cached = _loginApprovalCache?.GetRequestStatus(requestId);
        if (cached != null)
        {
            if (!ConstantTimeEquals(cached.ApprovalTokenHash, providedHash))
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Invalid approval token");

            if (cached.Status == "Pending" && cached.ExpiresAt > now)
            {
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
                {
                    Status = "Pending",
                    RemainingSeconds = (int)Math.Max(0, Math.Ceiling((cached.ExpiresAt - now).TotalSeconds))
                });
            }

            if (cached.Status == "Cancelled")
            {
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
                {
                    Status = "Cancelled",
                    Message = "Login request was cancelled."
                });
            }

            if (cached.Status == "Denied")
            {
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
                {
                    Status = "Denied",
                    Message = "Login request was denied."
                });
            }

            if (cached.Status == "Expired")
            {
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
                {
                    Status = "Expired",
                    Message = "Login request has expired."
                });
            }

            if (cached.Status == "Redeemed")
            {
                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Login approval has already been redeemed.");
            }
        }

        // DB path (on cache miss, Approved, or expired Pending)
        var request = await _db.LoginApprovalRequests
            .Include(r => r.User)
            .FirstOrDefaultAsync(r => r.Id == requestId);

        if (request is null)
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Login approval request not found");

        if (!ConstantTimeEquals(request.ApprovalTokenHash, providedHash))
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Invalid approval token");

        if (request.Status == "Pending")
        {
            if (request.ExpiresAt <= now)
            {
                request.Status = "Expired";
                await _db.SaveChangesAsync();
                _loginApprovalCache?.RemovePendingForUser(request.UserId, request.Id);
                _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                    request.Id, request.UserId, request.ApprovalTokenHash, "Expired", request.ExpiresAt));

                return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
                {
                    Status = "Expired",
                    Message = "Login request has expired."
                });
            }

            _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                request.Id, request.UserId, request.ApprovalTokenHash, "Pending", request.ExpiresAt));

            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
            {
                Status = "Pending",
                RemainingSeconds = (int)Math.Max(0, Math.Ceiling((request.ExpiresAt - now).TotalSeconds))
            });
        }

        if (request.Status == "Cancelled")
        {
            _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
                request.Id, request.UserId, request.ApprovalTokenHash, "Cancelled", request.ExpiresAt));

            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
            {
                Status = "Cancelled",
                Message = "Login request was cancelled."
            });
        }

        if (request.Status == "Denied")
        {
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
            {
                Status = "Denied",
                Message = "Login request was denied."
            });
        }

        if (request.Status == "Expired")
        {
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
            {
                Status = "Expired",
                Message = "Login request has expired."
            });
        }

        if (request.Status == "Redeemed")
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Login approval has already been redeemed.");

        // Status == "Approved" -> atomically redeem into a new active UserSession
        var user = request.User;
        if (user is null || user.IsArchived || user.IsDeactivated || !user.IsActive)
            return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Failure("Account is inactive");

        var refreshToken = GenerateRefreshToken();
        var refreshTokenHash = TokenHasher.HashToken(refreshToken);
        var refreshExpiry = now.AddDays(_jwtSettings.RefreshTokenExpirationInDays);

        var newSession = new UserSession
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            RefreshTokenHash = refreshTokenHash,
            RefreshTokenExpiry = refreshExpiry,
            DeviceName = request.DeviceName,
            DeviceType = request.DeviceType,
            Browser = request.Browser,
            OperatingSystem = request.OperatingSystem,
            IpAddress = request.IpAddress,
            Location = request.Location,
            CreatedAt = now,
            LastActivityAt = now
        };
        _db.UserSessions.Add(newSession);

        request.Status = "Redeemed";
        request.ApprovedSessionId = newSession.Id;

        user.LastActivityAt = now;
        user.ActiveSessionId ??= newSession.Id;
        user.RefreshTokenExpiry = refreshExpiry;

        var accessToken = GenerateJwtToken(user, newSession.Id);
        var fullName = GetFullName(user);

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "UserSession",
            newSession.Id,
            request.IpAddress,
            $"User {fullName} logged in from {request.DeviceName} via device approval",
            "Authentication");

        await _db.SaveChangesAsync();

        _sessionStateCache?.AddOrUpdateSession(user.Id, newSession.Id, now);
        _sessionStateCache?.BumpSessionsVersion(user.Id);
        _loginApprovalCache?.SetRequestStatus(new LoginApprovalCacheSnapshot(
            request.Id, request.UserId, request.ApprovalTokenHash, "Redeemed", request.ExpiresAt));

        return ApiResponseDTO<LoginApprovalStatusResponseDTO>.Success(new LoginApprovalStatusResponseDTO
        {
            Status = "Approved",
            Auth = BuildAuthResponse(user, accessToken, refreshToken, fullName, newSession.Id)
        });
    }

    private async System.Threading.Tasks.Task RevokeAllSessionsAndPendingApprovalsAsync(Guid userId, string reason, DateTime now)
    {
        var activeSessions = await _db.UserSessions
            .Where(s => s.UserId == userId && s.RevokedAt == null)
            .ToListAsync();

        foreach (var session in activeSessions)
        {
            session.RevokedAt = now;
            session.RevokedReason = reason;
        }

        var pendingApprovals = await _db.LoginApprovalRequests
            .Where(r => r.UserId == userId && (r.Status == "Pending" || r.Status == "Approved"))
            .ToListAsync();

        foreach (var req in pendingApprovals)
        {
            req.Status = "Denied";
            req.RespondedAt = now;
            _loginApprovalCache?.InvalidateRequestStatus(req.Id);
        }

        _loginApprovalCache?.InvalidatePendingForUser(userId);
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

    private async System.Threading.Tasks.Task SyncCompanionLockoutStatusAsync(User user)
    {
        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

        var syncDms = allowedSystems.Contains("DMS", StringComparer.OrdinalIgnoreCase)
            && _dmsService != null && _dmsService.IsConfigured;
        var syncFoms = allowedSystems.Contains("FOMS", StringComparer.OrdinalIgnoreCase)
            && _fomsService != null && _fomsService.IsConfigured;

        if (!syncDms && !syncFoms)
            return;

        var fullName = GetFullName(user);
        var dmsRole = string.IsNullOrWhiteSpace(user.DmsRole) ? "Encoder" : user.DmsRole;
        var fomsRole = string.IsNullOrWhiteSpace(user.FomsRole) ? "Accountant" : user.FomsRole;
        var syncTasks = new List<System.Threading.Tasks.Task>(2);

        if (syncDms)
        {
            syncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _dmsService!.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        dmsRole,
                        null,
                        null,
                        null,
                        status: "Locked");
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "DMS lockout deactivation sync failed for {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        if (syncFoms)
        {
            syncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await _fomsService!.ProvisionUserAsync(
                        user.EmployeeNumber,
                        user.EmployeeNumber,
                        fullName,
                        user.Email,
                        null,
                        fomsRole,
                        user.ContactNumber,
                        status: "Inactive");
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "FOMS lockout deactivation sync failed for {EmployeeNumber}", user.EmployeeNumber);
                }
            }));
        }

        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
            await System.Threading.Tasks.Task.WhenAny(System.Threading.Tasks.Task.WhenAll(syncTasks), System.Threading.Tasks.Task.Delay(Timeout.Infinite, cts.Token));
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Companion lockout sync timed out or failed for {EmployeeNumber}", user.EmployeeNumber);
        }
    }

    private static bool ConstantTimeEquals(string a, string b)
    {
        var aBytes = Encoding.UTF8.GetBytes(a);
        var bBytes = Encoding.UTF8.GetBytes(b);
        return CryptographicOperations.FixedTimeEquals(aBytes, bBytes);
    }
}
