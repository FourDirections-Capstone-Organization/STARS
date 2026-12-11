using System.Security.Claims;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.UserAccountManagement;
using Backend.Modules.Utilities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;


namespace Backend.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class UserController : ControllerBase
{
    private readonly IUserService _userService;
    private readonly IAuthService _authService;
    private readonly bool _isDevelopment;

    public UserController(IUserService userService, IAuthService authService, IWebHostEnvironment? env = null)
    {
        _userService = userService;
        _authService = authService;
        _isDevelopment = env?.IsDevelopment() ?? false;
    }

    [HttpPost("register")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> Register(RegisterUserDTO dto)
    {
        var result = await _userService.RegisterAsync(dto, GetAllowedFrontendOrigin());
        if (!result.IsSuccess)
            return BadRequest(result);

        return CreatedAtAction(nameof(GetById), new { id = result.Data!.Id }, result);
    }

    [HttpPost("{id:guid}/resend-credentials")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> ResendCredentials(Guid id)
    {
        Guid? requestUserId = Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var parsedId)
            ? parsedId
            : null;
        var result = await _userService.ResendLoginCredentialsAsync(id, requestUserId);
        if (!result.IsSuccess)
            return BadRequest(result);

        return Ok(result);
    }

    /// <summary>Lost-phone recovery: clears the user's authenticator app enrollment (audited).</summary>
    [HttpPost("{id:guid}/reset-totp")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    [EnableRateLimiting("AuthRateLimit")]
    public async Task<IActionResult> ResetTotp(Guid id)
    {
        if (!Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var actorUserId))
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user"));

        var ipAddress = HttpContext.Connection.RemoteIpAddress?.ToString();
        var result = await _authService.AdminResetUserTotpAsync(id, actorUserId, ipAddress);
        if (result.IsSuccess)
            return Ok(result);

        return result.Code == AuthService.TotpCodeUserNotFound ? NotFound(result) : BadRequest(result);
    }

    [HttpGet]
    public async Task<IActionResult> GetAll(
        [FromQuery] int pageNumber = 1,
        [FromQuery] int pageSize = 10,
        [FromQuery] string? search = null,
        [FromQuery] string? role = null,
        [FromQuery] Guid? departmentId = null,
        [FromQuery] string? status = null
    )
    {
        var result = await _userService.GetAllAsync(pageNumber, pageSize, search, role, departmentId, status);
        return Ok(result);
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> GetById(Guid id)
    {
        var result = await _userService.GetByIdAsync(id);
        if (!result.IsSuccess)
            return NotFound(result);

        return Ok(result);
    }

    [HttpGet("employee-number/{employeeNumber}")]
    public async Task<IActionResult> GetByEmployeeNumber(string employeeNumber)
    {
        var result = await _userService.GetByEmployeeNumberAsync(employeeNumber);
        if (!result.IsSuccess)
            return NotFound(result);

        return Ok(result);
    }

    [HttpPut("{id:guid}")]
    public async Task<IActionResult> Update(Guid id, UpdateUserDTO dto)
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        Guid? requestUserId = Guid.TryParse(userId, out var guid) ? guid : null;

        var result = await _userService.UpdateAsync(id, dto, requestUserId, GetAllowedFrontendOrigin());
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);

            if (result.Message.Contains("permission"))
                return StatusCode(403, ApiResponseDTO<object>.Failure("You don't have permission to perform this action"));

            return BadRequest(result);
        }

        return Ok(result);
    }

    /// <summary>Cancels a pending email change (Manager, or the account owner) and invalidates its link.</summary>
    [HttpDelete("{id:guid}/pending-email")]
    public async Task<IActionResult> CancelPendingEmail(Guid id)
    {
        Guid? requestUserId = Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var parsedId)
            ? parsedId
            : null;

        var result = await _userService.CancelPendingEmailAsync(id, requestUserId);
        if (result.IsSuccess)
            return Ok(result);

        if (result.Message.Contains("not found"))
            return NotFound(result);

        if (result.Message.Contains("permission"))
            return StatusCode(403, ApiResponseDTO<object>.Failure("You don't have permission to perform this action"));

        return BadRequest(result);
    }

    /// <summary>The request's Origin when it is an allowed frontend, so emailed links point back to it.</summary>
    private string? GetAllowedFrontendOrigin()
    {
        if (Request?.Headers.TryGetValue("Origin", out var origin) != true || string.IsNullOrWhiteSpace(origin))
            return null;

        var originStr = origin.ToString().TrimEnd('/');
        return CorsPolicyHelper.IsOriginAllowed(originStr, _isDevelopment) ? originStr : null;
    }

    [HttpPatch("{id:guid}/deactivate")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> Deactivate(Guid id)
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        Guid? requestUserId = Guid.TryParse(userId, out var guid) ? guid : null;

        var result = await _userService.DeactivateAsync(id, requestUserId);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);
            
            return BadRequest(result);
        }

        return Ok(result);
    }

    [HttpPatch("{id:guid}/activate")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> Activate(Guid id)
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        Guid? requestUserId = Guid.TryParse(userId, out var guid) ? guid : null;

        var result = await _userService.ActivateAsync(id, requestUserId);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);

            return BadRequest(result);
        }

        return Ok(result);
    }

    /// <summary>Manager early unlock of a temporary login lockout (and any MFA lockout).</summary>
    [HttpPatch("{id:guid}/unlock")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> Unlock(Guid id)
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        Guid? requestUserId = Guid.TryParse(userId, out var guid) ? guid : null;

        var result = await _userService.UnlockAsync(id, requestUserId);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);

            return BadRequest(result);
        }

        return Ok(result);
    }

    [HttpPatch("{id:guid}/archive")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> Archive(Guid id)
    {
        var userId = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        Guid? requestUserId = Guid.TryParse(userId, out var guid) ? guid : null;

        var result = await _userService.ArchiveAsync(id, requestUserId);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);

            return BadRequest(result);
        }

        return Ok(result);
    }

    [HttpGet("next-employee-number")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> GetNextEmployeeNumber([FromQuery] string? prefix = "EMP")
    {
        var result = await _userService.GenerateEmployeeNumberAsync(prefix);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }
}
