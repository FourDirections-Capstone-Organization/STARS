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

        // RFC 6585 §4: a temporary login lockout is 429 + Retry-After, like an MFA lockout
        if (IsMfaLocked(result) || IsAuthLockedOut(result))
            return MfaLocked(result);

        return Ok(result);
    }

    [AllowAnonymous]
    [HttpPost("mfa/verify")]
    [EnableRateLimiting("MfaVerifyRateLimit")]
    public async Task<IActionResult> VerifyMfa([FromBody] MfaVerifyRequestDTO dto)
    {
        var result = await _authService.VerifyMfaOtpAsync(dto.ChallengeId, dto.ChallengeToken, dto.Code, GetIpAddress(), dto.Method);
        if (result.IsSuccess)
            return Ok(result);

        return IsMfaLocked(result) ? MfaLocked(result) : BadRequest(result);
    }

    /// <summary>Sends the first email code for a challenge (login sends none); later calls act as resends.</summary>
    [AllowAnonymous]
    [HttpPost("mfa/send-email")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> SendMfaEmail([FromBody] MfaSendEmailRequestDTO dto)
    {
        var result = await _authService.SendMfaEmailOtpAsync(dto.ChallengeId, dto.ChallengeToken, GetIpAddress());
        return MapEmailDispatchResult(result);
    }

    [AllowAnonymous]
    [HttpPost("mfa/resend")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> ResendMfa([FromBody] MfaResendRequestDTO dto)
    {
        var result = await _authService.ResendMfaOtpAsync(dto.ChallengeId, dto.ChallengeToken, GetIpAddress());
        return MapEmailDispatchResult(result);
    }

    private IActionResult MapEmailDispatchResult(ApiResponseDTO<MfaResendResponseDTO> result)
    {
        if (result.IsSuccess)
            return Ok(result);

        if (IsMfaLocked(result))
            return MfaLocked(result);

        if (result.Code == AuthService.MfaCodeResendCooldown)
        {
            Response.Headers["Retry-After"] = (result.RetryAfterSeconds ?? 1).ToString();
            return StatusCode(StatusCodes.Status429TooManyRequests, result);
        }

        return BadRequest(result);
    }

    [AllowAnonymous]
    [HttpPost("mfa/cancel")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> CancelMfa([FromBody] MfaCancelRequestDTO dto)
    {
        var result = await _authService.CancelMfaChallengeAsync(dto.ChallengeId, dto.ChallengeToken);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    // ---- Authenticator app (RFC 6238 TOTP) enrollment ----

    [Authorize]
    [HttpGet("mfa/totp/status")]
    public async Task<IActionResult> GetTotpStatus()
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.GetTotpStatusAsync(userId.Value);
        return result.IsSuccess ? Ok(result) : NotFound(result);
    }

    [Authorize]
    [HttpPost("mfa/totp/setup")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> BeginTotpSetup([FromBody] TotpSetupRequestDTO dto)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.BeginTotpSetupAsync(userId.Value, dto.CurrentPassword, GetIpAddress());
        if (result.IsSuccess)
        {
            // The response carries the shared secret: never let a proxy or the browser cache store it
            Response.Headers.CacheControl = "no-store";
            Response.Headers.Pragma = "no-cache";
            return Ok(result);
        }

        return MapTotpFailure(result);
    }

    [Authorize]
    [HttpPost("mfa/totp/confirm")]
    [EnableRateLimiting("MfaVerifyRateLimit")]
    public async Task<IActionResult> ConfirmTotpSetup([FromBody] TotpConfirmRequestDTO dto)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.ConfirmTotpSetupAsync(userId.Value, dto.Code, GetIpAddress());
        return result.IsSuccess ? Ok(result) : MapTotpFailure(result);
    }

    [Authorize]
    [HttpPost("mfa/totp/disable")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> DisableTotp([FromBody] TotpDisableRequestDTO dto)
    {
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.DisableTotpAsync(userId.Value, dto.CurrentPassword, dto.Code, GetIpAddress());
        return result.IsSuccess ? Ok(result) : MapTotpFailure(result);
    }

    private IActionResult MapTotpFailure<T>(ApiResponseDTO<T> result)
    {
        if (IsMfaLocked(result))
            return MfaLocked(result);

        return result.Code == AuthService.TotpCodeUserNotFound ? NotFound(result) : BadRequest(result);
    }

    private static bool IsMfaLocked<T>(ApiResponseDTO<T> result) =>
        !result.IsSuccess && result.Code == AuthService.MfaCodeLocked;

    private static bool IsAuthLockedOut<T>(ApiResponseDTO<T> result) =>
        !result.IsSuccess && result.Code == AuthService.AuthCodeLockedOut;

    /// <summary>429 Too Many Requests with Retry-After, for MFA lockouts and temporary login lockouts.</summary>
    private IActionResult MfaLocked<T>(ApiResponseDTO<T> result)
    {
        Response.Headers["Retry-After"] = (result.RetryAfterSeconds ?? 60).ToString();
        return StatusCode(StatusCodes.Status429TooManyRequests, result);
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
