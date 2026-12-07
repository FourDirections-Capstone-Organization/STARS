using System.Collections.Concurrent;
using Backend.Modules.Email;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;

namespace Backend.Tests.Email;

public class MfaOtpEmailTests
{
    private const string OtpCode = "482913";

    private static EmailService CreateService(ILogger<EmailService>? logger = null) =>
        new(
            Options.Create(new SmtpSettings()),
            logger ?? NullLogger<EmailService>.Instance,
            new ConfigurationBuilder().Build());

    [Fact]
    public void BuildMfaOtpEmail_ContainsCodeExpiryDeviceLocationAndWarning()
    {
        var (subject, html) = CreateService().BuildMfaOtpEmail(
            "Juan Dela Cruz", OtpCode, 5, "Chrome on Windows", "Makati, Metro Manila, Philippines");

        Assert.Equal(EmailService.MfaOtpEmailSubject, subject);
        Assert.Contains(OtpCode, html);
        Assert.Contains("letter-spacing: 10px", html);
        Assert.Contains("monospace", html);
        Assert.Contains("expires in 5 minutes", html);
        Assert.Contains("Chrome on Windows", html);
        Assert.Contains("Makati, Metro Manila, Philippines", html);
        Assert.Contains("Juan Dela Cruz", html);
        Assert.Contains("change your password immediately", html);
        Assert.Contains("#0B1437", html);
        Assert.Contains("#00776D", html);
    }

    [Fact]
    public void BuildMfaOtpEmail_UsesSingularMinute_AndDefaultsForMissingContext()
    {
        var (_, html) = CreateService().BuildMfaOtpEmail("", OtpCode, 1, "", "");

        Assert.Contains("expires in 1 minute</strong>", html);
        Assert.Contains("STARS User", html);
        Assert.Contains("Unknown Device", html);
        Assert.Contains("Approximate location unavailable", html);
    }

    [Fact]
    public void BuildMfaOtpEmail_HtmlEncodesUntrustedDeviceAndLocation()
    {
        var (_, html) = CreateService().BuildMfaOtpEmail(
            "<b>Eve</b>", OtpCode, 5, "<script>alert(1)</script>", "<img src=x onerror=alert(1)>");

        Assert.DoesNotContain("<script>", html);
        Assert.DoesNotContain("<img src=x", html);
        Assert.DoesNotContain("<b>Eve</b>", html);
        Assert.Contains("&lt;script&gt;", html);
    }

    [Fact]
    public async Task SendMfaOtpEmailAsync_WhenSmtpUnconfigured_SkipsWithoutLoggingCode()
    {
        var logger = new CapturingLogger<EmailService>();
        var service = CreateService(logger);

        await service.SendMfaOtpEmailAsync("user@example.com", "User", OtpCode, 5, "Chrome on Windows", "Local Network");

        Assert.NotEmpty(logger.Messages);
        Assert.All(logger.Messages, m => Assert.DoesNotContain(OtpCode, m));
    }

    [Fact]
    public void CreateMfaOtp_BuildsQueueItemWithContext()
    {
        var item = EmailQueueItem.CreateMfaOtp("user@example.com", "User", OtpCode, 5, "Safari on iPhone", "Manila, PH");

        Assert.Equal(EmailJobKind.MfaOtpCode, item.Kind);
        Assert.Equal(4, (int)item.Kind);
        Assert.Equal("user@example.com", item.ToEmail);
        Assert.Equal("User", item.ToName);
        Assert.Equal(EmailService.MfaOtpEmailSubject, item.Title);
        Assert.Equal(OtpCode, item.TokenOrPassword);
        Assert.Equal(5, item.ExpiresInMinutes);
        Assert.Equal("Safari on iPhone", item.DeviceName);
        Assert.Equal("Manila, PH", item.Location);
    }

    [Fact]
    public void EmailQueueItem_ToString_NeverPrintsOtpOrTemporaryPassword()
    {
        var otpItem = EmailQueueItem.CreateMfaOtp("user@example.com", "User", OtpCode, 5, "Device", "Location");
        var welcomeItem = EmailQueueItem.CreateWelcome("new@example.com", "New", "EMP-1", "Temp-Pass-123");

        Assert.DoesNotContain(OtpCode, otpItem.ToString());
        Assert.Contains("MfaOtpCode", otpItem.ToString());
        Assert.DoesNotContain("Temp-Pass-123", welcomeItem.ToString());
    }

    [Fact]
    public async Task Worker_DispatchesMfaOtpJob_RetriesTransientFailure_AndNeverLogsCode()
    {
        var queue = new EmailBackgroundQueue(capacity: 10);
        var emailServiceMock = new Mock<IEmailService>();
        var delivered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var attempts = 0;

        emailServiceMock
            .Setup(s => s.SendMfaOtpEmailAsync("user@example.com", "User", OtpCode, 5, "Chrome on Windows", "Local Network"))
            .Returns(() =>
            {
                if (Interlocked.Increment(ref attempts) == 1)
                {
                    throw new InvalidOperationException("Simulated transient SMTP failure");
                }

                delivered.TrySetResult(true);
                return Task.CompletedTask;
            });

        var services = new ServiceCollection();
        services.AddScoped(_ => emailServiceMock.Object);
        using var provider = services.BuildServiceProvider();

        var logger = new CapturingLogger<EmailBackgroundWorker>();
        var worker = new EmailBackgroundWorker(queue, provider.GetRequiredService<IServiceScopeFactory>(), logger);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await worker.StartAsync(cts.Token);

        await queue.EnqueueAsync(
            EmailQueueItem.CreateMfaOtp("user@example.com", "User", OtpCode, 5, "Chrome on Windows", "Local Network"),
            cts.Token);

        var completed = await Task.WhenAny(delivered.Task, Task.Delay(7000, cts.Token));
        Assert.Same(delivered.Task, completed);

        await worker.StopAsync(CancellationToken.None);

        Assert.Equal(2, attempts);
        Assert.Contains(logger.Messages, m => m.Contains("MfaOtpCode"));
        Assert.All(logger.Messages, m => Assert.DoesNotContain(OtpCode, m));
    }

    private sealed class CapturingLogger<T> : ILogger<T>
    {
        private readonly ConcurrentQueue<string> _messages = new();

        public IReadOnlyCollection<string> Messages => _messages.ToArray();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            _messages.Enqueue(formatter(state, exception) + (exception != null ? " | " + exception.Message : string.Empty));
        }
    }
}
