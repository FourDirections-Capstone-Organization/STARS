using MailKit.Net.Smtp;
using MailKit.Security;
using MimeKit;
using Microsoft.Extensions.Options;
using Backend.Modules.Utilities;

namespace Backend.Modules.Email;

public class SmtpSettings
{
    public string Host { get; set; } = string.Empty;
    public int Port { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
    public string FromEmail { get; set; } = string.Empty;
    public string FromName { get; set; } = string.Empty;
}

public class EmailService : IEmailService
{
    private readonly SmtpSettings _smtpSettings;
    private readonly ILogger<EmailService> _logger;
    private readonly string _frontendUrl;
    private readonly string _centralLoginUrl;
    private readonly bool _isDevelopment;

    public const string DefaultCentralLoginUrl = "https://speedex-system.vercel.app/login";

    public EmailService(
        IOptions<SmtpSettings> smtpSettings,
        ILogger<EmailService> logger,
        IConfiguration configuration,
        IHostEnvironment? environment = null)
    {
        _smtpSettings = ResolveEffectiveSettings(smtpSettings.Value, configuration);
        _logger = logger;
        _frontendUrl = configuration["AppSettings:FrontendUrl"] ?? "https://stars-two-chi.vercel.app";
        // Unified Login Portal; the env var AppSettings__CentralLoginUrl maps to this key
        var centralLoginUrl = configuration["AppSettings:CentralLoginUrl"];
        _centralLoginUrl = string.IsNullOrWhiteSpace(centralLoginUrl) ? DefaultCentralLoginUrl : centralLoginUrl.Trim();
        _isDevelopment = environment?.IsDevelopment() ?? false;
    }

    public bool IsConfigured =>
        !IsPlaceholderOrEmpty(_smtpSettings.Host) &&
        !IsPlaceholderOrEmpty(_smtpSettings.Username) &&
        !IsPlaceholderOrEmpty(_smtpSettings.Password);

    public static bool IsPlaceholderOrEmpty(string? value) =>
        string.IsNullOrWhiteSpace(value) ||
        value.Contains("YOUR_SMTP_APP_PASSWORD", StringComparison.OrdinalIgnoreCase) ||
        value.Contains("YOUR_SMTP_EMAIL_ADDRESS", StringComparison.OrdinalIgnoreCase);

    public static SecureSocketOptions ResolveSecureSocketOptions(int port) => port switch
    {
        465 => SecureSocketOptions.SslOnConnect,
        587 => SecureSocketOptions.StartTls,
        _ => SecureSocketOptions.Auto
    };

    public static SmtpSettings ResolveEffectiveSettings(SmtpSettings configured, IConfiguration configuration)
    {
        var host = !IsPlaceholderOrEmpty(configured.Host)
            ? configured.Host
            : configuration["SMTP_HOST"] ?? string.Empty;

        var port = configured.Port > 0
            ? configured.Port
            : int.TryParse(configuration["SMTP_PORT"], out var envPort) && envPort > 0
                ? envPort
                : 587;

        var username = !IsPlaceholderOrEmpty(configured.Username)
            ? configured.Username
            : configuration["SMTP_USERNAME"] ?? string.Empty;

        var password = !IsPlaceholderOrEmpty(configured.Password)
            ? configured.Password
            : configuration["SMTP_PASSWORD"] ?? string.Empty;

        var fromEmail = !IsPlaceholderOrEmpty(configured.FromEmail)
            ? configured.FromEmail
            : configuration["SMTP_FROM_EMAIL"] ?? string.Empty;

        if ((string.IsNullOrWhiteSpace(fromEmail) ||
             fromEmail.Equals("noreply@stars.com", StringComparison.OrdinalIgnoreCase)) &&
            host.Contains("smtp.gmail.com", StringComparison.OrdinalIgnoreCase) &&
            !IsPlaceholderOrEmpty(username))
        {
            fromEmail = username;
        }

        var fromName = !string.IsNullOrWhiteSpace(configured.FromName)
            ? configured.FromName
            : configuration["SMTP_FROM_NAME"] ?? "STARS System";

        return new SmtpSettings
        {
            Host = host,
            Port = port,
            Username = username,
            Password = password,
            FromEmail = fromEmail,
            FromName = fromName
        };
    }

    public (string Subject, string HtmlBody) BuildWelcomeEmail(string toName, string employeeNumber, string tempPassword)
    {
        var subject = "Welcome to STARS | Your Login Credentials";
        // Encoded so '&' (part of the temporary password alphabet) or markup in a name cannot break the HTML
        var safeName = System.Net.WebUtility.HtmlEncode(toName ?? string.Empty);
        var safeEmployeeNumber = System.Net.WebUtility.HtmlEncode(employeeNumber ?? string.Empty);
        var safePassword = System.Net.WebUtility.HtmlEncode(tempPassword ?? string.Empty);
        var safeLoginUrl = System.Net.WebUtility.HtmlEncode(_centralLoginUrl);
        var body = $@"
            <html>
            <body style='font-family: Arial, sans-serif; line-height: 1.6; color: #333;'>
                <div style='max-width: 600px; margin: 0 auto; padding: 20px;'>
                    <h2 style='color: #1B254B;'>Welcome to STARS!</h2>
                    <p>Dear {safeName},</p>
                    <p>Your email address has been verified and your account in the Speedex Task Allocation &amp; Review System (STARS) is now active.</p>

                    <div style='background-color: #f5f5f5; padding: 15px; border-radius: 5px; margin: 20px 0;'>
                        <h3 style='margin-top: 0; color: #1B254B;'>Your Login Credentials:</h3>
                        <p><strong>Employee ID:</strong> {safeEmployeeNumber}</p>
                        <p><strong>Temporary Password:</strong> <span style='font-family: Consolas, monospace;'>{safePassword}</span></p>
                    </div>

                    <p><strong>Important:</strong> This temporary password expires in 24 hours. You will be prompted to set a permanent password on your first login.</p>

                    <p>If your temporary password expires before you sign in, please contact your manager to resend your login credentials.</p>

                    <p>You can login at: <a href='{safeLoginUrl}' style='color: #00A99D;'>{safeLoginUrl}</a></p>
                    
                    <p>If you have any questions, please contact your manager or IT support.</p>
                    
                    <p>Best regards,<br/>STARS System Administrator</p>
                    
                    <hr style='border: none; border-top: 1px solid #eee; margin: 20px 0;'/>
                    <p style='font-size: 12px; color: #999;'>This is an automated message. Please do not reply to this email.</p>
                </div>
            </body>
            </html>
        ";
        return (subject, body);
    }

    public async Task SendWelcomeEmailAsync(string toEmail, string toName, string employeeNumber, string tempPassword)
    {
        var (subject, body) = BuildWelcomeEmail(toName, employeeNumber, tempPassword);
        await SendEmailAsync(toEmail, subject, body);
    }

    public async Task SendPasswordResetEmailAsync(string toEmail, string toName, string resetToken, string resetUrl)
    {
        var subject = "Password Reset Request - STARS";
        var resetLink = $"{resetUrl}?token={resetToken}";
        var body = $@"
            <html>
            <body style='font-family: Arial, sans-serif; line-height: 1.6; color: #333;'>
                <div style='max-width: 600px; margin: 0 auto; padding: 20px;'>
                    <h2 style='color: #1B254B;'>Password Reset Request</h2>
                    <p>Dear {toName},</p>
                    <p>We received a request to reset your password for your STARS account.</p>
                    
                    <p>Click the button below to reset your password:</p>
                    
                    <div style='text-align: center; margin: 30px 0;'>
                        <a href='{resetLink}' style='background-color: #00A99D; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; display: inline-block;'>Reset Password</a>
                    </div>
                    
                    <p>Or copy and paste this link into your browser:</p>
                    <p style='word-break: break-all; color: #00A99D;'>{resetLink}</p>
                    
                    <p><strong>Note:</strong> This link will expire in 1 hour for security purposes.</p>
                    
                    <p>If you did not request a password reset, please ignore this email or contact IT support if you have concerns.</p>
                    
                    <p>Best regards,<br/>STARS System Administrator</p>
                    
                    <hr style='border: none; border-top: 1px solid #eee; margin: 20px 0;'/>
                    <p style='font-size: 12px; color: #999;'>This is an automated message. Please do not reply to this email.</p>
                </div>
            </body>
            </html>
        ";

        await SendEmailAsync(toEmail, subject, body);
    }

    // ---- Centralized email layout (the Verify Email design) ----

    public const string DefaultEmailFooterNote = "This is an automated message. Please do not reply to this email.";

    /// <summary>
    /// The shared STARS email shell: heading, greeting, body, optional centered CTA button, closing content,
    /// sign-off and footer. <paramref name="recipientName"/>, <paramref name="heading"/> and the CTA values are
    /// encoded here; <paramref name="bodyHtml"/> and <paramref name="closingHtml"/> must already be safe HTML.
    /// </summary>
    private static string BuildStandardEmailLayout(
        string heading,
        string recipientName,
        string bodyHtml,
        string? ctaText = null,
        string? ctaUrl = null,
        string? closingHtml = null,
        string headingColor = "#1B254B",
        string ctaColor = "#00A99D",
        string signOff = "STARS System Administrator",
        string footerNote = DefaultEmailFooterNote)
    {
        var safeHeading = System.Net.WebUtility.HtmlEncode(heading ?? string.Empty);
        var safeName = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(recipientName) ? "STARS User" : recipientName);
        var cta = string.IsNullOrWhiteSpace(ctaText) || string.IsNullOrWhiteSpace(ctaUrl)
            ? string.Empty
            : $@"
                    <div style='text-align: center; margin: 30px 0;'>
                        <a href='{System.Net.WebUtility.HtmlEncode(ctaUrl)}' style='background-color: {ctaColor}; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; display: inline-block;'>{System.Net.WebUtility.HtmlEncode(ctaText)}</a>
                    </div>";

        return $@"
            <html>
            <body style='font-family: Arial, sans-serif; line-height: 1.6; color: #333;'>
                <div style='max-width: 600px; margin: 0 auto; padding: 20px;'>
                    <h2 style='color: {headingColor};'>{safeHeading}</h2>
                    <p>Dear {safeName},</p>
                    {bodyHtml}{cta}
                    {closingHtml}
                    <p>Best regards,<br/>{System.Net.WebUtility.HtmlEncode(signOff)}</p>
                    <hr style='border: none; border-top: 1px solid #eee; margin: 20px 0;'/>
                    <p style='font-size: 12px; color: #999;'>{System.Net.WebUtility.HtmlEncode(footerNote)}</p>
                </div>
            </body>
            </html>
        ";
    }

    /// <summary>Light details/callout box of the shared layout. Labels and values are encoded here.</summary>
    private static string BuildEmailDetailsBox(string accentColor, params (string Label, string Value)[] rows)
    {
        var lines = string.Join(string.Empty, rows.Select((row, i) =>
            $"<p style='margin: {(i == 0 ? "0" : "4px 0 0")};'><strong>{System.Net.WebUtility.HtmlEncode(row.Label)}:</strong> {System.Net.WebUtility.HtmlEncode(row.Value ?? string.Empty)}</p>"));
        return $"<div style='background-color: #F8FAFC; border-left: 4px solid {accentColor}; border-radius: 5px; padding: 12px 16px; margin: 20px 0;'>{lines}</div>";
    }

    private static string FormatEmailUtc(DateTime value) =>
        DateTime.SpecifyKind(value, DateTimeKind.Utc).ToString("MMMM d, yyyy 'at' HH:mm 'UTC'", System.Globalization.CultureInfo.InvariantCulture);

    /// <summary>Encoded link the reader can copy when the button does not work.</summary>
    private static string BuildCopyLinkHtml(string url)
    {
        var safeLink = System.Net.WebUtility.HtmlEncode(url);
        return $@"<p>Or copy and paste this link into your browser:</p>
                    <p style='word-break: break-all; color: #00A99D;'>{safeLink}</p>";
    }

    public (string Subject, string HtmlBody) BuildEmailVerificationEmail(string toName, string verificationToken, string verificationUrl)
    {
        var subject = "Verify Your Email - STARS";
        var verificationLink = $"{verificationUrl}?token={Uri.EscapeDataString(verificationToken ?? string.Empty)}";
        var body = BuildStandardEmailLayout(
            "Verify Your Email Address",
            toName ?? string.Empty,
            @"<p>An account has been created for you in STARS. Please verify your email address to activate it.</p>
                    <p>Click the button below to verify your email:</p>",
            "Verify Email",
            verificationLink,
            BuildCopyLinkHtml(verificationLink) + @"
                    <p>Once you verify your email, your login credentials will be sent to this address automatically.</p>
                    <p><strong>Note:</strong> This link will expire in 24 hours.</p>
                    <p>If you did not create an account, please ignore this email.</p>");
        return (subject, body);
    }

    public async Task SendEmailVerificationAsync(string toEmail, string toName, string verificationToken, string verificationUrl)
    {
        var (subject, body) = BuildEmailVerificationEmail(toName, verificationToken, verificationUrl);
        await SendEmailAsync(toEmail, subject, body);
    }

    public const string EmailChangeVerificationSubject = "Confirm Your New Email Address - STARS";

    /// <summary>Confirmation link for a requested email change, sent only to the new address.</summary>
    public (string Subject, string HtmlBody) BuildEmailChangeVerificationEmail(string toName, string verificationToken, string verificationUrl)
    {
        var verificationLink = $"{verificationUrl}?token={Uri.EscapeDataString(verificationToken ?? string.Empty)}";
        var body = BuildStandardEmailLayout(
            "Confirm Your New Email Address",
            toName,
            "<p>A request was made to change the email address on your STARS account to this address. Confirm it to finish the change.</p>",
            "Verify Email Change",
            verificationLink,
            BuildCopyLinkHtml(verificationLink) + @"
                    <p>Until you confirm, sign-in and notifications stay on your current email address. Your password does not change.</p>
                    <p><strong>Note:</strong> This link expires in 24 hours and works only once.</p>
                    <p>If you did not request this change, ignore this email and your account will stay as it is.</p>");
        return (EmailChangeVerificationSubject, body);
    }

    public async Task SendEmailChangeVerificationAsync(string toEmail, string toName, string verificationToken, string verificationUrl)
    {
        var (subject, body) = BuildEmailChangeVerificationEmail(toName, verificationToken, verificationUrl);
        await SendEmailAsync(toEmail, subject, body);
    }

    public const string EmailChangeRequestedAlertSubject = "STARS Security Alert: Email Change Requested";
    public const string EmailChangeCompletedAlertSubject = "STARS Security Alert: Your Email Address Was Changed";

    /// <summary>
    /// Out-of-band alert to the previously verified address (OWASP ASVS V2.2.3 / NIST SP 800-63B §6.1.2),
    /// so the owner can spot a change they did not make. Holds no token or link (SEC-18).
    /// </summary>
    public (string Subject, string HtmlBody) BuildEmailChangeSecurityAlertEmail(
        string toName, string pendingNewEmail, string initiatedBy, bool completed, DateTime occurredAtUtc)
    {
        var safeName = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(toName) ? "STARS User" : toName);
        var safeNewEmail = System.Net.WebUtility.HtmlEncode(pendingNewEmail ?? string.Empty);
        var safeInitiator = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(initiatedBy) ? "You" : initiatedBy);
        var safeTime = System.Net.WebUtility.HtmlEncode(
            DateTime.SpecifyKind(occurredAtUtc, DateTimeKind.Utc).ToString("MMMM d, yyyy 'at' HH:mm 'UTC'", System.Globalization.CultureInfo.InvariantCulture));
        var subject = completed ? EmailChangeCompletedAlertSubject : EmailChangeRequestedAlertSubject;
        var summary = completed
            ? $"The email address on your STARS account was changed to <strong>{safeNewEmail}</strong>. Sign-in and notifications now use the new address."
            : $"A request was made to change the email address on your STARS account to <strong>{safeNewEmail}</strong>. The change only takes effect once the new address is confirmed; until then, sign-in and notifications stay on this address.";
        var body = $@"
            <html>
            <body style='margin: 0; padding: 0; background-color: #F8FAFC; font-family: Inter, Arial, sans-serif; line-height: 1.6; color: #0B1437;'>
                <div style='max-width: 560px; margin: 0 auto; padding: 24px;'>
                    <div style='background-color: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 12px; overflow: hidden;'>
                        <div style='background-color: #0B1437; padding: 18px 24px;'>
                            <span style='font-family: Montserrat, Arial, sans-serif; font-size: 18px; font-weight: 700; color: #FFFFFF; letter-spacing: 0.5px;'>STARS</span>
                            <span style='font-size: 12px; color: #F59E0B; margin-left: 8px; letter-spacing: 1px;'>SECURITY ALERT</span>
                        </div>
                        <div style='padding: 24px;'>
                            <p style='margin-top: 0;'>Dear {safeName},</p>
                            <p>{summary}</p>
                            <div style='background-color: #F8FAFC; border: 1px solid #EEF2F6; border-radius: 8px; padding: 12px 16px; margin: 20px 0; font-size: 14px;'>
                                <p style='margin: 0;'><strong>Time:</strong> {safeTime}</p>
                                <p style='margin: 4px 0 0;'><strong>Requested by:</strong> {safeInitiator}</p>
                            </div>
                            <div style='background-color: #FFF7ED; border-left: 4px solid #F59E0B; border-radius: 6px; padding: 12px 16px; font-size: 14px;'>
                                <strong>Did not request this?</strong> Contact your Manager right away so the change can be cancelled, and change your password.
                            </div>
                        </div>
                    </div>
                    <p style='font-size: 12px; color: #64748B; text-align: center; margin-top: 16px;'>This is an automated message. Please do not reply to this email.</p>
                </div>
            </body>
            </html>
        ";
        return (subject, body);
    }

    public async Task SendEmailChangeSecurityAlertAsync(
        string oldEmail, string toName, string pendingNewEmail, string initiatedBy, bool completed, DateTime occurredAtUtc)
    {
        var (subject, body) = BuildEmailChangeSecurityAlertEmail(toName, pendingNewEmail, initiatedBy, completed, occurredAtUtc);
        await SendEmailAsync(oldEmail, subject, body);
    }

    /// <summary>Task notification in the shared layout; title, name and message are HTML-encoded.</summary>
    public (string Subject, string HtmlBody) BuildTaskNotificationEmail(string toName, string title, string message)
    {
        var subject = $"STARS Notification: {title}";
        var safeMessage = System.Net.WebUtility.HtmlEncode(message ?? string.Empty)
            .Replace("\r\n", "\n").Replace("\n", "<br/>");
        var body = BuildStandardEmailLayout(
            string.IsNullOrWhiteSpace(title) ? "STARS Notification" : title,
            toName,
            $"<div style='background-color: #F8FAFC; border-left: 4px solid #00A99D; border-radius: 5px; padding: 12px 16px; margin: 20px 0;'><p style='margin: 0;'>{safeMessage}</p></div>",
            "View in STARS",
            _frontendUrl,
            signOff: "STARS System");
        return (subject, body);
    }

    public async Task SendTaskNotificationEmailAsync(string toEmail, string toName, string title, string message)
    {
        var (subject, body) = BuildTaskNotificationEmail(toName, title, message);
        await SendEmailAsync(toEmail, subject, body);
    }

    /// <summary>Overdue escalation in the shared layout with the urgent red accent; values are HTML-encoded.</summary>
    public (string Subject, string HtmlBody) BuildOverdueEscalationEmail(string toName, string taskTitle, DateTime deadline)
    {
        const string alertColor = "#e74c3c";
        var subject = $"STARS ALERT: Task Overdue - {taskTitle}";
        var body = BuildStandardEmailLayout(
            "Task Overdue Alert",
            toName,
            BuildEmailDetailsBox(alertColor,
                ("Task", taskTitle ?? string.Empty),
                ("Deadline was", deadline.ToString("MMM dd, yyyy h:mm tt", System.Globalization.CultureInfo.InvariantCulture)))
            + "<p>This task has passed its deadline and requires immediate attention.</p>",
            "View Task",
            _frontendUrl,
            headingColor: alertColor,
            ctaColor: alertColor,
            signOff: "STARS System",
            footerNote: "This is an automated escalation alert.");
        return (subject, body);
    }

    public async Task SendOverdueEscalationEmailAsync(string toEmail, string toName, string taskTitle, DateTime deadline)
    {
        var (subject, body) = BuildOverdueEscalationEmail(toName, taskTitle, deadline);
        await SendEmailAsync(toEmail, subject, body);
    }

    public const string NewSignInAlertEmailSubject = "STARS Security Alert: New Sign-In to Your Account";

    /// <summary>
    /// Out-of-band alert sent when another device signs in while the account is already signed in elsewhere
    /// (NIST SP 800-63B, OWASP Authentication Cheat Sheet). Holds only sign-in context: never tokens or
    /// passwords (SEC-18). Every value is HTML-encoded.
    /// </summary>
    public (string Subject, string HtmlBody) BuildNewSignInAlertEmail(
        string toName,
        string deviceName,
        string browser,
        string operatingSystem,
        string location,
        string ipAddress,
        string signInMethod,
        DateTime occurredAtUtc)
    {
        static string Or(string? value, string fallback) => string.IsNullOrWhiteSpace(value) ? fallback : value;

        var details = BuildEmailDetailsBox("#00A99D",
            ("Device", Or(deviceName, "Unknown device")),
            ("Browser / OS", $"{Or(browser, "Unknown browser")} on {Or(operatingSystem, "Unknown OS")}"),
            ("Approximate location", Or(location, "Approximate location unavailable")),
            ("IP address", Or(ipAddress, "Unavailable")),
            ("Time", FormatEmailUtc(occurredAtUtc)),
            ("Sign-in method", Or(signInMethod, "Password")));

        var body = BuildStandardEmailLayout(
            "New Sign-In to Your Account",
            toName,
            "<p>Your Speedex Task Allocation &amp; Review System (STARS) account was just signed in on another device while you were already signed in.</p>"
            + details
            + "<p>If this was you, no action is needed.</p>",
            "Review Active Sessions",
            _frontendUrl,
            "<div style='background-color: #FFF7ED; border-left: 4px solid #F59E0B; border-radius: 5px; padding: 12px 16px; margin: 20px 0;'>"
            + "<strong>Did not sign in?</strong> Review your active sessions, sign out any device you do not recognise, change your password and let your Manager know."
            + "</div>");
        return (NewSignInAlertEmailSubject, body);
    }

    public async Task SendNewSignInAlertEmailAsync(
        string toEmail,
        string toName,
        string deviceName,
        string browser,
        string operatingSystem,
        string location,
        string ipAddress,
        string signInMethod,
        DateTime occurredAtUtc)
    {
        var (subject, body) = BuildNewSignInAlertEmail(toName, deviceName, browser, operatingSystem, location, ipAddress, signInMethod, occurredAtUtc);
        await SendEmailAsync(toEmail, subject, body);
    }

    public const string MfaOtpEmailSubject = "Your STARS Sign-In Verification Code";

    /// <summary>
    /// Builds the email OTP message. The code is only placed in the HTML body;
    /// callers must never log it (SEC-18).
    /// </summary>
    public (string Subject, string HtmlBody) BuildMfaOtpEmail(string toName, string otpCode, int expiresInMinutes, string deviceName, string location)
    {
        var safeName = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(toName) ? "STARS User" : toName);
        var safeCode = System.Net.WebUtility.HtmlEncode(otpCode);
        var safeDevice = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(deviceName) ? "Unknown Device" : deviceName);
        var safeLocation = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(location) ? "Approximate location unavailable" : location);
        var minutes = Math.Max(1, expiresInMinutes);
        var minutesLabel = minutes == 1 ? "1 minute" : $"{minutes} minutes";

        var body = $@"
            <html>
            <body style='margin: 0; padding: 0; background-color: #F8FAFC; font-family: Inter, Arial, sans-serif; line-height: 1.6; color: #0B1437;'>
                <div style='max-width: 560px; margin: 0 auto; padding: 24px;'>
                    <div style='background-color: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 12px; overflow: hidden;'>
                        <div style='background-color: #0B1437; padding: 18px 24px;'>
                            <span style='font-family: Montserrat, Arial, sans-serif; font-size: 18px; font-weight: 700; color: #FFFFFF; letter-spacing: 0.5px;'>STARS</span>
                            <span style='font-size: 12px; color: #00A99D; margin-left: 8px; letter-spacing: 1px;'>TWO-FACTOR VERIFICATION</span>
                        </div>
                        <div style='padding: 24px;'>
                            <p style='margin-top: 0;'>Dear {safeName},</p>
                            <p>Use this verification code to finish signing in to the Speedex Task Allocation &amp; Review System (STARS):</p>

                            <div style='text-align: center; margin: 28px 0;'>
                                <div style='display: inline-block; background-color: #EEF2F6; border: 1px solid #CBD5E1; border-radius: 10px; padding: 16px 28px; font-family: Consolas, ""Courier New"", monospace; font-size: 34px; font-weight: 700; letter-spacing: 10px; color: #00776D;'>{safeCode}</div>
                            </div>

                            <p style='text-align: center; margin: 0 0 24px;'><strong>This code expires in {minutesLabel}</strong> and can only be used once.</p>

                            <div style='background-color: #F8FAFC; border: 1px solid #EEF2F6; border-radius: 8px; padding: 12px 16px; margin-bottom: 20px; font-size: 14px;'>
                                <p style='margin: 0;'><strong>Device:</strong> {safeDevice}</p>
                                <p style='margin: 4px 0 0;'><strong>Approximate location:</strong> {safeLocation}</p>
                            </div>

                            <div style='background-color: #FFF7ED; border-left: 4px solid #F59E0B; border-radius: 6px; padding: 12px 16px; font-size: 14px;'>
                                <strong>Did not try to sign in?</strong> Someone may know your password. Do not share this code, and change your password immediately.
                            </div>

                            <p style='margin-bottom: 0;'>Speedex will never ask you for this code by phone, chat or email.</p>
                        </div>
                    </div>
                    <p style='font-size: 12px; color: #64748B; text-align: center; margin-top: 16px;'>This is an automated message. Please do not reply to this email.</p>
                </div>
            </body>
            </html>
        ";
        return (MfaOtpEmailSubject, body);
    }

    public async Task SendMfaOtpEmailAsync(string toEmail, string toName, string otpCode, int expiresInMinutes, string deviceName, string location)
    {
        var (subject, body) = BuildMfaOtpEmail(toName, otpCode, expiresInMinutes, deviceName, location);
        await SendEmailAsync(toEmail, subject, body);
    }

    public const string LoginLockoutAlertEmailSubject = "STARS Security Alert: Sign-In Temporarily Locked";

    /// <summary>
    /// Builds the out-of-band alert sent once per lockout tier. Holds only the time, attempt count,
    /// cooldown, IP and device: never passwords or tokens (SEC-18).
    /// </summary>
    public (string Subject, string HtmlBody) BuildLoginLockoutAlertEmail(
        string toName,
        int failedAttempts,
        int lockoutTier,
        int lockoutDurationMinutes,
        string deviceName,
        string ipAddress,
        DateTime occurredAtUtc)
    {
        var safeName = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(toName) ? "STARS User" : toName);
        var safeDevice = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(deviceName) ? "Unknown Device" : deviceName);
        var safeIp = System.Net.WebUtility.HtmlEncode(string.IsNullOrWhiteSpace(ipAddress) ? "Unavailable" : ipAddress);
        var safeTime = System.Net.WebUtility.HtmlEncode(
            DateTime.SpecifyKind(occurredAtUtc, DateTimeKind.Utc).ToString("MMMM d, yyyy 'at' HH:mm 'UTC'", System.Globalization.CultureInfo.InvariantCulture));
        var attempts = Math.Max(1, failedAttempts);
        var tier = Math.Max(1, lockoutTier);
        var minutes = Math.Max(1, lockoutDurationMinutes);
        var minutesLabel = minutes == 1 ? "1 minute" : $"{minutes} minutes";

        var body = $@"
            <html>
            <body style='margin: 0; padding: 0; background-color: #F8FAFC; font-family: Inter, Arial, sans-serif; line-height: 1.6; color: #0B1437;'>
                <div style='max-width: 560px; margin: 0 auto; padding: 24px;'>
                    <div style='background-color: #FFFFFF; border: 1px solid #CBD5E1; border-radius: 12px; overflow: hidden;'>
                        <div style='background-color: #0B1437; padding: 18px 24px;'>
                            <span style='font-family: Montserrat, Arial, sans-serif; font-size: 18px; font-weight: 700; color: #FFFFFF; letter-spacing: 0.5px;'>STARS</span>
                            <span style='font-size: 12px; color: #F59E0B; margin-left: 8px; letter-spacing: 1px;'>SECURITY ALERT</span>
                        </div>
                        <div style='padding: 24px;'>
                            <p style='margin-top: 0;'>Dear {safeName},</p>
                            <p>We detected <strong>{attempts} consecutive failed sign-in attempts</strong> on your Speedex Task Allocation &amp; Review System (STARS) account. To protect it, sign-in has been <strong>temporarily locked for {minutesLabel}</strong>.</p>

                            <div style='background-color: #F8FAFC; border: 1px solid #EEF2F6; border-radius: 8px; padding: 12px 16px; margin: 20px 0; font-size: 14px;'>
                                <p style='margin: 0;'><strong>Time:</strong> {safeTime}</p>
                                <p style='margin: 4px 0 0;'><strong>Lockout level:</strong> Tier {tier} ({minutesLabel} cooldown)</p>
                                <p style='margin: 4px 0 0;'><strong>IP address:</strong> {safeIp}</p>
                                <p style='margin: 4px 0 0;'><strong>Device:</strong> {safeDevice}</p>
                            </div>

                            <p style='margin-bottom: 8px;'><strong>If this was you</strong>, wait for the cooldown to end and sign in again, or use <em>Forgot Password</em> on the sign-in page to reset your password and unlock your account right away.</p>

                            <div style='background-color: #FFF7ED; border-left: 4px solid #F59E0B; border-radius: 6px; padding: 12px 16px; font-size: 14px;'>
                                <strong>If this was not you</strong>, someone may be trying to guess your password. Reset your password with <em>Forgot Password</em> and let your Manager know.
                            </div>

                            <p style='margin-bottom: 0;'>Speedex will never ask you for your password by phone, chat or email.</p>
                        </div>
                    </div>
                    <p style='font-size: 12px; color: #64748B; text-align: center; margin-top: 16px;'>This is an automated message. Please do not reply to this email.</p>
                </div>
            </body>
            </html>
        ";
        return (LoginLockoutAlertEmailSubject, body);
    }

    public async Task SendLoginLockoutAlertEmailAsync(
        string toEmail,
        string toName,
        int failedAttempts,
        int lockoutTier,
        int lockoutDurationMinutes,
        string deviceName,
        string ipAddress,
        DateTime occurredAtUtc)
    {
        var (subject, body) = BuildLoginLockoutAlertEmail(toName, failedAttempts, lockoutTier, lockoutDurationMinutes, deviceName, ipAddress, occurredAtUtc);
        await SendEmailAsync(toEmail, subject, body);
    }

    public Task<bool> SendRawEmailAsync(string toEmail, string subject, string htmlBody) =>
        SendEmailAsync(toEmail, subject, htmlBody);

    private async Task<bool> SendEmailAsync(string toEmail, string subject, string htmlBody)
    {
        toEmail = EmailHelper.AutoCorrectEmail(toEmail);

        if (!IsConfigured)
        {
            _logger.LogWarning("SMTP credentials are not configured or are placeholder. Skipped sending email to {Email}.", toEmail);
            return false;
        }

        try
        {
            var message = new MimeMessage();
            message.From.Add(new MailboxAddress(_smtpSettings.FromName, _smtpSettings.FromEmail));
            message.To.Add(new MailboxAddress("", toEmail));
            message.Subject = subject;

            var bodyBuilder = new BodyBuilder
            {
                HtmlBody = htmlBody
            };
            message.Body = bodyBuilder.ToMessageBody();

            using var client = new SmtpClient
            {
                Timeout = 15000
            };
            if (_isDevelopment)
            {
                client.ServerCertificateValidationCallback = (s, c, h, e) => true;
            }

            var secureOptions = ResolveSecureSocketOptions(_smtpSettings.Port);
            await client.ConnectAsync(_smtpSettings.Host, _smtpSettings.Port, secureOptions);
            await client.AuthenticateAsync(_smtpSettings.Username, _smtpSettings.Password);
            await client.SendAsync(message);
            await client.DisconnectAsync(true);

            _logger.LogInformation("Email sent successfully to {Email}", toEmail);
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to send email to {Email}", toEmail);
            return false;
        }
    }
}
