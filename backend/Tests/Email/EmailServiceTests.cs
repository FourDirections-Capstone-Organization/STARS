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
    public void BuildWelcomeEmail_UsesConfiguredFrontendUrl()
    {
        var service = CreateService(
            new SmtpSettings(),
            new Dictionary<string, string?>
            {
                ["AppSettings:FrontendUrl"] = "https://stars.example.com"
            });

        var (subject, body) = service.BuildWelcomeEmail("Alice", "EMP-001", "Temp123!");

        Assert.Contains("Welcome to STARS", subject);
        Assert.Contains("https://stars.example.com", body);
        Assert.Contains("EMP-001", body);
        Assert.Contains("Temp123!", body);
    }

    [Fact]
    public async Task SendRawEmailAsync_ReturnsFalse_WhenNotConfigured()
    {
        var service = CreateService(new SmtpSettings());
        var result = await service.SendRawEmailAsync("test@example.com", "Subj", "<p>Body</p>");
        Assert.False(result);
    }
}
