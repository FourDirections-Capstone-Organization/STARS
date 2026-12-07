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
    /// Runs the full email sign-in: password step, POST /mfa/send-email, then verification with the code
    /// captured from the queue. Returns the login result unchanged when the password step fails or no MFA
    /// is required.
    /// </summary>
    public static Task<ApiResponseDTO<AuthResponseDTO>> LoginAndVerifyAsync(
        this IAuthService authService,
        CapturingEmailQueue queue,
        LoginDTO dto,
        string? ipAddress = null,
        string? userAgent = null) =>
        authService.LoginSendEmailAndVerifyAsync(queue, dto, ipAddress, userAgent);

    /// <inheritdoc cref="LoginAndVerifyAsync"/>
    public static async Task<ApiResponseDTO<AuthResponseDTO>> LoginSendEmailAndVerifyAsync(
        this IAuthService authService,
        CapturingEmailQueue queue,
        LoginDTO dto,
        string? ipAddress = null,
        string? userAgent = null)
    {
        var login = await authService.LoginAsync(dto, ipAddress, userAgent);
        if (!login.IsSuccess || login.Data is not { RequiresMfa: true })
            return login;

        var id = login.Data.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        var send = await authService.SendMfaEmailOtpAsync(id, token, ipAddress);
        if (!send.IsSuccess)
            return ApiResponseDTO<AuthResponseDTO>.Failure(send.Message, send.Code);

        return await authService.VerifyMfaOtpAsync(id, token, queue.LastOtp, ipAddress, MfaMethods.Email);
    }

    /// <summary>
    /// Runs the full authenticator-app sign-in: password step, then verification with the current
    /// RFC 6238 code for <paramref name="secret"/>. No email is sent.
    /// </summary>
    public static async Task<ApiResponseDTO<AuthResponseDTO>> LoginAndVerifyTotpAsync(
        this IAuthService authService,
        byte[] secret,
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
            CurrentTotp(secret),
            ipAddress,
            MfaMethods.Totp);
    }

    /// <summary>The authenticator app's code for <paramref name="secret"/> at <paramref name="stepOffset"/> steps from now.</summary>
    public static string CurrentTotp(byte[] secret, int stepOffset = 0, DateTime? utcNow = null) =>
        TotpHelper.ComputeTotpCode(secret, TotpHelper.GetTimeStep(utcNow ?? DateTime.UtcNow) + stepOffset);

    /// <summary>Marks <paramref name="user"/> as enrolled with a fresh secret (encrypted as in production) and returns the plaintext secret.</summary>
    public static byte[] EnrollTotp(User user, ITotpSecretProtector protector)
    {
        var secret = TotpHelper.GenerateSecret();
        user.IsTotpEnabled = true;
        user.TotpSecretEncrypted = protector.Protect(user.Id, secret);
        user.TotpEnrolledAt = DateTime.UtcNow;
        user.TotpLastUsedTimeStep = null;
        return secret;
    }
}
