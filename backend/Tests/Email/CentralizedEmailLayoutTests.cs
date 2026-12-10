using System.Reflection;
using Backend.Modules.Email;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;

namespace Backend.Tests.Email;

/// <summary>
/// The shared STARS email layout (the Verify Email design) used by the verification, email change,
/// new sign-in alert, task notification and overdue escalation emails, on both the single-send and the
/// pooled-SMTP batch paths (EC-9 of docs/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_PLAN.md).
/// </summary>
public class CentralizedEmailLayoutTests
{
    private const string Frontend = "https://stars.example.com";
    private const string Script = "<script>alert(1)</script>";

    private static EmailService CreateService() => new(
        Options.Create(new SmtpSettings()),
        NullLogger<EmailService>.Instance,
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = Frontend })
            .Build());

    private static readonly MethodInfo BuildContentMethod =
        typeof(EmailBackgroundWorker).GetMethod("BuildContent", BindingFlags.NonPublic | BindingFlags.Static)!;

    /// <summary>The batch SMTP path's renderer (private static in the worker).</summary>
    private static (string Subject, string HtmlBody) BatchContent(EmailQueueItem item) =>
        ((string, string))BuildContentMethod.Invoke(null, new object[] { item, CreateService() })!;

    /// <summary>The look every centralized email shares.</summary>
    private static void AssertSharedLayout(string html, string heading, string headingColor = "#1B254B", string ctaColor = "#00A99D")
    {
        Assert.Contains("max-width: 600px", html);
        Assert.Contains("font-family: Arial, sans-serif", html);
        Assert.Contains("color: #333", html);
        Assert.Contains($"<h2 style='color: {headingColor};'>{heading}</h2>", html);
        Assert.Contains("<p>Dear ", html);
        Assert.Contains($"background-color: {ctaColor}; color: white; padding: 12px 30px", html);
        Assert.Contains("<p>Best regards,<br/>", html);
        Assert.Contains("border-top: 1px solid #eee", html);
        Assert.Contains("font-size: 12px; color: #999;", html);
    }

    private static void AssertNoRawScript(string html)
    {
        Assert.DoesNotContain("<script>", html);
        Assert.Contains("&lt;script&gt;", html);
    }

    // ── Reference layout stays the Verify Email design ───────────────────────

    [Fact]
    public void VerifyEmail_KeepsTheReferenceDesign()
    {
        var (_, html) = CreateService().BuildEmailVerificationEmail("Ana", "tok", "https://stars.example.com/verify-email");

        AssertSharedLayout(html, "Verify Your Email Address");
        Assert.Contains("href='https://stars.example.com/verify-email?token=tok'", html);
        Assert.Contains("Or copy and paste this link into your browser:", html);
        Assert.Contains("This link will expire in 24 hours.", html);
        Assert.Contains("STARS System Administrator", html);
        Assert.Contains("This is an automated message. Please do not reply to this email.", html);
    }

    [Fact]
    public void EmailChangeVerification_UsesTheSharedLayout()
    {
        var (subject, html) = CreateService().BuildEmailChangeVerificationEmail("Ana", "tok", "https://stars.example.com/verify-email");

        Assert.Equal(EmailService.EmailChangeVerificationSubject, subject);
        AssertSharedLayout(html, "Confirm Your New Email Address");
        Assert.Contains("Verify Email Change", html);
        Assert.Contains("token=tok", html);
    }

    // ── New sign-in alert ────────────────────────────────────────────────────

    private static (string Subject, string Html) SignInAlert(string name = "Ana", string device = "Windows PC",
        string browser = "Chrome 120", string os = "Windows 10", string location = "Manila, PH",
        string ip = "203.0.113.5", string method = "A password") =>
        CreateService().BuildNewSignInAlertEmail(name, device, browser, os, location, ip, method,
            new DateTime(2026, 12, 10, 8, 30, 0, DateTimeKind.Utc));

    [Fact]
    public void NewSignInAlert_UsesTheSharedLayoutAndListsTheSignInContext()
    {
        var (subject, html) = SignInAlert();

        Assert.Equal(EmailService.NewSignInAlertEmailSubject, subject);
        Assert.Equal("STARS Security Alert: New Sign-In to Your Account", subject);
        AssertSharedLayout(html, "New Sign-In to Your Account");
        Assert.Contains("Dear Ana,", html);
        Assert.Contains("Windows PC", html);
        Assert.Contains("Chrome 120 on Windows 10", html);
        Assert.Contains("Manila, PH", html);
        Assert.Contains("203.0.113.5", html);
        Assert.Contains("December 10, 2026 at 08:30 UTC", html);
        Assert.Contains("A password", html);
        Assert.Contains("Review Active Sessions", html);
        Assert.Contains($"href='{Frontend}'", html);
        Assert.Contains("Did not sign in?", html);
        Assert.Contains("border-left: 4px solid #00A99D", html);
    }

    [Fact]
    public void NewSignInAlert_HtmlEncodesEveryDynamicValue()
    {
        var (_, html) = SignInAlert(Script, Script, Script, Script, Script, Script, Script);

        AssertNoRawScript(html);
        Assert.DoesNotContain("<img", html);
    }

    [Fact]
    public void NewSignInAlert_FallsBackWhenContextIsMissing_AndCarriesNoSecrets()
    {
        var (_, html) = SignInAlert("", "", "", "", "", "", "");

        Assert.Contains("Dear STARS User,", html);
        Assert.Contains("Unknown device", html);
        Assert.Contains("Unknown browser on Unknown OS", html);
        Assert.Contains("Approximate location unavailable", html);
        Assert.DoesNotContain("token=", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("password:", html, StringComparison.OrdinalIgnoreCase);
    }

    // ── Task notification ────────────────────────────────────────────────────

    [Fact]
    public void TaskNotification_UsesTheSharedLayoutWithAViewInStarsButton()
    {
        var (subject, html) = CreateService().BuildTaskNotificationEmail("Ana", "Task assigned", "You have a new task.\nDue tomorrow.");

        Assert.Equal("STARS Notification: Task assigned", subject);
        AssertSharedLayout(html, "Task assigned");
        Assert.Contains("You have a new task.<br/>Due tomorrow.", html);
        Assert.Contains("View in STARS", html);
        Assert.Contains($"href='{Frontend}'", html);
        Assert.Contains("STARS System", html);
    }

    [Fact]
    public void TaskNotification_HtmlEncodesNameTitleAndMessage()
    {
        var (_, html) = CreateService().BuildTaskNotificationEmail(Script, Script, Script);

        AssertNoRawScript(html);
    }

    [Fact]
    public void TaskNotification_WithABlankTitle_StillHasAHeading()
    {
        var (_, html) = CreateService().BuildTaskNotificationEmail("Ana", "", "Body");

        AssertSharedLayout(html, "STARS Notification");
    }

    // ── Overdue escalation ───────────────────────────────────────────────────

    [Fact]
    public void OverdueEscalation_UsesTheSharedLayoutWithTheUrgentAccent()
    {
        var deadline = new DateTime(2026, 12, 9, 15, 0, 0);
        var (subject, html) = CreateService().BuildOverdueEscalationEmail("Ana", "Deliver parcels", deadline);

        Assert.Equal("STARS ALERT: Task Overdue - Deliver parcels", subject);
        AssertSharedLayout(html, "Task Overdue Alert", headingColor: "#e74c3c", ctaColor: "#e74c3c");
        Assert.Contains("Deliver parcels", html);
        Assert.Contains("Dec 09, 2026 3:00 PM", html);
        Assert.Contains("border-left: 4px solid #e74c3c", html);
        Assert.Contains("View Task", html);
        Assert.Contains("This is an automated escalation alert.", html);
    }

    [Fact]
    public void OverdueEscalation_HtmlEncodesNameAndTaskTitle()
    {
        var (_, html) = CreateService().BuildOverdueEscalationEmail(Script, Script, DateTime.UtcNow);

        AssertNoRawScript(html);
    }

    // ── Batch SMTP path (EmailBackgroundWorker.BuildContent) ─────────────────

    [Fact]
    public void Batch_TaskNotification_RendersTheCentralizedHtmlNotRawText()
    {
        var item = new EmailQueueItem("ana@example.com", "Ana", "Task assigned", $"Check {Script}");

        var (subject, html) = BatchContent(item);

        Assert.Equal("STARS Notification: Task assigned", subject);
        AssertSharedLayout(html, "Task assigned");
        AssertNoRawScript(html);
        Assert.NotEqual(item.Message, html);
    }

    [Fact]
    public void Batch_NewSignInAlert_RendersTheCentralizedHtml()
    {
        var item = EmailQueueItem.CreateNewSignInAlert(
            "ana@example.com", "Ana", "Windows PC", "Chrome 120", "Windows 10", "Manila, PH", "203.0.113.5", "A password",
            new DateTime(2026, 12, 10, 8, 30, 0, DateTimeKind.Utc));

        var (subject, html) = BatchContent(item);

        Assert.Equal(EmailService.NewSignInAlertEmailSubject, subject);
        AssertSharedLayout(html, "New Sign-In to Your Account");
        Assert.Contains("Chrome 120 on Windows 10", html);
        Assert.Contains("203.0.113.5", html);
        // Identical to what the single-send path renders
        Assert.Equal(SignInAlert().Html, html);
    }

    [Fact]
    public void Batch_NewSignInAlert_HtmlEncodesQueuedValues()
    {
        var item = EmailQueueItem.CreateNewSignInAlert(
            "ana@example.com", Script, Script, Script, Script, Script, Script, Script, DateTime.UtcNow);

        var (_, html) = BatchContent(item);

        AssertNoRawScript(html);
    }

    [Fact]
    public void Batch_VerificationEmail_MatchesTheSingleSendRendering()
    {
        var item = EmailQueueItem.CreateVerification("ana@example.com", "Ana", "tok", "https://stars.example.com/verify-email");

        var (_, batch) = BatchContent(item);
        var (_, single) = CreateService().BuildEmailVerificationEmail("Ana", "tok", "https://stars.example.com/verify-email");

        Assert.Equal(single, batch);
    }

    // ── Queue item ───────────────────────────────────────────────────────────

    [Fact]
    public void NewSignInQueueItem_CarriesContext_AndToStringPrintsNone()
    {
        var at = new DateTime(2026, 12, 10, 8, 30, 0, DateTimeKind.Utc);
        var item = EmailQueueItem.CreateNewSignInAlert(
            "ana@example.com", "Ana", "Windows PC", "Chrome 120", "Windows 10", "Manila, PH", "203.0.113.5", "A password", at);

        Assert.Equal(EmailJobKind.NewSignInSecurityAlert, item.Kind);
        Assert.Equal(8, (int)EmailJobKind.NewSignInSecurityAlert);
        Assert.Equal("Chrome 120", item.Browser);
        Assert.Equal("Windows 10", item.OperatingSystem);
        Assert.Equal("A password", item.SignInMethod);
        Assert.Equal(at, item.OccurredAtUtc);

        var text = item.ToString();
        Assert.DoesNotContain("203.0.113.5", text);
        Assert.DoesNotContain("Windows PC", text);
        Assert.DoesNotContain("A password", text);
    }
}
