using System.Security.Claims;
using Backend.Models.DTOs;
using Backend.Modules.UserAccountManagement;
using Backend.Modules.Utilities;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Backend.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class ProfileController : ControllerBase
{
    private readonly IUserService _userService;
    private readonly bool _isDevelopment;

    public ProfileController(IUserService userService, IWebHostEnvironment? env = null)
    {
        _userService = userService;
        _isDevelopment = env?.IsDevelopment() ?? false;
    }

    [HttpPut("update-profile")]
    public async Task<IActionResult> UpdateProfile([FromForm] UpdateUserDTO dto)
    {
        var userIdClaim = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (string.IsNullOrEmpty(userIdClaim) || !Guid.TryParse(userIdClaim, out var userId))
            return Unauthorized();

        // Same origin allow-list as UserController.Register, so the email change link points back to this frontend
        string? frontendBaseUrl = null;
        if (Request?.Headers.TryGetValue("Origin", out var origin) == true && !string.IsNullOrWhiteSpace(origin))
        {
            var originStr = origin.ToString().TrimEnd('/');
            if (CorsPolicyHelper.IsOriginAllowed(originStr, _isDevelopment))
                frontendBaseUrl = originStr;
        }

        var result = await _userService.UpdateAsync(userId, dto, userId, frontendBaseUrl);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found"))
                return NotFound(result);
            if (result.Message.Contains("permission") || result.Message.Contains("deactivated"))
                return BadRequest(result);
            return BadRequest(result);
        }

        return Ok(result);
    }

    [HttpPatch("email-notifications")]
    public async Task<IActionResult> UpdateEmailNotifications([FromBody] UpdateEmailNotificationPreferenceDTO dto)
    {
        var userIdClaim = User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (string.IsNullOrEmpty(userIdClaim) || !Guid.TryParse(userIdClaim, out var userId))
            return Unauthorized();

        var result = await _userService.UpdateEmailNotificationPreferenceAsync(userId, dto.EmailNotificationsEnabled);
        if (!result.IsSuccess)
            return result.Message.Contains("not found", StringComparison.OrdinalIgnoreCase)
                ? NotFound(result)
                : BadRequest(result);

        return Ok(result);
    }
}
