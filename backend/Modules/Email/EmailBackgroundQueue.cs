using System.Threading.Channels;

namespace Backend.Modules.Email;

public enum EmailJobKind
{
    TaskNotification = 0,
    EmailVerification = 1,
    WelcomeCredentials = 2,
    RawHtml = 3,
    MfaOtpCode = 4,
    LoginLockoutSecurityAlert = 5,
    EmailChangeVerification = 6,
    EmailChangeSecurityAlert = 7,
    NewSignInSecurityAlert = 8
}

public sealed record EmailQueueItem
{
    public EmailJobKind Kind { get; init; } = EmailJobKind.TaskNotification;
    public string ToEmail { get; init; }
    public string ToName { get; init; }
    public string Title { get; init; }
    public string Message { get; init; }
    public string? TokenOrPassword { get; init; }
    public string? UrlOrEmployeeNumber { get; init; }

    // Email OTP MFA context (MfaOtpCode only; the code itself travels in TokenOrPassword)
    public int ExpiresInMinutes { get; init; }
    public string? DeviceName { get; init; }
    public string? Location { get; init; }

    // Login lockout security alert context (LoginLockoutSecurityAlert only; DeviceName is shared)
    public int FailedAttempts { get; init; }
    public int LockoutTier { get; init; }
    public int LockoutDurationMinutes { get; init; }
    public string? IpAddress { get; init; }
    public DateTime OccurredAtUtc { get; init; }

    // Email change security alert context (EmailChangeSecurityAlert only; OccurredAtUtc is shared)
    public string? PendingNewEmail { get; init; }
    public string? InitiatedBy { get; init; }
    public bool Completed { get; init; }

    // New sign-in security alert context (NewSignInSecurityAlert only; DeviceName, Location, IpAddress and
    // OccurredAtUtc are shared)
    public string? Browser { get; init; }
    public string? OperatingSystem { get; init; }
    public string? SignInMethod { get; init; }

    // Preserved 4-arg constructor for existing TaskNotification callers & tests
    public EmailQueueItem(string toEmail, string toName, string title, string message)
    {
        Kind = EmailJobKind.TaskNotification;
        ToEmail = toEmail;
        ToName = toName;
        Title = title;
        Message = message;
    }

    public static EmailQueueItem CreateVerification(string toEmail, string toName, string verificationToken, string verificationUrl) =>
        new(toEmail, toName, "Verify Your Email - STARS", string.Empty)
        {
            Kind = EmailJobKind.EmailVerification,
            TokenOrPassword = verificationToken,
            UrlOrEmployeeNumber = verificationUrl
        };

    public static EmailQueueItem CreateEmailChangeVerification(string toEmail, string toName, string verificationToken, string verificationUrl) =>
        new(toEmail, toName, EmailService.EmailChangeVerificationSubject, string.Empty)
        {
            Kind = EmailJobKind.EmailChangeVerification,
            TokenOrPassword = verificationToken,
            UrlOrEmployeeNumber = verificationUrl
        };

    public static EmailQueueItem CreateEmailChangeSecurityAlert(
        string oldEmail, string toName, string pendingNewEmail, string initiatedBy, bool completed, DateTime occurredAtUtc) =>
        new(oldEmail, toName, completed ? EmailService.EmailChangeCompletedAlertSubject : EmailService.EmailChangeRequestedAlertSubject, string.Empty)
        {
            Kind = EmailJobKind.EmailChangeSecurityAlert,
            PendingNewEmail = pendingNewEmail,
            InitiatedBy = initiatedBy,
            Completed = completed,
            OccurredAtUtc = occurredAtUtc
        };

    public static EmailQueueItem CreateWelcome(string toEmail, string toName, string employeeNumber, string tempPassword) =>
        new(toEmail, toName, "Welcome to STARS | Your Login Credentials", string.Empty)
        {
            Kind = EmailJobKind.WelcomeCredentials,
            TokenOrPassword = tempPassword,
            UrlOrEmployeeNumber = employeeNumber
        };

    public static EmailQueueItem CreateMfaOtp(string toEmail, string toName, string otpCode, int expiresInMinutes, string deviceName, string location) =>
        new(toEmail, toName, EmailService.MfaOtpEmailSubject, string.Empty)
        {
            Kind = EmailJobKind.MfaOtpCode,
            TokenOrPassword = otpCode,
            ExpiresInMinutes = expiresInMinutes,
            DeviceName = deviceName,
            Location = location
        };

    public static EmailQueueItem CreateLoginLockoutAlert(
        string toEmail,
        string toName,
        int failedAttempts,
        int lockoutTier,
        int lockoutDurationMinutes,
        string deviceName,
        string ipAddress,
        DateTime occurredAtUtc) =>
        new(toEmail, toName, EmailService.LoginLockoutAlertEmailSubject, string.Empty)
        {
            Kind = EmailJobKind.LoginLockoutSecurityAlert,
            FailedAttempts = failedAttempts,
            LockoutTier = lockoutTier,
            LockoutDurationMinutes = lockoutDurationMinutes,
            DeviceName = deviceName,
            IpAddress = ipAddress,
            OccurredAtUtc = occurredAtUtc
        };

    public static EmailQueueItem CreateNewSignInAlert(
        string toEmail,
        string toName,
        string deviceName,
        string browser,
        string operatingSystem,
        string location,
        string ipAddress,
        string signInMethod,
        DateTime occurredAtUtc) =>
        new(toEmail, toName, EmailService.NewSignInAlertEmailSubject, string.Empty)
        {
            Kind = EmailJobKind.NewSignInSecurityAlert,
            DeviceName = deviceName,
            Browser = browser,
            OperatingSystem = operatingSystem,
            Location = location,
            IpAddress = ipAddress,
            SignInMethod = signInMethod,
            OccurredAtUtc = occurredAtUtc
        };

    /// <summary>
    /// Never prints OTP codes, tokens or temporary passwords, so a logged queue item cannot leak them (SEC-18).
    /// </summary>
    public override string ToString() =>
        $"EmailQueueItem {{ Kind = {Kind}, ToEmail = {ToEmail}, Title = {Title} }}";

    public static EmailQueueItem CreateRawHtml(string toEmail, string subject, string htmlBody) =>
        new(toEmail, string.Empty, subject, htmlBody)
        {
            Kind = EmailJobKind.RawHtml
        };
}

public interface IEmailBackgroundQueue
{
    ValueTask EnqueueAsync(EmailQueueItem item, CancellationToken cancellationToken = default);
    ValueTask<EmailQueueItem> DequeueAsync(CancellationToken cancellationToken);
    bool TryDequeue(out EmailQueueItem? item);
}

public sealed class EmailBackgroundQueue : IEmailBackgroundQueue
{
    private readonly Channel<EmailQueueItem> _queue;

    public EmailBackgroundQueue(int capacity = 500)
    {
        var options = new BoundedChannelOptions(capacity)
        {
            FullMode = BoundedChannelFullMode.Wait,
            SingleReader = true,
            SingleWriter = false
        };
        _queue = Channel.CreateBounded<EmailQueueItem>(options);
    }

    public ValueTask EnqueueAsync(EmailQueueItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return _queue.Writer.WriteAsync(item, cancellationToken);
    }

    public ValueTask<EmailQueueItem> DequeueAsync(CancellationToken cancellationToken)
    {
        return _queue.Reader.ReadAsync(cancellationToken);
    }

    public bool TryDequeue(out EmailQueueItem? item)
    {
        return _queue.Reader.TryRead(out item);
    }
}
