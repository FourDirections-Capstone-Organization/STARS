using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.Email;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// In-memory email queue that keeps every enqueued item so tests can read the OTP
/// that would have been emailed.
/// </summary>
public sealed class CapturingEmailQueue : IEmailBackgroundQueue
{
    public List<EmailQueueItem> Items { get; } = new();

    public IEnumerable<EmailQueueItem> MfaItems => Items.Where(i => i.Kind == EmailJobKind.MfaOtpCode);

    public string LastOtp => MfaItems.Last().TokenOrPassword
        ?? throw new InvalidOperationException("No MFA code was queued.");

    public ValueTask EnqueueAsync(EmailQueueItem item, CancellationToken cancellationToken = default)
    {
        Items.Add(item);
        return ValueTask.CompletedTask;
    }

    public ValueTask<EmailQueueItem> DequeueAsync(CancellationToken cancellationToken) =>
        throw new NotSupportedException();

    public bool TryDequeue(out EmailQueueItem? item)
    {
        item = null;
        return false;
    }
}

public static class MfaTestHelper
{
    /// <summary>
    /// Runs the full sign-in: password step, then verification with the code captured from the queue.
    /// Returns the login result unchanged when the password step fails or no MFA is required.
    /// </summary>
    public static async Task<ApiResponseDTO<AuthResponseDTO>> LoginAndVerifyAsync(
        this IAuthService authService,
        CapturingEmailQueue queue,
        LoginDTO dto,
        string? ipAddress = null,
        string? userAgent = null)
    {
        var login = await authService.LoginAsync(dto, ipAddress, userAgent);
        if (!login.IsSuccess || login.Data is not { RequiresMfa: true })
            return login;

        return await authService.VerifyMfaOtpAsync(
            login.Data.MfaChallengeId!.Value,
            login.Data.MfaChallengeToken!,
            queue.LastOtp,
            ipAddress);
    }
}
