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
    Task SendLoginLockoutAlertEmailAsync(string toEmail, string toName, int failedAttempts, int lockoutTier, int lockoutDurationMinutes, string deviceName, string ipAddress, DateTime occurredAtUtc);
}
