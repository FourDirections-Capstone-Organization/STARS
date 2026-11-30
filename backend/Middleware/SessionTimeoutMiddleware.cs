using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Backend.Data;
using Backend.Modules.AuthenticationAndCredentials;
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

        var sessionStateCache = context.RequestServices?.GetService<ISessionStateCache>();
        var sessionState = sessionStateCache?.Get(userId);

        if (sessionState is null)
        {
            // Lightweight no-tracking projection on cache miss
            sessionState = await db.Users
                .AsNoTracking()
                .Where(u => u.Id == userId)
                .Select(u => new SessionCacheEntry(u.IsActive, u.IsDeactivated, u.ActiveSessionId, u.LastActivityAt))
                .FirstOrDefaultAsync();

            if (sessionState is not null)
            {
                sessionStateCache?.Set(userId, sessionState);
            }
        }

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

        // Instant concurrent session eviction: if JWT carries a 'sid' claim, it must match ActiveSessionId
        var sidClaim = context.User.FindFirst(JwtRegisteredClaimNames.Sid)?.Value;
        if (!string.IsNullOrEmpty(sidClaim) && sessionState.ActiveSessionId.HasValue)
        {
            if (!Guid.TryParse(sidClaim, out var tokenSid) || tokenSid != sessionState.ActiveSessionId.Value)
            {
                context.Response.StatusCode = 401;
                await context.Response.WriteAsJsonAsync(new
                {
                    message = "Your session has been ended because your account was signed in on another device. Please log in again.",
                    code = "SESSION_SUPERSEDED"
                });
                return;
            }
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
                user.ActiveSessionId = null;
                await db.SaveChangesAsync();
            }

            sessionStateCache?.Invalidate(userId);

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
            var now = DateTime.UtcNow;
            var user = await db.Users.FindAsync(userId);
            if (user is not null)
            {
                user.LastActivityAt = now;
                await db.SaveChangesAsync();
            }

            sessionStateCache?.Set(userId, sessionState with { LastActivityAt = now });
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
