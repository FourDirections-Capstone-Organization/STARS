using Backend.Models;
using Backend.Models.DTOs;

namespace Backend.Modules.AuthenticationAndCredentials;

public interface IAuthService
{
    Task<ApiResponseDTO<AuthResponseDTO>> LoginAsync(LoginDTO dto, string? ipAddress = null, string? userAgent = null);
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
    Task<ApiResponseDTO<AuthResponseDTO>> VerifyMfaOtpAsync(Guid challengeId, string challengeToken, string otpCode, string? ipAddress = null, string method = MfaMethods.Email);
    Task<ApiResponseDTO<MfaResendResponseDTO>> SendMfaEmailOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null);
    Task<ApiResponseDTO<MfaResendResponseDTO>> ResendMfaOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null);
    Task<ApiResponseDTO<bool>> CancelMfaChallengeAsync(Guid challengeId, string challengeToken);

    // Multi-Session Management
    Task<ApiResponseDTO<SessionsListResponseDTO>> GetSessionsAsync(Guid userId, Guid? currentSessionId, long? sinceVersion = null);
    Task<ApiResponseDTO<SessionLogsResponseDTO>> GetSessionLogsAsync(Guid userId, int page = 1, int pageSize = 10, string? search = null, long? sinceVersion = null);
    Task<ApiResponseDTO<bool>> RevokeSessionAsync(Guid userId, Guid targetSessionId, Guid? actorSessionId);
    Task<ApiResponseDTO<int>> RevokeOtherSessionsAsync(Guid userId, Guid? currentSessionId);
}
