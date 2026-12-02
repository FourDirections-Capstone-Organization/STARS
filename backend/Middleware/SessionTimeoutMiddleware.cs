using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Backend.Data;
using Backend.Models.Enums;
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

        // Skip for certain endpoints (login, refresh, approval status, and as such)
        var path = context.Request.Path.Value?.ToLower() ?? "";
        if (path.StartsWith("/api/auth/login") ||
            path.StartsWith("/api/auth/login-approval/status") ||
            path.StartsWith("/api/auth/login-approval/cancel") ||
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
        var now = DateTime.UtcNow;
        var inactivityCutoff = now.AddMinutes(-_sessionSettings.InactivityTimeoutInMinutes);
        var isPassivePoll =
            string.Equals(context.Request.Headers["X-Passive-Poll"].FirstOrDefault(), "true", StringComparison.OrdinalIgnoreCase) ||
            path.StartsWith("/api/auth/pending-login-approvals") ||
            (path.StartsWith("/api/auth/sessions") && context.Request.Query.ContainsKey("sinceVersion"));

        if (sessionState is null)
        {
            // Lightweight no-tracking projection on cache miss
            var userInfo = await db.Users
                .AsNoTracking()
                .Where(u => u.Id == userId)
                .Select(u => new { u.IsActive, u.IsDeactivated, u.ActiveSessionId, u.LastActivityAt })
                .FirstOrDefaultAsync();

            if (userInfo is not null)
            {
                var activeSessionRows = await db.UserSessions
                    .AsNoTracking()
                    .Where(s => s.UserId == userId && s.RevokedAt == null && s.RefreshTokenExpiry > now)
                    .Select(s => new { s.Id, s.LastActivityAt })
                    .ToListAsync();

                IReadOnlyDictionary<Guid, DateTime>? activeMap = null;
                if (activeSessionRows.Count > 0)
                {
                    activeMap = activeSessionRows.ToDictionary(s => s.Id, s => s.LastActivityAt);
                }
                else if (await db.UserSessions.AsNoTracking().AnyAsync(s => s.UserId == userId))
                {
                    activeMap = new Dictionary<Guid, DateTime>();
                }

                sessionState = new SessionCacheEntry(
                    userInfo.IsActive,
                    userInfo.IsDeactivated,
                    userInfo.ActiveSessionId,
                    userInfo.LastActivityAt,
                    activeMap);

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

        // SEC-08: If user has no active session timestamp and no active sessions, reject and do NOT resuscitate
        var hasActiveSessionsMap = sessionState.ActiveSessions != null && sessionState.ActiveSessions.Count > 0;
        if (!sessionState.LastActivityAt.HasValue && !hasActiveSessionsMap)
        {
            context.Response.StatusCode = 401;
            await context.Response.WriteAsJsonAsync(new
            {
                message = "Session is terminated or logged out. Please log in again.",
                code = "SESSION_TERMINATED"
            });
            return;
        }

        var sidClaim = context.User.FindFirst(JwtRegisteredClaimNames.Sid)?.Value;

        // Multi-session sid validation (O(1) dictionary lookup)
        if (!string.IsNullOrEmpty(sidClaim) && sessionState.ActiveSessions != null)
        {
            if (!Guid.TryParse(sidClaim, out var tokenSid) ||
                !sessionState.ActiveSessions.TryGetValue(tokenSid, out var sessionLastActivityAt))
            {
                context.Response.StatusCode = 401;
                await context.Response.WriteAsJsonAsync(new
                {
                    message = "This session has been revoked or ended. Please log in again.",
                    code = "SESSION_REVOKED"
                });
                return;
            }

            var sessionInactiveMinutes = (now - sessionLastActivityAt).TotalMinutes;
            if (sessionInactiveMinutes > _sessionSettings.InactivityTimeoutInMinutes)
            {
                var timedOutSession = await db.UserSessions.FindAsync(tokenSid);
                if (timedOutSession is not null && !timedOutSession.RevokedAt.HasValue)
                {
                    timedOutSession.RevokedAt = now;
                    timedOutSession.RevokedReason = "InactivityTimeout";
                    db.AuditLogs.Add(new Backend.Models.AuditLog
                    {
                        UserId = userId,
                        ActionType = AuditActionType.Logout,
                        TargetEntity = "UserSession",
                        TargetEntityId = tokenSid,
                        IpAddress = timedOutSession.IpAddress,
                        Description = $"Session expired due to inactivity on {timedOutSession.DeviceName}",
                        Module = "Authentication",
                        Timestamp = now
                    });
                }

                var hasOtherActive = await db.UserSessions
                    .AnyAsync(s => s.UserId == userId &&
                                   s.Id != tokenSid &&
                                   s.RevokedAt == null &&
                                   s.RefreshTokenExpiry > now &&
                                   s.LastActivityAt >= inactivityCutoff);

                if (!hasOtherActive)
                {
                    var user = await db.Users.FindAsync(userId);
                    if (user is not null)
                    {
                        user.RefreshToken = null;
                        user.RefreshTokenExpiry = null;
                        user.LastActivityAt = null;
                        user.ActiveSessionId = null;
                    }
                }

                await db.SaveChangesAsync();
                sessionStateCache?.RemoveSession(userId, tokenSid);
                sessionStateCache?.BumpSessionsVersion(userId);

                context.Response.StatusCode = 401;
                await context.Response.WriteAsJsonAsync(new
                {
                    message = "Session expired due to inactivity. Please log in again.",
                    code = "SESSION_TIMEOUT"
                });
                return;
            }

            // Throttled 1-minute activity refresh for this session (skipped for passive background polls)
            if (!isPassivePoll && sessionInactiveMinutes >= 1)
            {
                var sessionEntity = await db.UserSessions.FindAsync(tokenSid);
                if (sessionEntity is not null)
                {
                    sessionEntity.LastActivityAt = now;
                }

                var user = await db.Users.FindAsync(userId);
                if (user is not null)
                {
                    user.LastActivityAt = now;
                }

                await db.SaveChangesAsync();
                sessionStateCache?.AddOrUpdateSession(userId, tokenSid, now);
            }

            await _next(context);
            return;
        }

        // Legacy single-session fallback (when JWT has no sid claim or no UserSessions exist)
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

        var inactiveMinutes = (now - sessionState.LastActivityAt!.Value).TotalMinutes;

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

        // Update last activity time (throttled to at most once per minute, skipped for passive polls)
        if (!isPassivePoll && inactiveMinutes >= 1)
        {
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
