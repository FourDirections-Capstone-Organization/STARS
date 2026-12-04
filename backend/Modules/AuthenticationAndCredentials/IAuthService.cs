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

    // Multi-Session Management & Device Login Approval
    Task<ApiResponseDTO<SessionsListResponseDTO>> GetSessionsAsync(Guid userId, Guid? currentSessionId, long? sinceVersion = null);
    Task<ApiResponseDTO<SessionLogsResponseDTO>> GetSessionLogsAsync(Guid userId, int page = 1, int pageSize = 10, string? search = null, long? sinceVersion = null);
    Task<ApiResponseDTO<bool>> RevokeSessionAsync(Guid userId, Guid targetSessionId, Guid? actorSessionId);
    Task<ApiResponseDTO<int>> RevokeOtherSessionsAsync(Guid userId, Guid? currentSessionId);
    Task<ApiResponseDTO<List<PendingLoginApprovalDTO>>> GetPendingLoginApprovalsAsync(Guid userId, Guid? sessionId = null);
    Task<ApiResponseDTO<bool>> RespondToLoginApprovalAsync(Guid userId, Guid requestId, bool approve, Guid? responderSessionId);
    Task<ApiResponseDTO<LoginApprovalStatusResponseDTO>> CheckLoginApprovalStatusAsync(Guid requestId, string approvalToken);
    Task<ApiResponseDTO<bool>> CancelLoginApprovalAsync(Guid requestId, string approvalToken);
}
