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
    private readonly ISessionStateCache? _sessionStateCache;

    public const string CheckLoginAlertHeader = "X-Check-Login-Alert";
    public const string LastLoginAlertIdHeader = "X-Last-Login-Alert-Id";

    public AuthController(IAuthService authService, IConfiguration configuration, ISessionStateCache? sessionStateCache = null)
    {
        _authService = authService;
        _sessionStateCache = sessionStateCache;
        _frontendUrl = configuration["AppSettings:FrontendUrl"]
            ?? throw new InvalidOperationException("FrontendUrl not configured");
    }

    [HttpPost("login")]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> Login(LoginDTO dto)
    {
        SetNoStoreAuthHeaders();
        var ipAddress = GetIpAddress();
        var userAgent = Request.Headers.UserAgent.ToString();
        var result = await _authService.LoginAsync(
            dto, ipAddress, userAgent, ReadTrustedDeviceCookie(),
            Request.Headers["Sec-CH-UA"].ToString(), Request.Headers["Sec-CH-UA-Platform"].ToString());
        ApplyTrustedDeviceCookie(result.Data);

        // RFC 6585 §4: a temporary login lockout is 429 + Retry-After, like an MFA lockout
        if (IsMfaLocked(result) || IsAuthLockedOut(result))
            return MfaLocked(result);

        return Ok(result);
    }

    /// <summary>
    /// Identifier-first login: lists the systems that hold an account for an Employee ID, username or email, so the
    /// Unified Login page sends the password only to the chosen system. POST keeps the identifier out of URL logs.
    /// </summary>
    [AllowAnonymous]
    [HttpPost("discover-systems")]
    [EnableRateLimiting("SystemDiscoveryRateLimit")]
    public async Task<IActionResult> DiscoverSystems([FromBody] DiscoverSystemsRequestDTO dto, CancellationToken cancellationToken)
    {
        SetNoStoreAuthHeaders();
        var result = await _authService.DiscoverSystemsAsync(dto.Identifier, cancellationToken);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    [AllowAnonymous]
    [HttpPost("mfa/verify")]
    [EnableRateLimiting("MfaVerifyRateLimit")]
    public async Task<IActionResult> VerifyMfa([FromBody] MfaVerifyRequestDTO dto)
    {
        SetNoStoreAuthHeaders();
        var result = await _authService.VerifyMfaOtpAsync(
            dto.ChallengeId, dto.ChallengeToken, dto.Code, GetIpAddress(), dto.Method, dto.RememberDevice,
            ReadTrustedDeviceCookie());
        if (result.IsSuccess)
        {
            ApplyTrustedDeviceCookie(result.Data);
            return Ok(result);
        }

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

            // Same contract as SessionTimeoutMiddleware, so the client shows the revocation countdown
            // instead of silently redirecting as "session expired".
            if (result.Message?.Contains("revoked", StringComparison.OrdinalIgnoreCase) == true)
            {
                return Unauthorized(new
                {
                    isSuccess = false,
                    message = "This session has been revoked or ended. Please log in again.",
                    code = "SESSION_REVOKED"
                });
            }

            return Unauthorized(result);
        }

        return Ok(result);
    }

    /// <summary>
    /// Session liveness check. SessionTimeoutMiddleware does the work (O(1) ISessionStateCache lookup;
    /// with X-Passive-Poll: true it never extends LastActivityAt). 204 with no-store so no browser or
    /// proxy can replay a cached success after the session is revoked (RFC 9111 §5.2.2.5).
    /// With X-Check-Login-Alert: true it also reports a sign-in made by another session of the same
    /// account (O(1) cache read, no database query): 200 { loginAlert } when one is unseen, else 204.
    /// X-Last-Login-Alert-Id is the last alert id the client has shown.
    /// </summary>
    [Authorize]
    [HttpGet("ping")]
    public IActionResult Ping()
    {
        SetNoStoreAuthHeaders();

        if (_sessionStateCache != null
            && string.Equals(Request.Headers[CheckLoginAlertHeader].ToString(), "true", StringComparison.OrdinalIgnoreCase)
            && GetUserIdFromClaims() is { } userId
            && GetSessionIdFromClaims() is { } sessionId)
        {
            Guid? lastSeenId = Guid.TryParse(Request.Headers[LastLoginAlertIdHeader].ToString(), out var parsed)
                ? parsed
                : null;

            var alert = _sessionStateCache.GetLatestOtherSessionLoginAlert(userId, sessionId, lastSeenId);
            if (alert != null)
            {
                return Ok(new
                {
                    loginAlert = new
                    {
                        id = alert.NotificationId,
                        title = alert.Title,
                        message = alert.Message,
                        deviceName = alert.DeviceName,
                        location = alert.Location,
                        createdAt = DateTime.SpecifyKind(alert.CreatedAtUtc, DateTimeKind.Utc)
                    }
                });
            }
        }

        return NoContent();
    }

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

    // ---- Trusted devices ("Remember this device") ----

    [Authorize]
    [HttpGet("trusted-devices")]
    public async Task<IActionResult> GetTrustedDevices()
    {
        SetNoStoreAuthHeaders();
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var result = await _authService.GetTrustedDevicesAsync(userId.Value, ReadTrustedDeviceCookie(), GetSessionIdFromClaims());
        return Ok(result);
    }

    [Authorize]
    [HttpDelete("trusted-devices/{deviceId:guid}")]
    public async Task<IActionResult> RevokeTrustedDevice(Guid deviceId)
    {
        SetNoStoreAuthHeaders();
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var cookieMutation = new TrustedDeviceCookieMutation();
        var result = await _authService.RevokeTrustedDeviceAsync(
            userId.Value, deviceId, GetIpAddress(), ReadTrustedDeviceCookie(), cookieMutation);
        if (!result.IsSuccess)
            return NotFound(result);

        // When the removed device is this browser only its token leaves the cookie; other accounts keep theirs
        ApplyTrustedDeviceCookieMutation(cookieMutation);
        return Ok(result);
    }

    [Authorize]
    [HttpPost("trusted-devices/revoke-all")]
    public async Task<IActionResult> RevokeAllTrustedDevices()
    {
        SetNoStoreAuthHeaders();
        var userId = GetUserIdFromClaims();
        if (!userId.HasValue)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var cookieMutation = new TrustedDeviceCookieMutation();
        var result = await _authService.RevokeAllTrustedDevicesAsync(
            userId.Value, GetIpAddress(), ReadTrustedDeviceCookie(), cookieMutation);
        ApplyTrustedDeviceCookieMutation(cookieMutation);
        return Ok(result);
    }

    /// <summary>
    /// RFC 9111 §5.2.2.5 / §5.2.2.7 (Set-Cookie does not inhibit caching) and the OWASP Session Management
    /// Cheat Sheet: responses that issue, rotate or clear the trusted-device cookie, or list devices, must never
    /// be stored by the browser or a shared proxy (Vercel rewrites). Vary: Cookie keeps any cache keyed on it.
    /// </summary>
    private void SetNoStoreAuthHeaders()
    {
        Response.Headers.CacheControl = "no-store, private";
        Response.Headers.Pragma = "no-cache";
        Response.Headers.Append("Vary", "Cookie");
    }

    /// <summary>
    /// HTTPS directly or behind a TLS-terminating proxy (Azure App Service, Vercel rewrites). A forged
    /// X-Forwarded-Proto on plain HTTP only yields a Secure cookie the browser refuses to store.
    /// </summary>
    private bool IsHttpsRequest() =>
        Request.IsHttps
        || string.Equals(
            Request.Headers["X-Forwarded-Proto"].FirstOrDefault()?.Split(',')[0].Trim(),
            "https",
            StringComparison.OrdinalIgnoreCase);

    private string? ReadTrustedDeviceCookie() =>
        Request.Cookies.TryGetValue(TrustedDeviceSettings.CookieName, out var value) && !string.IsNullOrEmpty(value)
            ? value
            : Request.Cookies.TryGetValue(TrustedDeviceSettings.DevelopmentCookieName, out var devValue) && !string.IsNullOrEmpty(devValue)
                ? devValue
                : null;

    /// <summary>
    /// RFC 6265bis / OWASP: HttpOnly (no script access), Secure on HTTPS, SameSite=Lax (the frontends reach
    /// the API through same-origin proxies), Path=/ and no Domain. On HTTPS the __Host- prefix pins the cookie
    /// to this exact host; plain-HTTP local development uses the unprefixed name.
    /// </summary>
    private (string Name, CookieOptions Options) BuildTrustedDeviceCookie(DateTimeOffset? expires)
    {
        var isHttps = IsHttpsRequest();
        var options = new CookieOptions
        {
            HttpOnly = true,
            Secure = isHttps,
            SameSite = SameSiteMode.Lax,
            Path = "/",
            IsEssential = true,
            Expires = expires
        };
        if (expires.HasValue)
            options.MaxAge = expires.Value - DateTimeOffset.UtcNow;

        return (isHttps ? TrustedDeviceSettings.CookieName : TrustedDeviceSettings.DevelopmentCookieName, options);
    }

    private void SetTrustedDeviceCookie(string value, DateTime expiresAtUtc)
    {
        var (name, options) = BuildTrustedDeviceCookie(new DateTimeOffset(DateTime.SpecifyKind(expiresAtUtc, DateTimeKind.Utc)));
        Response.Cookies.Append(name, value, options);
    }

    private void ClearTrustedDeviceCookie()
    {
        // Only delete a cookie the browser actually sent, so ordinary responses carry no Set-Cookie
        foreach (var name in new[] { TrustedDeviceSettings.CookieName, TrustedDeviceSettings.DevelopmentCookieName })
        {
            if (!Request.Cookies.ContainsKey(name))
                continue;

            var secure = name == TrustedDeviceSettings.CookieName || IsHttpsRequest();
            Response.Cookies.Delete(name, new CookieOptions
            {
                HttpOnly = true,
                Secure = secure,
                SameSite = SameSiteMode.Lax,
                Path = "/"
            });
        }
    }

    /// <summary>Writes a newly issued or rotated token, or deletes a dead one. The raw value never enters the JSON body (SEC-06).</summary>
    private void ApplyTrustedDeviceCookie(AuthResponseDTO? data)
    {
        if (data is null)
            return;

        // A jar shared with other accounts carries its own (newest) expiry; a single token uses the device's
        var expiresAt = data.IssuedTrustedDeviceCookieExpiresAt ?? data.TrustedDeviceExpiresAt;
        if (!string.IsNullOrEmpty(data.IssuedTrustedDeviceCookieValue) && expiresAt.HasValue)
            SetTrustedDeviceCookie(data.IssuedTrustedDeviceCookieValue, expiresAt.Value);
        else if (data.ClearTrustedDeviceCookie)
            ClearTrustedDeviceCookie();
    }

    /// <summary>Writes the cookie that is left after a revocation, deletes it when empty, or leaves it untouched.</summary>
    private void ApplyTrustedDeviceCookieMutation(TrustedDeviceCookieMutation mutation)
    {
        if (!string.IsNullOrEmpty(mutation.UpdatedCookieValue) && mutation.ExpiresAtUtc.HasValue)
            SetTrustedDeviceCookie(mutation.UpdatedCookieValue, mutation.ExpiresAtUtc.Value);
        else if (mutation.ClearCookie)
            ClearTrustedDeviceCookie();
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
