using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.Utilities;

namespace Backend.Controllers;

[ApiController]
[Route("api/email-verification")]
[EnableRateLimiting("AuthRateLimit")]
public class EmailVerificationController : ControllerBase
{
    private readonly IEmailVerificationService _verificationService;
    private readonly string _frontendUrl;
    private readonly ILogger<EmailVerificationController> _logger;
    private readonly bool _isDevelopment;

    public EmailVerificationController(
        IEmailVerificationService verificationService,
        IConfiguration configuration,
        ILogger<EmailVerificationController> logger,
        IWebHostEnvironment? environment = null)
    {
        _verificationService = verificationService;
        _logger = logger;
        _isDevelopment = environment?.IsDevelopment() ?? false;
        _frontendUrl = configuration["AppSettings:FrontendUrl"]
            ?? configuration["AppSettings__FrontendUrl"]
            ?? configuration["FrontendUrl"]
            ?? "https://stars-two-chi.vercel.app";
    }

    [HttpPost("verify")]
    [AllowAnonymous]
    public async Task<IActionResult> VerifyEmail([FromBody] VerifyEmailDTO? dto)
    {
        try
        {
            if (dto is null || string.IsNullOrWhiteSpace(dto.Token))
                return BadRequest(ApiResponseDTO<bool>.Failure("Verification token is required."));

            var result = await _verificationService.VerifyEmailAsync(dto.Token);
            if (!result.IsSuccess)
                return BadRequest(result);

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in VerifyEmail");
            return StatusCode(500, ApiResponseDTO<bool>.Failure("Verification request could not be processed. Please try again later."));
        }
    }

    [HttpPost("resend")]
    [AllowAnonymous]
    public async Task<IActionResult> ResendVerification([FromBody] ResendVerificationDTO? dto)
    {
        try
        {
            if (dto is null)
                return BadRequest(ApiResponseDTO<bool>.Failure("Request payload cannot be empty."));

            var baseUrl = GetClientBaseUrl();
            var verificationUrl = $"{baseUrl}/verify-email";

            Guid? employeeGuid = null;
            string? identifier = dto.Identifier ?? dto.EmployeeNumber ?? dto.EmployeeId;
            if (!string.IsNullOrWhiteSpace(identifier) && Guid.TryParse(identifier, out var parsedGuid))
            {
                employeeGuid = parsedGuid;
            }
            else if (!string.IsNullOrWhiteSpace(dto.EmployeeId) && Guid.TryParse(dto.EmployeeId, out var parsedId))
            {
                employeeGuid = parsedId;
            }

            var result = await _verificationService.ResendVerificationAsync(
                employeeGuid, dto.Email, verificationUrl, identifier);

            if (!result.IsSuccess)
                return BadRequest(result);

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in ResendVerification for identifier {Identifier}", dto?.Identifier ?? dto?.EmployeeNumber);
            return StatusCode(500, ApiResponseDTO<bool>.Failure("Failed to send verification email. Please try again later."));
        }
    }

    [HttpPost("admin-resend/{userId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> AdminResendVerification(Guid userId)
    {
        try
        {
            var baseUrl = GetClientBaseUrl();
            var verificationUrl = $"{baseUrl}/verify-email";

            Guid? requestUserId = null;
            var userIdClaim = User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value
                ?? User.FindFirst("sub")?.Value;
            if (Guid.TryParse(userIdClaim, out var parsedActorId))
            {
                requestUserId = parsedActorId;
            }

            var result = await _verificationService.AdminResendVerificationAsync(userId, verificationUrl, requestUserId);
            if (!result.IsSuccess)
                return BadRequest(result);

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in AdminResendVerification for user {UserId}", userId);
            return StatusCode(500, ApiResponseDTO<bool>.Failure("Failed to send verification email. Please try again later."));
        }
    }

    [HttpGet("status/{userId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CanManageUsers)]
    public async Task<IActionResult> GetVerificationStatus(Guid userId)
    {
        try
        {
            var result = await _verificationService.GetVerificationStatusAsync(userId);
            if (!result.IsSuccess)
                return NotFound(result);

            return Ok(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Error in GetVerificationStatus for user {UserId}", userId);
            return StatusCode(500, ApiResponseDTO<EmailVerificationStatusDTO>.Failure("Failed to retrieve verification status. Please try again later."));
        }
    }

    internal string GetClientBaseUrl()
    {
        try
        {
            if (Request.Headers.TryGetValue("Origin", out var origin) && !string.IsNullOrWhiteSpace(origin))
            {
                var originStr = origin.ToString().TrimEnd('/');
                if (CorsPolicyHelper.IsOriginAllowed(originStr, _isDevelopment))
                {
                    return originStr;
                }
            }

            if (Request.Headers.TryGetValue("Referer", out var referer) && !string.IsNullOrWhiteSpace(referer))
            {
                if (Uri.TryCreate(referer.ToString(), UriKind.Absolute, out var uri))
                {
                    var refererAuthority = $"{uri.Scheme}://{uri.Authority}";
                    if (CorsPolicyHelper.IsOriginAllowed(refererAuthority, _isDevelopment))
                    {
                        return refererAuthority;
                    }
                }
            }
        }
        catch
        {
            // fallback
        }

        return (_frontendUrl ?? "https://stars-two-chi.vercel.app").TrimEnd('/');
    }
}
