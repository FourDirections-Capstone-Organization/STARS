namespace Backend.Modules.Email;

public interface IEmailService
{
    bool IsConfigured { get; }
    Task<bool> SendRawEmailAsync(string toEmail, string subject, string htmlBody);
    Task SendWelcomeEmailAsync(string toEmail, string toName, string employeeNumber, string tempPassword);
    Task SendPasswordResetEmailAsync(string toEmail, string toName, string resetToken, string resetUrl);
    Task SendEmailVerificationAsync(string toEmail, string toName, string verificationToken, string verificationUrl);
    Task SendTaskNotificationEmailAsync(string toEmail, string toName, string title, string message);
    Task SendOverdueEscalationEmailAsync(string toEmail, string toName, string taskTitle, DateTime deadline);
    Task SendMfaOtpEmailAsync(string toEmail, string toName, string otpCode, int expiresInMinutes, string deviceName, string location);
    Task SendEmailChangeVerificationAsync(string toEmail, string toName, string verificationToken, string verificationUrl);
    Task SendEmailChangeSecurityAlertAsync(string oldEmail, string toName, string pendingNewEmail, string initiatedBy, bool completed, DateTime occurredAtUtc);
    Task SendLoginLockoutAlertEmailAsync(string toEmail, string toName, int failedAttempts, int lockoutTier, int lockoutDurationMinutes, string deviceName, string ipAddress, DateTime occurredAtUtc);
    Task SendNewSignInAlertEmailAsync(string toEmail, string toName, string deviceName, string browser, string operatingSystem, string location, string ipAddress, string signInMethod, DateTime occurredAtUtc);
}
