using System.IdentityModel.Tokens.Jwt;
using Microsoft.AspNetCore.RateLimiting;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Models;

namespace Backend.Controllers;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly IAuthService _authService;
    private readonly string _frontendUrl;

    public AuthController(IAuthService authService, IConfiguration configuration)
    {
        _authService = authService;
        _frontendUrl = configuration["AppSettings:FrontendUrl"]
            ?? throw new InvalidOperationException("FrontendUrl not configured");
    }

    [HttpPost("login")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> Login(LoginDTO dto)
    {
        var ipAddress = GetIpAddress();
        var userAgent = Request.Headers.UserAgent.ToString();
        var result = await _authService.LoginAsync(dto, ipAddress, userAgent);
        return Ok(result);
    }

    [HttpPost("forgot-password")]
    [AllowAnonymous]
    public async Task<IActionResult> ForgotPassword(ForgotPasswordDTO dto)
    {
        var baseUrl = GetClientBaseUrl();
        var resetUrl = $"{baseUrl}/reset-password";
        var result = await _authService.ForgotPasswordAsync(dto, resetUrl);
        
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpPost("reset-password")]
    public async Task<IActionResult> ResetPassword(ResetPasswordDTO dto)
    {
        var result = await _authService.ResetPasswordAsync(dto);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [Authorize]
    [HttpPost("logout")]
    public async Task<IActionResult> Logout([FromQuery] string? reason = null)
    {
        var userId = GetUserIdFromClaims();
        if (userId.HasValue)
        {
            var sessionId = GetSessionIdFromClaims();
            await _authService.LogoutAsync(userId.Value, sessionId, reason);
        }
        return Ok(new { message = "Logged out successfully" });
    }

    [Authorize]
    [HttpPost("change-password")]
    public async Task<IActionResult> ChangePassword(ChangePasswordDTO dto)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.ChangePasswordAsync(userId.Value, dto);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpPost("refresh-token")]
    public async Task<IActionResult> RefreshToken(RefreshTokenDTO dto)
    {
        var result = await _authService.RefreshTokenAsync(dto.RefreshToken);
        if (!result.IsSuccess)
        {
            if (result.Message?.Contains("inactivity", StringComparison.OrdinalIgnoreCase) == true)
            {
                return Unauthorized(new
                {
                    isSuccess = false,
                    message = result.Message,
                    code = "SESSION_TIMEOUT"
                });
            }

            return Unauthorized(result);
        }

        return Ok(result);
    }

    [Authorize]
    [HttpGet("ping")]
    public IActionResult Ping() => NoContent();

    [Authorize]
    [HttpGet("me")]
    public async Task<IActionResult> GetCurrentUser()
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.GetCurrentUserAsync(userId.Value);
        if (!result.IsSuccess)
            return NotFound(result);

        return Ok(result);
    }

    [Authorize]
    [HttpPost("verify-password")]
    public async Task<IActionResult> VerifyPassword(VerifyPasswordDTO dto)
    {
        var result = await _authService.VerifyPasswordAsync(dto);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [Authorize]
    [HttpPost("accept-terms")]
    public async Task<IActionResult> AcceptTerms(AcceptTermsDTO dto)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.AcceptTermsAsync(userId.Value, dto.TermsVersion);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [HttpGet("onboarding-status/{employeeNumber}")]
    [AllowAnonymous]
    public async Task<IActionResult> GetOnboardingStatus(string employeeNumber)
    {
        var result = await _authService.GetOnboardingStatusAsync(employeeNumber);
        if (!result.IsSuccess)
            return NotFound(result);

        return Ok(result);
    }

    [HttpPost("complete-onboarding")]
    [AllowAnonymous]
    public async Task<IActionResult> CompleteOnboarding([FromBody] CompleteOnboardingDTO dto)
    {
        var ipAddress = GetIpAddress();
        var userAgent = Request.Headers.UserAgent.ToString();
        var result = await _authService.CompleteOnboardingAsync(dto, ipAddress, userAgent);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [Authorize]
    [HttpGet("sessions")]
    public async Task<IActionResult> GetSessions([FromQuery] long? sinceVersion = null)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var sessionId = GetSessionIdFromClaims();
        var result = await _authService.GetSessionsAsync(userId.Value, sessionId, sinceVersion);
        return Ok(result);
    }

    [Authorize]
    [HttpGet("sessions/logs")]
    public async Task<IActionResult> GetSessionLogs(
        [FromQuery] int page = 1,
        [FromQuery] int pageSize = 10,
        [FromQuery] string? search = null,
        [FromQuery] long? sinceVersion = null)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.GetSessionLogsAsync(userId.Value, page, pageSize, search, sinceVersion);
        return Ok(result);
    }

    [Authorize]
    [HttpDelete("sessions/{sessionId:guid}")]
    public async Task<IActionResult> RevokeSession(Guid sessionId)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var actorSessionId = GetSessionIdFromClaims();
        var result = await _authService.RevokeSessionAsync(userId.Value, sessionId, actorSessionId);
        if (!result.IsSuccess)
            return NotFound(result);

        return Ok(result);
    }

    [Authorize]
    [HttpPost("sessions/revoke-others")]
    public async Task<IActionResult> RevokeOtherSessions()
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var currentSessionId = GetSessionIdFromClaims();
        var result = await _authService.RevokeOtherSessionsAsync(userId.Value, currentSessionId);
        return Ok(result);
    }

    [Authorize]
    [HttpGet("pending-login-approvals")]
    public async Task<IActionResult> GetPendingLoginApprovals()
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var sessionId = GetSessionIdFromClaims();
        var result = await _authService.GetPendingLoginApprovalsAsync(userId.Value, sessionId);
        return Ok(result);
    }

    [Authorize]
    [HttpPost("login-approval/{requestId:guid}/approve")]
    public async Task<IActionResult> ApproveLoginRequest(Guid requestId)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var responderSessionId = GetSessionIdFromClaims();
        var result = await _authService.RespondToLoginApprovalAsync(userId.Value, requestId, true, responderSessionId);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [Authorize]
    [HttpPost("login-approval/{requestId:guid}/deny")]
    public async Task<IActionResult> DenyLoginRequest(Guid requestId)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var responderSessionId = GetSessionIdFromClaims();
        var result = await _authService.RespondToLoginApprovalAsync(userId.Value, requestId, false, responderSessionId);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [AllowAnonymous]
    [HttpPost("login-approval/status")]
    [EnableRateLimiting("ApprovalPollRateLimit")]
    public async Task<IActionResult> CheckLoginApprovalStatus([FromBody] LoginApprovalStatusRequestDTO dto)
    {
        var result = await _authService.CheckLoginApprovalStatusAsync(dto.RequestId, dto.ApprovalToken);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    [AllowAnonymous]
    [HttpPost("login-approval/cancel")]
    [EnableRateLimiting("ApprovalPollRateLimit")]
    public async Task<IActionResult> CancelLoginApproval([FromBody] LoginApprovalStatusRequestDTO dto)
    {
        var result = await _authService.CancelLoginApprovalAsync(dto.RequestId, dto.ApprovalToken);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    private Guid? GetUserIdFromClaims()
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (string.IsNullOrEmpty(userId) || !Guid.TryParse(userId, out var userIdGuid))
            return null;
        return userIdGuid;
    }

    private Guid? GetSessionIdFromClaims()
    {
        var sid = User.FindFirst(JwtRegisteredClaimNames.Sid)?.Value;
        if (string.IsNullOrEmpty(sid) || !Guid.TryParse(sid, out var sidGuid))
            return null;
        return sidGuid;
    }

    private string? GetIpAddress()
    {
        var forwardedFor = HttpContext.Request.Headers["X-Forwarded-For"].FirstOrDefault();
        if (!string.IsNullOrEmpty(forwardedFor))
            return forwardedFor.Split(',').First().Trim();

        return HttpContext.Connection.RemoteIpAddress?.ToString();
    }

    private static readonly HashSet<string> AllowedOriginHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "localhost",
        "127.0.0.1",
        "speedex-system.vercel.app",
        "stars-two-chi.vercel.app",
        "fomsfrontend.vercel.app",
        "delivery-system-capstone-beige.vercel.app"
    };

    private string GetClientBaseUrl()
    {
        // Prevent password-reset link poisoning: only allow configured frontend URL, Central portal, or localhost in dev
        if (Request.Headers.TryGetValue("Origin", out var origin) && !string.IsNullOrWhiteSpace(origin))
        {
            if (Uri.TryCreate(origin.ToString(), UriKind.Absolute, out var uri))
            {
                var configuredHost = Uri.TryCreate(_frontendUrl, UriKind.Absolute, out var fUri) ? fUri.Host : "";
                if (AllowedOriginHosts.Contains(uri.Host) ||
                    (!string.IsNullOrEmpty(configuredHost) && uri.Host.Equals(configuredHost, StringComparison.OrdinalIgnoreCase)))
                {
                    return origin.ToString().TrimEnd('/');
                }
            }
        }

        return _frontendUrl.TrimEnd('/');
    }
}
