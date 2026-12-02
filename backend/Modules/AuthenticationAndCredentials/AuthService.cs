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
    private readonly PasswordHasher<User> _passwordHasher = new();

    public AuthService(
        AppDbContext db,
        IOptions<JwtSettings> jwtSettings,
        IEmailService emailService,
        IAuditLogService auditLogService,
        ILogger<AuthService> logger,
        IDmsIntegrationService? dmsService = null,
        IFomsIntegrationService? fomsService = null,
        ISessionStateCache? sessionStateCache = null)
    {
        _db = db;
        _jwtSettings = jwtSettings.Value;
        _emailService = emailService;
        _auditLogService = auditLogService;
        _logger = logger;
        _dmsService = dmsService;
        _fomsService = fomsService;
        _sessionStateCache = sessionStateCache;
    }

    public async Task<ApiResponseDTO<AuthResponseDTO>> LoginAsync(LoginDTO dto, string? ipAddress = null)
    {     
        var user = await FindUserByIdentifier(dto.Identifier);

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid credentials");

        // Check if user is archived or deactivated
        if (user.IsArchived)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is archived. Please contact your administrator.");

        if (user.IsDeactivated)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is deactivated. Please contact your administrator.");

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
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid credentials");

        // Rotate single-active-session ID (latest login wins)
        var hadPriorActiveSession = user.ActiveSessionId.HasValue && user.LastActivityAt.HasValue;
        user.ActiveSessionId = Guid.NewGuid();

        // Generate tokens
        var accessToken = GenerateJwtToken(user);
        var refreshToken = GenerateRefreshToken();

        // Adding Refresh Tokens
        user.RefreshToken = TokenHasher.HashToken(refreshToken);
        user.RefreshTokenExpiry = DateTime.UtcNow.AddDays(_jwtSettings.RefreshTokenExpirationInDays);

        // Update last activity
        user.LastActivityAt = DateTime.UtcNow;

        var fullName = GetFullName(user);
        var auditDescription = hadPriorActiveSession
            ? $"User {fullName} logged in (prior active session superseded)"
            : $"User {fullName} logged in";

        _auditLogService.StageLog(
            user.Id,
            AuditActionType.Login,
            "User",
            user.Id,
            ipAddress,
            auditDescription,
            "Authentication");

        await _db.SaveChangesAsync();

        _sessionStateCache?.Set(
            user.Id,
            new SessionCacheEntry(user.IsActive, user.IsDeactivated, user.ActiveSessionId, user.LastActivityAt));

        var response = BuildAuthResponse(user, accessToken, refreshToken, fullName);

        _logger.LogInformation("User logged in: {EmployeeNumber}", user.EmployeeNumber);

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
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);

        var fullName = GetFullName(user);

        // Cross-system Password Synchronization: if employee exists in DMS, sync new password to DMS
        if (_dmsService != null && _dmsService.IsConfigured)
        {
            try
            {
                var dmsCheck = await _dmsService.CheckEmployeeExistsInDmsAsync(user.EmployeeNumber);
                if (dmsCheck.IsSuccess && dmsCheck.Data)
                {
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        null,
                        null,
                        dto.NewPassword,
                        null);
                    _logger.LogInformation("Password reset successfully synchronized to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize password reset to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        // Cross-system Password Synchronization: if employee exists in FOMS, sync new password to FOMS
        if (_fomsService != null && _fomsService.IsConfigured)
        {
            try
            {
                var fomsCheck = await _fomsService.CheckUserExistsInFomsAsync(user.Email, user.EmployeeNumber);
                if (fomsCheck.IsSuccess && fomsCheck.Data)
                {
                    await _fomsService.SyncPasswordAsync(user.EmployeeNumber, dto.NewPassword);
                    _logger.LogInformation("Password reset successfully synchronized to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize password reset to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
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
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);

        var fullName = GetFullName(user);

        // Cross-system Password Synchronization: if employee exists in DMS, sync new password to DMS
        if (_dmsService != null && _dmsService.IsConfigured)
        {
            try
            {
                var dmsCheck = await _dmsService.CheckEmployeeExistsInDmsAsync(user.EmployeeNumber);
                if (dmsCheck.IsSuccess && dmsCheck.Data)
                {
                    await _dmsService.ProvisionEmployeeAsync(
                        user.EmployeeNumber,
                        fullName,
                        null,
                        null,
                        dto.NewPassword,
                        null);
                    _logger.LogInformation("Password change successfully synchronized to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize password change to DMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
        }

        // Cross-system Password Synchronization: if employee exists in FOMS, sync new password to FOMS
        if (_fomsService != null && _fomsService.IsConfigured)
        {
            try
            {
                var fomsCheck = await _fomsService.CheckUserExistsInFomsAsync(user.Email, user.EmployeeNumber);
                if (fomsCheck.IsSuccess && fomsCheck.Data)
                {
                    await _fomsService.SyncPasswordAsync(user.EmployeeNumber, dto.NewPassword);
                    _logger.LogInformation("Password change successfully synchronized to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to synchronize password change to FOMS for employee {EmployeeNumber}", user.EmployeeNumber);
            }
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


    public async Task<ApiResponseDTO<bool>> LogoutAsync(Guid userId)
    {
        var user = await _db.Users.FindAsync(userId);
        if (user is null)
            return ApiResponseDTO<bool>.Failure("User not found");

        // End the session and mark the user Offline (presence is derived from
        // LastActivityAt).
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);

        return ApiResponseDTO<bool>.Success(true, "Logged out successfully");
    }

    public async Task<ApiResponseDTO<AuthResponseDTO>> RefreshTokenAsync(string refreshToken)
    {
        var tokenHash = TokenHasher.HashToken(refreshToken);
        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.RefreshToken == tokenHash || u.RefreshToken == refreshToken);

        if (user is null)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Invalid refresh token");

        if (user.RefreshTokenExpiry < DateTime.UtcNow)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Refresh token has expired");

        if (user.IsArchived || user.IsDeactivated || !user.IsActive)
            return ApiResponseDTO<AuthResponseDTO>.Failure("Account is inactive");

        user.ActiveSessionId ??= Guid.NewGuid();

        // Generate new tokens
        var accessToken = GenerateJwtToken(user);
        var newRefreshToken = GenerateRefreshToken();

        // Store new refresh token
        user.RefreshToken = TokenHasher.HashToken(newRefreshToken);
        user.RefreshTokenExpiry = DateTime.UtcNow.AddDays(_jwtSettings.RefreshTokenExpirationInDays);
        user.LastActivityAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();

        _sessionStateCache?.Set(
            user.Id,
            new SessionCacheEntry(user.IsActive, user.IsDeactivated, user.ActiveSessionId, user.LastActivityAt));

        var fullName = GetFullName(user);

        var response = BuildAuthResponse(user, accessToken, newRefreshToken, fullName);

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

    private string GenerateJwtToken(User user)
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

        if (user.ActiveSessionId.HasValue)
        {
            claims.Add(new Claim(JwtRegisteredClaimNames.Sid, user.ActiveSessionId.Value.ToString()));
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

    public async Task<ApiResponseDTO<bool>> CompleteOnboardingAsync(CompleteOnboardingDTO dto)
    {
        if (string.IsNullOrWhiteSpace(dto.EmployeeNumber))
            return ApiResponseDTO<bool>.Failure("Employee number is required");

        var cleanId = dto.EmployeeNumber.Trim().ToLowerInvariant();
        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.EmployeeNumber.ToLower() == cleanId || (u.Username != null && u.Username.ToLower() == cleanId));

        if (user is null)
            return ApiResponseDTO<bool>.Failure("Employee not found");

        // Verify temporary password
        if (!await VerifyPasswordAndRehashIfNeeded(user, dto.CurrentPassword))
            return ApiResponseDTO<bool>.Failure("Current temporary password is incorrect");

        // Validate new password meets OWASP requirements
        var (isValid, errors) = PasswordValidator.Validate(dto.NewPassword);
        if (!isValid)
            return ApiResponseDTO<bool>.Failure(string.Join(" ", errors));

        if (dto.NewPassword == dto.CurrentPassword)
            return ApiResponseDTO<bool>.Failure("New password must be different from your temporary password.");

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
        user.RefreshToken = null;
        user.RefreshTokenExpiry = null;
        user.LastActivityAt = null;
        user.ActiveSessionId = null;
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();
        _sessionStateCache?.Invalidate(user.Id);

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
                    null,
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

        return ApiResponseDTO<bool>.Success(true, "Onboarding completed successfully. Permanent password saved.");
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

    private AuthResponseDTO BuildAuthResponse(User user, string accessToken, string refreshToken, string fullName) => new()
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
        RefreshTokenExpiresAt = user.RefreshTokenExpiry!.Value
    };
}
