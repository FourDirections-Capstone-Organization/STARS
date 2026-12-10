using System.Collections.Concurrent;
using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.Utilities;
using Microsoft.AspNetCore.Identity;

namespace Backend.Modules.AuthenticationAndCredentials;

public class EmailVerificationService : IEmailVerificationService
{
    private static readonly ConcurrentDictionary<string, DateTime> _cooldowns = new();
    private const int CooldownSeconds = 60;

    private readonly AppDbContext _db;
    private readonly IEmailService _emailService;
    private readonly IAuditLogService _auditLogService;
    private readonly ILogger<EmailVerificationService> _logger;
    private readonly IEmailBackgroundQueue? _emailBackgroundQueue;
    private readonly IDmsIntegrationService? _dmsService;
    private readonly IFomsIntegrationService? _fomsService;

    public EmailVerificationService(
        AppDbContext db,
        IEmailService emailService,
        IAuditLogService auditLogService,
        ILogger<EmailVerificationService> logger,
        IEmailBackgroundQueue? emailBackgroundQueue = null,
        IDmsIntegrationService? dmsService = null,
        IFomsIntegrationService? fomsService = null)
    {
        _db = db;
        _emailService = emailService;
        _auditLogService = auditLogService;
        _logger = logger;
        _emailBackgroundQueue = emailBackgroundQueue;
        _dmsService = dmsService;
        _fomsService = fomsService;
    }

    public async Task<ApiResponseDTO<bool>> VerifyEmailAsync(string token)
    {
        if (string.IsNullOrWhiteSpace(token))
            return ApiResponseDTO<bool>.Failure("Verification token is required.");

        var cleanToken = token.Trim();
        var tokenHash = TokenHasher.HashToken(cleanToken);

        var user = await _db.Users
            .FirstOrDefaultAsync(u => u.EmailVerificationToken != null && (u.EmailVerificationToken == tokenHash || u.EmailVerificationToken == cleanToken || u.EmailVerificationToken.ToLower() == cleanToken.ToLowerInvariant()));

        if (user is null)
        {
            await _auditLogService.LogAsync(
                null, AuditActionType.Update, "User", null, null,
                "Email verification FAILED: invalid or expired token provided",
                "Authentication");
            return ApiResponseDTO<bool>.Failure("Verification link has expired or is invalid.");
        }

        if (user.EmailVerificationTokenExpiry.HasValue
            && user.EmailVerificationTokenExpiry.Value < DateTime.UtcNow)
        {
            await _auditLogService.LogAsync(
                user.Id, AuditActionType.Update, "User", user.Id, null,
                $"Email verification EXPIRED for {user.Email}. Token expired at {user.EmailVerificationTokenExpiry.Value:yyyy-MM-dd HH:mm}",
                "Authentication");
            return ApiResponseDTO<bool>.Failure("Verification link has expired or is invalid.");
        }

        if (user.IsEmailVerified)
        {
            await _auditLogService.LogAsync(
                user.Id, AuditActionType.Update, "User", user.Id, null,
                $"Email verification ATTEMPTED but already verified for {user.Email}",
                "Authentication");
            return ApiResponseDTO<bool>.Success(true, "Account is already verified. You may log in.");
        }

        var now = DateTime.UtcNow;
        user.IsEmailVerified = true;
        user.EmailVerificationToken = null;
        user.EmailVerificationTokenExpiry = null;
        user.IsActive = true;
        user.UpdatedAt = now;

        // Stage 2 of verify-first onboarding: an employee who has not set a permanent password yet gets
        // their first login credentials now that the mailbox is proven. Someone re-verifying a changed
        // email keeps their password and receives no credentials.
        var issueCredentials = !user.IsPasswordChanged;
        string? tempPassword = null;
        if (issueCredentials)
        {
            tempPassword = TemporaryPasswordGenerator.Generate();
            user.PasswordHash = new PasswordHasher<User>().HashPassword(user, tempPassword);
            user.TempPasswordExpiresAtUtc = now.Add(TemporaryPasswordGenerator.Lifetime);
        }

        // Token cleared and credentials rotated in one save, so a replayed link finds nothing (single use).
        // EmailVerificationToken is a concurrency token: a concurrent redemption of the same link loses here.
        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            _logger.LogInformation("Concurrent email verification for user {UserId} was already completed by another request", user.Id);
            return ApiResponseDTO<bool>.Failure("Verification link has expired or is invalid.");
        }

        var fullName = $"{user.FirstName} {user.LastName}".Trim();
        if (string.IsNullOrWhiteSpace(fullName)) fullName = user.EmployeeNumber;

        if (issueCredentials && tempPassword is not null)
        {
            var credentialName = $"{user.FirstName} {user.MiddleName} {user.LastName} {user.Suffix}".Replace("  ", " ").Trim();
            if (string.IsNullOrWhiteSpace(credentialName)) credentialName = user.EmployeeNumber;

            await CompanionPasswordSync.SyncTemporaryPasswordAsync(user, credentialName, tempPassword, _dmsService, _fomsService, _logger);

            if (!string.IsNullOrWhiteSpace(user.Email))
            {
                if (_emailBackgroundQueue is not null)
                    await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateWelcome(user.Email, credentialName, user.EmployeeNumber, tempPassword));
                else
                    await _emailService.SendWelcomeEmailAsync(user.Email, credentialName, user.EmployeeNumber, tempPassword);
            }
        }

        await _auditLogService.LogAsync(
            user.Id, AuditActionType.Update, "User", user.Id, null,
            issueCredentials
                ? $"Email verification COMPLETED for {fullName} ({user.Email}). Account activated and temporary login credentials issued."
                : $"Email verification COMPLETED for {fullName} ({user.Email}). Account activated.",
            "Authentication");

        _logger.LogInformation("Email verified for user {UserId} ({Email}); credentials issued: {CredentialsIssued}", user.Id, user.Email, issueCredentials);

        return ApiResponseDTO<bool>.Success(true, issueCredentials
            ? "Account verified successfully. Your login credentials have been sent to your email."
            : "Account verified successfully. You may now log in.");
    }

    public async Task<ApiResponseDTO<bool>> ResendVerificationAsync(
        Guid? employeeId, string? email, string verificationUrl, string? identifier = null)
    {
        try
        {
            User? user = null;

            if (employeeId.HasValue && employeeId.Value != Guid.Empty)
            {
                user = await _db.Users.FindAsync(employeeId.Value);
            }

            var searchEmail = EmailHelper.AutoCorrectEmail(email?.Trim() ?? string.Empty);
            var searchIdentifier = identifier?.Trim() ?? string.Empty;

            if (user is null && !string.IsNullOrWhiteSpace(searchEmail))
            {
                var emailLower = searchEmail.ToLowerInvariant();
                user = await _db.Users.FirstOrDefaultAsync(u => u.Email.ToLower() == emailLower);
            }

            // Also check raw email in case it wasn't yet corrected in DB
            if (user is null && !string.IsNullOrWhiteSpace(email))
            {
                var rawEmailLower = email.Trim().ToLowerInvariant();
                user = await _db.Users.FirstOrDefaultAsync(u => u.Email.ToLower() == rawEmailLower);
            }

            if (user is null && !string.IsNullOrWhiteSpace(searchIdentifier))
            {
                if (Guid.TryParse(searchIdentifier, out var parsedGuid))
                {
                    user = await _db.Users.FindAsync(parsedGuid);
                }

                if (user is null)
                {
                    var idLower = searchIdentifier.ToLowerInvariant();
                    var correctedIdEmail = searchIdentifier.Contains('@')
                        ? EmailHelper.AutoCorrectEmail(searchIdentifier).ToLowerInvariant()
                        : idLower;

                    user = await _db.Users.FirstOrDefaultAsync(u =>
                        u.EmployeeNumber.ToLower() == idLower ||
                        (u.Username != null && u.Username.ToLower() == idLower) ||
                        u.Email.ToLower() == idLower ||
                        u.Email.ToLower() == correctedIdEmail);
                }
            }

            const string genericMessage = "If an account matches the provided details and requires verification, a verification email has been sent.";

            if (user is null || user.IsEmailVerified || user.IsDeactivated)
                return ApiResponseDTO<bool>.Success(true, genericMessage);

            // If user's email in DB has a typo (e.g. gmaill.com), auto-correct and persist the correction
            if (!string.IsNullOrWhiteSpace(user.Email))
            {
                var correctedDbEmail = EmailHelper.AutoCorrectEmail(user.Email);
                if (!string.IsNullOrWhiteSpace(correctedDbEmail) && !correctedDbEmail.Equals(user.Email, StringComparison.OrdinalIgnoreCase))
                {
                    user.Email = correctedDbEmail;
                }
            }

            if (string.IsNullOrWhiteSpace(user.Email))
                return ApiResponseDTO<bool>.Success(true, genericMessage);

            var dispatchResult = await IssueVerificationTokenAndDispatchAsync(user, verificationUrl, user.Id);
            if (!dispatchResult.IsSuccess)
                return dispatchResult;

            return ApiResponseDTO<bool>.Success(true, genericMessage);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error in ResendVerificationAsync");
            return ApiResponseDTO<bool>.Failure($"Failed to process verification request: {ex.Message}");
        }
    }

    public async Task<ApiResponseDTO<bool>> AdminResendVerificationAsync(
        Guid userId, string verificationUrl, Guid? requestUserId = null)
    {
        try
        {
            var user = await _db.Users.FindAsync(userId);
            if (user is null)
                return ApiResponseDTO<bool>.Failure("Employee not found.");

            if (user.IsEmailVerified)
                return ApiResponseDTO<bool>.Failure("This account's email is already verified.");

            if (user.IsDeactivated)
                return ApiResponseDTO<bool>.Failure("Cannot send verification email to a deactivated account.");

            if (string.IsNullOrWhiteSpace(user.Email))
                return ApiResponseDTO<bool>.Failure("Employee does not have an email address.");

            if (!_emailService.IsConfigured)
                return ApiResponseDTO<bool>.Failure("SMTP is not configured, so the verification email could not be delivered.");

            var dispatchResult = await IssueVerificationTokenAndDispatchAsync(user, verificationUrl, requestUserId ?? user.Id);
            if (!dispatchResult.IsSuccess)
                return dispatchResult;

            return ApiResponseDTO<bool>.Success(true, $"Verification email sent to {user.Email}.");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error in AdminResendVerificationAsync for user {UserId}", userId);
            return ApiResponseDTO<bool>.Failure($"Failed to send verification email: {ex.Message}");
        }
    }

    private async Task<ApiResponseDTO<bool>> IssueVerificationTokenAndDispatchAsync(
        User user, string verificationUrl, Guid auditActorId)
    {
        var now = DateTime.UtcNow;
        var userKey = user.Id.ToString();
        var emailKey = (user.Email ?? string.Empty).Trim().ToLowerInvariant();

        if (TryGetCooldownRemaining(userKey, emailKey, now, out var remainingSeconds))
        {
            return ApiResponseDTO<bool>.Failure($"Please wait {remainingSeconds} second(s) before sending another verification email.");
        }

        var token = GenerateToken();
        user.EmailVerificationToken = TokenHasher.HashToken(token);
        user.EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(24);
        user.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        var fullName = $"{user.FirstName} {user.LastName}".Trim();
        if (string.IsNullOrWhiteSpace(fullName)) fullName = user.EmployeeNumber;

        if (_emailBackgroundQueue is not null)
            await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateVerification(user.Email, fullName, token, verificationUrl));
        else
            await _emailService.SendEmailVerificationAsync(user.Email, fullName, token, verificationUrl);

        if (_emailService.IsConfigured)
            RecordCooldown(userKey, emailKey, now);

        try
        {
            await _auditLogService.LogAsync(
                auditActorId, AuditActionType.Update, "User", user.Id, null,
                $"Verification email RESENT to {fullName} ({user.Email})",
                "Authentication");
        }
        catch (Exception auditEx)
        {
            _logger.LogWarning(auditEx, "Failed to record audit log for verification email resend.");
        }

        _logger.LogInformation("Verification email resent to user {UserId} ({Email})", user.Id, user.Email);
        return ApiResponseDTO<bool>.Success(true);
    }

    public async Task<ApiResponseDTO<EmailVerificationStatusDTO>> GetVerificationStatusAsync(Guid userId)
    {
        var user = await _db.Users.FindAsync(userId);

        if (user is null)
            return ApiResponseDTO<EmailVerificationStatusDTO>.Failure("Employee not found.");

        var isTokenExpired = user.EmailVerificationTokenExpiry.HasValue
            && user.EmailVerificationTokenExpiry.Value < DateTime.UtcNow;

        var status = new EmailVerificationStatusDTO
        {
            UserId = user.Id,
            EmployeeName = $"{user.FirstName} {user.LastName}".Trim(),
            Email = user.Email,
            IsEmailVerified = user.IsEmailVerified,
            TokenExpiry = user.EmailVerificationTokenExpiry,
            IsTokenExpired = isTokenExpired,
            Status = user.IsEmailVerified
                ? "Verified"
                : isTokenExpired
                    ? "Token Expired"
                    : user.EmailVerificationToken != null
                        ? "Pending"
                        : "No Token"
        };

        return ApiResponseDTO<EmailVerificationStatusDTO>.Success(status);
    }

    public async System.Threading.Tasks.Task SendVerificationEmailForUserAsync(Guid userId, string verificationUrl)
    {
        try
        {
            var user = await _db.Users.FindAsync(userId);
            if (user is null)
                return;

            if (!string.IsNullOrWhiteSpace(user.Email))
            {
                var correctedDbEmail = EmailHelper.AutoCorrectEmail(user.Email);
                if (!string.IsNullOrWhiteSpace(correctedDbEmail) && !correctedDbEmail.Equals(user.Email, StringComparison.OrdinalIgnoreCase))
                {
                    user.Email = correctedDbEmail;
                }
            }

            var token = GenerateToken();
            user.EmailVerificationToken = TokenHasher.HashToken(token);
            user.EmailVerificationTokenExpiry = DateTime.UtcNow.AddHours(24);
            await _db.SaveChangesAsync();

            var fullName = $"{user.FirstName} {user.LastName}".Trim();
            if (string.IsNullOrWhiteSpace(fullName)) fullName = user.EmployeeNumber;

            if (!string.IsNullOrWhiteSpace(user.Email))
            {
                if (_emailBackgroundQueue is not null)
                await _emailBackgroundQueue.EnqueueAsync(EmailQueueItem.CreateVerification(user.Email, fullName, token, verificationUrl));
            else
                await _emailService.SendEmailVerificationAsync(user.Email, fullName, token, verificationUrl);
            }

            var now = DateTime.UtcNow;
            if (_emailService.IsConfigured)
                RecordCooldown(user.Id.ToString(), (user.Email ?? string.Empty).Trim().ToLowerInvariant(), now);

            try
            {
                await _auditLogService.LogAsync(
                    userId, AuditActionType.Update, "User", userId, null,
                    $"Verification email SENT to {fullName} ({user.Email})",
                    "Authentication");
            }
            catch (Exception auditEx)
            {
                _logger.LogWarning(auditEx, "Failed to record audit log for verification email send.");
            }

            _logger.LogInformation("Verification email sent to new user {UserId} ({Email})", user.Id, user.Email);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to send verification email for user {UserId}", userId);
        }
    }

    private static bool TryGetCooldownRemaining(string userKey, string emailKey, DateTime now, out int remainingSeconds)
    {
        remainingSeconds = 0;
        DateTime lastSent = DateTime.MinValue;

        if (!string.IsNullOrWhiteSpace(userKey) && _cooldowns.TryGetValue(userKey, out var userTime) && userTime > lastSent)
        {
            lastSent = userTime;
        }

        if (!string.IsNullOrWhiteSpace(emailKey) && _cooldowns.TryGetValue(emailKey, out var emailTime) && emailTime > lastSent)
        {
            lastSent = emailTime;
        }

        if (lastSent != DateTime.MinValue)
        {
            var elapsed = (now - lastSent).TotalSeconds;
            if (elapsed < CooldownSeconds)
            {
                remainingSeconds = Math.Max(1, (int)Math.Ceiling(CooldownSeconds - elapsed));
                return true;
            }
        }

        return false;
    }

    internal static void RecordCooldownForUser(Guid userId, string? email, DateTime now)
    {
        RecordCooldown(userId.ToString(), (email ?? string.Empty).Trim().ToLowerInvariant(), now);
    }

    private static void RecordCooldown(string userKey, string emailKey, DateTime now)
    {
        if (!string.IsNullOrWhiteSpace(userKey))
            _cooldowns[userKey] = now;
        if (!string.IsNullOrWhiteSpace(emailKey))
            _cooldowns[emailKey] = now;
    }

    private string GenerateToken()
    {
        var tokenBytes = RandomNumberGenerator.GetBytes(32);
        return Convert.ToHexString(tokenBytes).ToLowerInvariant();
    }
}
