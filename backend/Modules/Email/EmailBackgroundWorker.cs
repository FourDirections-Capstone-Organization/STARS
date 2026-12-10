using Backend.Modules.Utilities;
using MailKit.Net.Smtp;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using MimeKit;

namespace Backend.Modules.Email;

public sealed class EmailBackgroundWorker : BackgroundService
{
    private const int MaxBatchSize = 10;
    private static readonly TimeSpan[] RetryDelays = [TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(3)];

    private readonly IEmailBackgroundQueue _queue;
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<EmailBackgroundWorker> _logger;

    public EmailBackgroundWorker(
        IEmailBackgroundQueue queue,
        IServiceScopeFactory scopeFactory,
        ILogger<EmailBackgroundWorker> logger)
    {
        _queue = queue;
        _scopeFactory = scopeFactory;
        _logger = logger;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogInformation("EmailBackgroundWorker started.");

        while (!stoppingToken.IsCancellationRequested)
        {
            EmailQueueItem firstItem;
            try
            {
                firstItem = await _queue.DequeueAsync(stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }

            var batch = new List<EmailQueueItem>(MaxBatchSize) { firstItem };
            while (batch.Count < MaxBatchSize && _queue.TryDequeue(out var nextItem) && nextItem != null)
            {
                batch.Add(nextItem);
            }

            try
            {
                await ProcessBatchAsync(batch, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Unexpected error processing email batch of {Count} items", batch.Count);
            }
        }

        _logger.LogInformation("EmailBackgroundWorker stopped.");
    }

    private async Task ProcessBatchAsync(List<EmailQueueItem> batch, CancellationToken stoppingToken)
    {
        using var scope = _scopeFactory.CreateScope();
        var emailService = scope.ServiceProvider.GetRequiredService<IEmailService>();

        if (emailService is EmailService concreteEmailService && concreteEmailService.IsConfigured)
        {
            var smtpOptions = scope.ServiceProvider.GetService<IOptions<SmtpSettings>>()?.Value ?? new SmtpSettings();
            var config = scope.ServiceProvider.GetService<IConfiguration>();
            var env = scope.ServiceProvider.GetService<IHostEnvironment>();
            if (config != null)
            {
                var settings = EmailService.ResolveEffectiveSettings(smtpOptions, config);
                await SendBatchWithPooledSmtpAsync(batch, concreteEmailService, settings, env?.IsDevelopment() ?? false, stoppingToken);
                return;
            }
        }

        // Fallback for mocked IEmailService in unit tests or unconfigured SMTP
        foreach (var item in batch)
        {
            if (stoppingToken.IsCancellationRequested) break;
            await DispatchWithRetryAsync(item, emailService, stoppingToken);
        }
    }

    private async Task SendBatchWithPooledSmtpAsync(
        List<EmailQueueItem> batch,
        EmailService emailService,
        SmtpSettings settings,
        bool isDevelopment,
        CancellationToken stoppingToken)
    {
        using var client = new SmtpClient { Timeout = 15000 };
        if (isDevelopment)
        {
            client.ServerCertificateValidationCallback = (s, c, h, e) => true;
        }

        try
        {
            var secureOptions = EmailService.ResolveSecureSocketOptions(settings.Port);
            await client.ConnectAsync(settings.Host, settings.Port, secureOptions, stoppingToken);
            await client.AuthenticateAsync(settings.Username, settings.Password, stoppingToken);

            foreach (var item in batch)
            {
                if (stoppingToken.IsCancellationRequested) break;
                try
                {
                    var (subject, htmlBody) = BuildContent(item, emailService);
                    var message = new MimeMessage();
                    message.From.Add(new MailboxAddress(settings.FromName, settings.FromEmail));
                    message.To.Add(new MailboxAddress("", EmailHelper.AutoCorrectEmail(item.ToEmail)));
                    message.Subject = subject;
                    message.Body = new BodyBuilder { HtmlBody = htmlBody }.ToMessageBody();

                    await client.SendAsync(message, stoppingToken);
                    _logger.LogInformation("Pooled SMTP email ({Kind}) sent to {Email}", item.Kind, item.ToEmail);
                }
                catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
                {
                    break;
                }
                catch (Exception ex)
                {
                    _logger.LogError(ex, "Failed pooled SMTP email ({Kind}) to {Email}; retrying individually", item.Kind, item.ToEmail);
                    await DispatchWithRetryAsync(item, emailService, stoppingToken);
                }
            }

            if (client.IsConnected)
            {
                await client.DisconnectAsync(true, stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // Shutting down
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Pooled SMTP connection failed; falling back to individual retries for {Count} items", batch.Count);
            foreach (var item in batch)
            {
                if (stoppingToken.IsCancellationRequested) break;
                await DispatchWithRetryAsync(item, emailService, stoppingToken);
            }
        }
    }

    private static (string Subject, string HtmlBody) BuildContent(EmailQueueItem item, EmailService emailService) =>
        item.Kind switch
        {
            EmailJobKind.EmailVerification => emailService.BuildEmailVerificationEmail(
                item.ToName,
                item.TokenOrPassword ?? string.Empty,
                item.UrlOrEmployeeNumber ?? string.Empty),
            EmailJobKind.EmailChangeVerification => emailService.BuildEmailChangeVerificationEmail(
                item.ToName,
                item.TokenOrPassword ?? string.Empty,
                item.UrlOrEmployeeNumber ?? string.Empty),
            EmailJobKind.EmailChangeSecurityAlert => emailService.BuildEmailChangeSecurityAlertEmail(
                item.ToName,
                item.PendingNewEmail ?? string.Empty,
                item.InitiatedBy ?? string.Empty,
                item.Completed,
                item.OccurredAtUtc),
            EmailJobKind.WelcomeCredentials => emailService.BuildWelcomeEmail(
                item.ToName,
                item.UrlOrEmployeeNumber ?? string.Empty,
                item.TokenOrPassword ?? string.Empty),
            EmailJobKind.MfaOtpCode => emailService.BuildMfaOtpEmail(
                item.ToName,
                item.TokenOrPassword ?? string.Empty,
                item.ExpiresInMinutes,
                item.DeviceName ?? string.Empty,
                item.Location ?? string.Empty),
            EmailJobKind.LoginLockoutSecurityAlert => emailService.BuildLoginLockoutAlertEmail(
                item.ToName,
                item.FailedAttempts,
                item.LockoutTier,
                item.LockoutDurationMinutes,
                item.DeviceName ?? string.Empty,
                item.IpAddress ?? string.Empty,
                item.OccurredAtUtc),
            EmailJobKind.NewSignInSecurityAlert => emailService.BuildNewSignInAlertEmail(
                item.ToName,
                item.DeviceName ?? string.Empty,
                item.Browser ?? string.Empty,
                item.OperatingSystem ?? string.Empty,
                item.Location ?? string.Empty,
                item.IpAddress ?? string.Empty,
                item.SignInMethod ?? string.Empty,
                item.OccurredAtUtc),
            EmailJobKind.TaskNotification => emailService.BuildTaskNotificationEmail(
                item.ToName,
                item.Title,
                item.Message),
            _ => (item.Title, item.Message)
        };

    private async Task DispatchWithRetryAsync(EmailQueueItem item, IEmailService emailService, CancellationToken stoppingToken)
    {
        for (int attempt = 0; attempt <= RetryDelays.Length; attempt++)
        {
            try
            {
                switch (item.Kind)
                {
                    case EmailJobKind.EmailVerification:
                        await emailService.SendEmailVerificationAsync(
                            item.ToEmail,
                            item.ToName,
                            item.TokenOrPassword ?? string.Empty,
                            item.UrlOrEmployeeNumber ?? string.Empty);
                        break;
                    case EmailJobKind.EmailChangeVerification:
                        await emailService.SendEmailChangeVerificationAsync(
                            item.ToEmail,
                            item.ToName,
                            item.TokenOrPassword ?? string.Empty,
                            item.UrlOrEmployeeNumber ?? string.Empty);
                        break;
                    case EmailJobKind.EmailChangeSecurityAlert:
                        await emailService.SendEmailChangeSecurityAlertAsync(
                            item.ToEmail,
                            item.ToName,
                            item.PendingNewEmail ?? string.Empty,
                            item.InitiatedBy ?? string.Empty,
                            item.Completed,
                            item.OccurredAtUtc);
                        break;
                    case EmailJobKind.WelcomeCredentials:
                        await emailService.SendWelcomeEmailAsync(
                            item.ToEmail,
                            item.ToName,
                            item.UrlOrEmployeeNumber ?? string.Empty,
                            item.TokenOrPassword ?? string.Empty);
                        break;
                    case EmailJobKind.MfaOtpCode:
                        await emailService.SendMfaOtpEmailAsync(
                            item.ToEmail,
                            item.ToName,
                            item.TokenOrPassword ?? string.Empty,
                            item.ExpiresInMinutes,
                            item.DeviceName ?? string.Empty,
                            item.Location ?? string.Empty);
                        break;
                    case EmailJobKind.LoginLockoutSecurityAlert:
                        await emailService.SendLoginLockoutAlertEmailAsync(
                            item.ToEmail,
                            item.ToName,
                            item.FailedAttempts,
                            item.LockoutTier,
                            item.LockoutDurationMinutes,
                            item.DeviceName ?? string.Empty,
                            item.IpAddress ?? string.Empty,
                            item.OccurredAtUtc);
                        break;
                    case EmailJobKind.NewSignInSecurityAlert:
                        await emailService.SendNewSignInAlertEmailAsync(
                            item.ToEmail,
                            item.ToName,
                            item.DeviceName ?? string.Empty,
                            item.Browser ?? string.Empty,
                            item.OperatingSystem ?? string.Empty,
                            item.Location ?? string.Empty,
                            item.IpAddress ?? string.Empty,
                            item.SignInMethod ?? string.Empty,
                            item.OccurredAtUtc);
                        break;
                    case EmailJobKind.RawHtml:
                        await emailService.SendRawEmailAsync(item.ToEmail, item.Title, item.Message);
                        break;
                    default:
                        await emailService.SendTaskNotificationEmailAsync(
                            item.ToEmail,
                            item.ToName,
                            item.Title,
                            item.Message);
                        break;
                }
                return;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                if (attempt < RetryDelays.Length)
                {
                    _logger.LogWarning(ex, "Email ({Kind}) to {Email} failed on attempt {Attempt}; retrying in {Delay}s",
                        item.Kind, item.ToEmail, attempt + 1, RetryDelays[attempt].TotalSeconds);
                    await Task.Delay(RetryDelays[attempt], stoppingToken);
                }
                else
                {
                    _logger.LogError(ex, "Failed to send queued email ({Kind}) to {Email} after {Attempts} attempts",
                        item.Kind, item.ToEmail, RetryDelays.Length + 1);
                }
            }
        }
    }
}
