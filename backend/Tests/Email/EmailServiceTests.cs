using Backend.Modules.Email;
using MailKit.Security;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Xunit;

namespace Backend.Tests.Email;

public class EmailServiceTests
{
    private static EmailService CreateService(SmtpSettings settings, Dictionary<string, string?>? configValues = null)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(configValues ?? new Dictionary<string, string?>())
            .Build();

        return new EmailService(
            Options.Create(settings),
            NullLogger<EmailService>.Instance,
            config);
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("", true)]
    [InlineData("   ", true)]
    [InlineData("YOUR_SMTP_APP_PASSWORD", true)]
    [InlineData("YOUR_SMTP_EMAIL_ADDRESS", true)]
    [InlineData("real-value@gmail.com", false)]
    public void IsPlaceholderOrEmpty_DetectsPlaceholdersAndEmpty(string? value, bool expected)
    {
        Assert.Equal(expected, EmailService.IsPlaceholderOrEmpty(value));
    }

    [Theory]
    [InlineData(465, SecureSocketOptions.SslOnConnect)]
    [InlineData(587, SecureSocketOptions.StartTls)]
    [InlineData(2525, SecureSocketOptions.Auto)]
    [InlineData(25, SecureSocketOptions.Auto)]
    public void ResolveSecureSocketOptions_MapsPortCorrectly(int port, SecureSocketOptions expected)
    {
        Assert.Equal(expected, EmailService.ResolveSecureSocketOptions(port));
    }

    [Fact]
    public void IsConfigured_ReturnsFalse_WhenPasswordOrUsernameIsPlaceholder()
    {
        var service = CreateService(new SmtpSettings
        {
            Host = "smtp.gmail.com",
            Port = 587,
            Username = "YOUR_SMTP_EMAIL_ADDRESS",
            Password = "YOUR_SMTP_APP_PASSWORD"
        });

        Assert.False(service.IsConfigured);
    }

    [Fact]
    public void IsConfigured_ReturnsTrue_WhenEnvFallbacksProvideValidValues()
    {
        var service = CreateService(
            new SmtpSettings
            {
                Host = "",
                Port = 0,
                Username = "YOUR_SMTP_EMAIL_ADDRESS",
                Password = "YOUR_SMTP_APP_PASSWORD"
            },
            new Dictionary<string, string?>
            {
                ["SMTP_HOST"] = "smtp.gmail.com",
                ["SMTP_PORT"] = "587",
                ["SMTP_USERNAME"] = "bot@gmail.com",
                ["SMTP_PASSWORD"] = "app-secret"
            });

        Assert.True(service.IsConfigured);
    }

    [Fact]
    public void ResolveEffectiveSettings_FallsBackFromEmailToUsername_ForGmailWhenDefault()
    {
        var config = new ConfigurationBuilder().Build();
        var effective = EmailService.ResolveEffectiveSettings(new SmtpSettings
        {
            Host = "smtp.gmail.com",
            Port = 587,
            Username = "sender@gmail.com",
            Password = "secret",
            FromEmail = "noreply@stars.com"
        }, config);

        Assert.Equal("sender@gmail.com", effective.FromEmail);
    }

    [Fact]
    public void BuildWelcomeEmail_UsesConfiguredCentralLoginUrl()
    {
        var service = CreateService(
            new SmtpSettings(),
            new Dictionary<string, string?>
            {
                ["AppSettings:FrontendUrl"] = "https://stars.example.com",
                ["AppSettings:CentralLoginUrl"] = "https://portal.example.com/login"
            });

        var (subject, body) = service.BuildWelcomeEmail("Alice", "EMP-001", "Temp123!");

        Assert.Contains("Welcome to STARS", subject);
        Assert.Contains("href='https://portal.example.com/login'", body);
        Assert.DoesNotContain("https://stars.example.com", body);
        Assert.Contains("EMP-001", body);
        Assert.Contains("Temp123!", body);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("   ")]
    public void BuildWelcomeEmail_DefaultsToUnifiedLoginPortal_WhenCentralLoginUrlMissing(string? configured)
    {
        var service = CreateService(
            new SmtpSettings(),
            new Dictionary<string, string?>
            {
                ["AppSettings:FrontendUrl"] = "https://stars.example.com",
                ["AppSettings:CentralLoginUrl"] = configured
            });

        var (_, body) = service.BuildWelcomeEmail("Alice", "EMP-001", "Temp123!");

        Assert.Contains("href='https://speedex-system.vercel.app/login'", body);
        Assert.DoesNotContain("https://stars.example.com", body);
    }

    [Fact]
    public void BuildWelcomeEmail_HtmlEncodesCentralLoginUrl()
    {
        var service = CreateService(
            new SmtpSettings(),
            new Dictionary<string, string?>
            {
                ["AppSettings:CentralLoginUrl"] = "https://portal.example.com/login?a=1&b='x'"
            });

        var (_, body) = service.BuildWelcomeEmail("Alice", "EMP-001", "Temp123!");

        Assert.Contains("https://portal.example.com/login?a=1&amp;b=&#39;x&#39;", body);
        Assert.DoesNotContain("b='x'", body);
    }

    [Fact]
    public void BuildWelcomeEmail_HtmlEncodesPasswordAndName_AndStates24HourExpiry()
    {
        var service = CreateService(new SmtpSettings());

        var (_, body) = service.BuildWelcomeEmail("<b>O'Neil & Co</b>", "EMP-<1>", "Ab3&Cd<e>f!gHjk9");

        // EC-06: '&' from the temporary password alphabet and markup in names cannot corrupt the HTML
        Assert.Contains("Ab3&amp;Cd&lt;e&gt;f!gHjk9", body);
        Assert.DoesNotContain("Ab3&Cd<e>", body);
        Assert.Contains("&lt;b&gt;O&#39;Neil &amp; Co&lt;/b&gt;", body);
        Assert.DoesNotContain("<b>O'Neil", body);
        Assert.Contains("EMP-&lt;1&gt;", body);
        Assert.Contains("expires in 24 hours", body);
        Assert.Contains("set a permanent password on your first login", body);
    }

    [Fact]
    public void BuildEmailVerificationEmail_HtmlEncodesName_ContainsNoCredentials_AndExplainsStagedDelivery()
    {
        var service = CreateService(new SmtpSettings());

        var (subject, body) = service.BuildEmailVerificationEmail(
            "Ana <script>alert(1)</script> & Co", "abc123def", "https://stars.example.com/verify-email");

        Assert.Contains("Verify Your Email", subject);
        Assert.Contains("https://stars.example.com/verify-email?token=abc123def", body);
        Assert.Contains("Ana &lt;script&gt;alert(1)&lt;/script&gt; &amp; Co", body);
        Assert.DoesNotContain("<script>", body);
        Assert.Contains("your login credentials will be sent to this address automatically", body);
        Assert.DoesNotContain("Temporary Password", body);
    }

    [Fact]
    public async Task SendRawEmailAsync_ReturnsFalse_WhenNotConfigured()
    {
        var service = CreateService(new SmtpSettings());
        var result = await service.SendRawEmailAsync("test@example.com", "Subj", "<p>Body</p>");
        Assert.False(result);
    }
}
