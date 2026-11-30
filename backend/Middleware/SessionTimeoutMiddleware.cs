using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Modules.AuthenticationAndCredentials.Jwt;

namespace Backend.Middleware;

public class SessionTimeoutMiddleware
{
    private readonly RequestDelegate _next;
    private readonly SessionSettings _sessionSettings;

    public SessionTimeoutMiddleware(RequestDelegate next, SessionSettings sessionSettings)
    {
        _next = next;
        _sessionSettings = sessionSettings;
    }

    public async Task InvokeAsync(HttpContext context, AppDbContext db)
    {
        // Skip for unauthenticated requests
        if (context.User.Identity is null || !context.User.Identity.IsAuthenticated)
        {
            await _next(context);
            return;
        }

        // Skip for certain endpoints (login, refresh, and as such)
        var path = context.Request.Path.Value?.ToLower() ?? "";
        if (path.StartsWith("/api/auth/login") ||
            path.StartsWith("/api/auth/refresh") ||
            path.StartsWith("/api/auth/logout") ||
            path.StartsWith("/api/auth/forgot-password") ||
            path.StartsWith("/api/auth/reset-password"))
        {
            await _next(context);
            return;
        }

        // Get user ID from claims
        var userIdClaim = context.User.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (string.IsNullOrEmpty(userIdClaim) || !Guid.TryParse(userIdClaim, out var userId))
        {
            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new { message = "Invalid token" });
            return;
        }

        // Lightweight no-tracking projection on the hot path
        var sessionState = await db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new { u.IsActive, u.IsDeactivated, u.LastActivityAt })
            .FirstOrDefaultAsync();

        if (sessionState is null)
        {
            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new { message = "User not found" });
            return;
        }

        // Check if user is deactivated
        if (sessionState.IsDeactivated || !sessionState.IsActive)
        {
            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new { message = "Account is deactivated" });
            return;
        }

        // SEC-08: If user has no active session timestamp (logged out or terminated), reject and do NOT resuscitate
        if (!sessionState.LastActivityAt.HasValue)
        {
            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new
            {
                message = "Session is terminated or logged out. Please log in again.",
                code = "SESSION_TERMINATED"
            });
            return;
        }

        var inactiveMinutes = (DateTime.UtcNow - sessionState.LastActivityAt.Value).TotalMinutes;

        // Check if session timed out due to inactivity
        if (inactiveMinutes > _sessionSettings.InactivityTimeoutInMinutes)
        {
            var user = await db.Users.FindAsync(userId);
            if (user is not null)
            {
                user.RefreshToken = null;
                user.RefreshTokenExpiry = null;
                user.LastActivityAt = null;
                await db.SaveChangesAsync();
            }

            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new
            {
                message = "Session expired due to inactivity. Please log in again.",
                code = "SESSION_TIMEOUT"
            });
            return;
        }

        // Update last activity time (throttled to at most once per minute)
        if (inactiveMinutes >= 1)
        {
            var user = await db.Users.FindAsync(userId);
            if (user is not null)
            {
                user.LastActivityAt = DateTime.UtcNow;
                await db.SaveChangesAsync();
            }
        }
        
        await _next(context);
    }
}

public static class SessionTimeoutMiddlewareExtensions
{
    public static IApplicationBuilder UseSessionTimeout(
        this IApplicationBuilder builder,
        SessionSettings sessionSettings)
    {
        return builder.UseMiddleware<SessionTimeoutMiddleware>(sessionSettings);
    }
}
