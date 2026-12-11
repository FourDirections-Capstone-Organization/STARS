using Backend.Models;
using Backend.Models.DTOs;

namespace Backend.Modules.AuthenticationAndCredentials;

public interface IAuthService
{
    /// <param name="trustedDeviceToken">Raw value of the trusted-device cookie, if the browser sent one.</param>
    /// <param name="secChUa">Sec-CH-UA request header (User-Agent Client Hints), preferred over the User-Agent browser.</param>
    /// <param name="secChUaPlatform">Sec-CH-UA-Platform request header, preferred over the User-Agent operating system.</param>
    Task<ApiResponseDTO<AuthResponseDTO>> LoginAsync(
        LoginDTO dto, string? ipAddress = null, string? userAgent = null, string? trustedDeviceToken = null,
        string? secChUa = null, string? secChUaPlatform = null);
    /// <summary>
    /// Identifier-first login (home realm discovery): which of STARS, DMS and FOMS hold an account for the identifier,
    /// and which system checks its password. Returns no PII. Cached briefly; a degraded result is not cached.
    /// </summary>
    Task<ApiResponseDTO<DiscoverSystemsResponseDTO>> DiscoverSystemsAsync(string identifier, CancellationToken cancellationToken = default);
    Task<ApiResponseDTO<bool>> ForgotPasswordAsync(ForgotPasswordDTO dto, string resetUrl);
    Task<ApiResponseDTO<bool>> ResetPasswordAsync(ResetPasswordDTO dto);
    Task<ApiResponseDTO<bool>> ChangePasswordAsync(Guid userId, ChangePasswordDTO dto);
    Task<ApiResponseDTO<bool>> LogoutAsync(Guid userId, Guid? sessionId = null, string? reason = null);
    Task<ApiResponseDTO<AuthResponseDTO>> RefreshTokenAsync(string refreshToken);
    Task<ApiResponseDTO<UserResponseDTO>> GetCurrentUserAsync(Guid userId);
    Task<ApiResponseDTO<bool>> VerifyPasswordAsync(VerifyPasswordDTO dto);
    Task<ApiResponseDTO<bool>> AcceptTermsAsync(Guid userId, string termsVersion);
    Task<ApiResponseDTO<OnboardingStatusDTO>> GetOnboardingStatusAsync(string employeeNumber);
    Task<ApiResponseDTO<AuthResponseDTO>> CompleteOnboardingAsync(CompleteOnboardingDTO dto, string? ipAddress = null, string? userAgent = null);

    // Multi-method MFA: authenticator app (RFC 6238 TOTP) or email OTP (NIST SP 800-63B-4 §3.1.3.2)
    /// <param name="existingTrustedDeviceToken">
    /// The trusted-device cookie the browser already holds. With <paramref name="rememberDevice"/>, a still-valid
    /// device of the same user is renewed in place instead of adding a duplicate row.
    /// </param>
    Task<ApiResponseDTO<AuthResponseDTO>> VerifyMfaOtpAsync(
        Guid challengeId, string challengeToken, string otpCode, string? ipAddress = null, string method = MfaMethods.Email,
        bool rememberDevice = false, string? existingTrustedDeviceToken = null);
    Task<ApiResponseDTO<MfaResendResponseDTO>> SendMfaEmailOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null);
    Task<ApiResponseDTO<MfaResendResponseDTO>> ResendMfaOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null);
    Task<ApiResponseDTO<bool>> CancelMfaChallengeAsync(Guid challengeId, string challengeToken);

    // Authenticator app enrollment (OWASP MFA Cheat Sheet: re-authenticate, then prove possession)
    Task<ApiResponseDTO<TotpStatusResponseDTO>> GetTotpStatusAsync(Guid userId);
    Task<ApiResponseDTO<TotpSetupResponseDTO>> BeginTotpSetupAsync(Guid userId, string currentPassword, string? ipAddress = null);
    Task<ApiResponseDTO<TotpStatusResponseDTO>> ConfirmTotpSetupAsync(Guid userId, string code, string? ipAddress = null);
    Task<ApiResponseDTO<TotpStatusResponseDTO>> DisableTotpAsync(Guid userId, string currentPassword, string? totpCode, string? ipAddress = null);
    Task<ApiResponseDTO<bool>> AdminResetUserTotpAsync(Guid targetUserId, Guid actorUserId, string? ipAddress = null);

    // Multi-Session Management
    Task<ApiResponseDTO<SessionsListResponseDTO>> GetSessionsAsync(Guid userId, Guid? currentSessionId, long? sinceVersion = null);
    Task<ApiResponseDTO<SessionLogsResponseDTO>> GetSessionLogsAsync(Guid userId, int page = 1, int pageSize = 10, string? search = null, long? sinceVersion = null);
    Task<ApiResponseDTO<bool>> RevokeSessionAsync(Guid userId, Guid targetSessionId, Guid? actorSessionId);
    Task<ApiResponseDTO<int>> RevokeOtherSessionsAsync(Guid userId, Guid? currentSessionId);

    // Trusted devices ("Remember this device"): self-service view and revocation
    Task<ApiResponseDTO<TrustedDevicesListResponseDTO>> GetTrustedDevicesAsync(Guid userId, string? currentDeviceToken = null, Guid? currentSessionId = null);

    /// <summary>
    /// Revokes one of the user's trusted devices. On success, Data is true when it was the device that made the request;
    /// <paramref name="cookieMutation"/> then receives the cookie without that token (other accounts' tokens stay).
    /// </summary>
    Task<ApiResponseDTO<bool>> RevokeTrustedDeviceAsync(
        Guid userId, Guid deviceId, string? ipAddress = null, string? currentDeviceToken = null,
        TrustedDeviceCookieMutation? cookieMutation = null);

    /// <summary>
    /// Revokes every trusted device of the user. On success, Data is the number revoked. <paramref name="cookieMutation"/>
    /// receives the cookie without this user's tokens; other accounts' tokens on the same browser stay.
    /// </summary>
    Task<ApiResponseDTO<int>> RevokeAllTrustedDevicesAsync(
        Guid userId, string? ipAddress = null, string? currentDeviceToken = null,
        TrustedDeviceCookieMutation? cookieMutation = null);
}

/// <summary>
/// How the controller must rewrite the multi-account trusted-device cookie after a revocation: write
/// <see cref="UpdatedCookieValue"/> when other accounts' tokens remain, delete the cookie when none do, or leave it
/// alone. Holds a raw cookie value, so it is never serialized into a response body (SEC-06) nor logged (SEC-18).
/// </summary>
public sealed class TrustedDeviceCookieMutation
{
    /// <summary>The remaining "{selector}.{validator}~..." jar to write back.</summary>
    public string? UpdatedCookieValue { get; set; }

    /// <summary>Expiry for <see cref="UpdatedCookieValue"/>.</summary>
    public DateTime? ExpiresAtUtc { get; set; }

    /// <summary>No token is left: delete the cookie.</summary>
    public bool ClearCookie { get; set; }

    public bool HasMutation => ClearCookie || !string.IsNullOrEmpty(UpdatedCookieValue);
}
