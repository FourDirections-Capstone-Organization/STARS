using System.Threading.RateLimiting;
using Backend.Modules.Utilities;

namespace Backend.Middleware;

/// <summary>
/// Rate-limit partitions for the session liveness ping (GET /api/auth/ping), which every visible tab polls
/// every 5 seconds. Pings get their own buckets so that many users behind one office NAT IP never starve the
/// general per-IP API bucket.
///
/// UseRateLimiter runs before UseAuthentication, so HttpContext.User is not available here: the per-session
/// partition is keyed on a SHA-256 hash of the bearer token (never the raw token). A per-IP ceiling on pings
/// (applied in the chained global limiter) stops random bearer strings from being used to bypass flood protection.
/// </summary>
public static class SessionPingRateLimiter
{
    /// <summary>Per access token: 5x headroom over the 12 req/min a 5-second poll needs (multi-tab, focus bursts).</summary>
    public const int PerSessionPermitLimit = 60;

    /// <summary>Pings without a bearer token, per IP. They can only ever receive 401.</summary>
    public const int AnonymousPermitLimit = 30;

    /// <summary>All pings from one IP, whatever the token: bounds what a single address can push through.</summary>
    public const int PerIpPermitLimit = 600;

    public static bool IsSessionPingPath(string? path) =>
        !string.IsNullOrEmpty(path) &&
        string.Equals(path.TrimEnd('/'), "/api/auth/ping", StringComparison.OrdinalIgnoreCase);

    public static string? ExtractBearerToken(HttpContext httpContext)
    {
        var authorization = httpContext.Request.Headers.Authorization.FirstOrDefault();
        if (string.IsNullOrWhiteSpace(authorization) ||
            !authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            return null;

        var token = authorization["Bearer ".Length..].Trim();
        return token.Length == 0 ? null : token;
    }

    /// <summary>Per-IP ceiling for pings, used by the IP-level global limiter in place of the general bucket.</summary>
    public static RateLimitPartition<string> GetPerIpPartition(string clientIp) =>
        RateLimitPartition.GetSlidingWindowLimiter($"ping-ip:{clientIp}", _ => CreateOptions(PerIpPermitLimit));

    /// <summary>
    /// Session-level limiter, chained after the IP-level global limiter: per-token bucket for authenticated pings,
    /// small per-IP bucket for anonymous ones, and no limit for any other path.
    /// </summary>
    public static PartitionedRateLimiter<HttpContext> Create(Func<HttpContext, string> resolveClientIp) =>
        PartitionedRateLimiter.Create<HttpContext, string>(httpContext =>
        {
            if (!IsSessionPingPath(httpContext.Request.Path.Value))
                return RateLimitPartition.GetNoLimiter("not-ping");

            var bearerToken = ExtractBearerToken(httpContext);
            if (bearerToken is not null)
            {
                return RateLimitPartition.GetSlidingWindowLimiter(
                    $"ping:{TokenHasher.HashToken(bearerToken)}",
                    _ => CreateOptions(PerSessionPermitLimit));
            }

            return RateLimitPartition.GetSlidingWindowLimiter(
                $"ping-anon:{resolveClientIp(httpContext)}",
                _ => CreateOptions(AnonymousPermitLimit));
        });

    private static SlidingWindowRateLimiterOptions CreateOptions(int permitLimit) => new()
    {
        PermitLimit = permitLimit,
        Window = TimeSpan.FromMinutes(1),
        SegmentsPerWindow = 6,
        QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
        QueueLimit = 0
    };
}
