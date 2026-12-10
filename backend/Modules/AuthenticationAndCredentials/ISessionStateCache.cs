using System.Collections.Concurrent;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

public sealed record SessionCacheEntry(
    bool IsActive,
    bool IsDeactivated,
    Guid? ActiveSessionId,
    DateTime? LastActivityAt,
    IReadOnlyDictionary<Guid, DateTime>? ActiveSessions)
{
    public SessionCacheEntry(
        bool isActive,
        bool isDeactivated,
        Guid? activeSessionId,
        DateTime? lastActivityAt)
        : this(isActive, isDeactivated, activeSessionId, lastActivityAt, null)
    {
    }
}

/// <summary>
/// A sign-in that other signed-in devices of the same account should be told about. NotificationId is
/// the persisted SecurityAlert notification, so the client can de-duplicate and the Notifications tab
/// shows the same record. TargetSessionIds are the sessions that were already signed in when it happened;
/// only those are told. Null means any session other than the source (kept for older callers).
/// </summary>
public sealed record LoginAlertEvent(
    Guid NotificationId,
    Guid SourceSessionId,
    string Title,
    string Message,
    string DeviceName,
    string Location,
    DateTime CreatedAtUtc,
    IReadOnlySet<Guid>? TargetSessionIds = null);

public interface ISessionStateCache
{
    SessionCacheEntry? Get(Guid userId);
    void Set(Guid userId, SessionCacheEntry entry);
    void AddOrUpdateSession(Guid userId, Guid sessionId, DateTime lastActivityAt);
    void RemoveSession(Guid userId, Guid sessionId);
    void Invalidate(Guid userId);
    long GetSessionsVersion(Guid userId);
    long BumpSessionsVersion(Guid userId);

    /// <summary>Keeps the alert among the user's most recent sign-ins (bounded, short TTL).</summary>
    void RecordLoginAlert(Guid userId, LoginAlertEvent alert);

    /// <summary>
    /// Newest recent sign-in made by another session that targets the caller and that the caller has not
    /// seen yet, or null. The caller's own sign-in, alerts at/older than it or at/older than
    /// <paramref name="lastSeenNotificationId"/>, and alerts for sessions that did not exist yet are never
    /// returned. O(1): reads at most the bounded per-user list, no database access.
    /// </summary>
    LoginAlertEvent? GetLatestOtherSessionLoginAlert(Guid userId, Guid currentSessionId, Guid? lastSeenNotificationId);
}

public sealed class MemorySessionStateCache : ISessionStateCache
{
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromSeconds(60);

    /// <summary>Sign-ins kept per user. Enough for bursts of logins between two 5-second polls.</summary>
    public const int MaxLoginAlertsPerUser = 5;

    /// <summary>How long a sign-in is announced: covers a tab hidden for a few minutes (Page Visibility).</summary>
    public static readonly TimeSpan LoginAlertTtl = TimeSpan.FromMinutes(5);

    private readonly IMemoryCache _cache;
    private readonly ConcurrentDictionary<Guid, long> _versions = new();
    private readonly object _loginAlertLock = new();

    public MemorySessionStateCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private static string GetCacheKey(Guid userId) => $"auth:session:{userId}";

    public SessionCacheEntry? Get(Guid userId)
    {
        return _cache.TryGetValue(GetCacheKey(userId), out SessionCacheEntry? entry) ? entry : null;
    }

    public void Set(Guid userId, SessionCacheEntry entry)
    {
        _cache.Set(GetCacheKey(userId), entry, DefaultTtl);
    }

    public void AddOrUpdateSession(Guid userId, Guid sessionId, DateTime lastActivityAt)
    {
        var existing = Get(userId);
        if (existing == null)
        {
            return;
        }

        var updated = existing.ActiveSessions != null
            ? new Dictionary<Guid, DateTime>(existing.ActiveSessions)
            : new Dictionary<Guid, DateTime>();

        updated[sessionId] = lastActivityAt;

        Set(userId, existing with
        {
            LastActivityAt = lastActivityAt,
            ActiveSessionId = existing.ActiveSessionId ?? sessionId,
            ActiveSessions = updated
        });
    }

    public void RemoveSession(Guid userId, Guid sessionId)
    {
        var existing = Get(userId);
        if (existing == null)
        {
            return;
        }

        var updated = existing.ActiveSessions != null
            ? new Dictionary<Guid, DateTime>(existing.ActiveSessions)
            : new Dictionary<Guid, DateTime>();

        updated.Remove(sessionId);

        Guid? nextActiveSessionId = existing.ActiveSessionId == sessionId
            ? (updated.Count > 0 ? updated.Keys.First() : null)
            : existing.ActiveSessionId;

        DateTime? nextLastActivity = updated.Count > 0
            ? updated.Values.Max()
            : (existing.ActiveSessions != null ? null : existing.LastActivityAt);

        Set(userId, existing with
        {
            ActiveSessionId = nextActiveSessionId,
            LastActivityAt = nextLastActivity,
            ActiveSessions = updated
        });
    }

    public void Invalidate(Guid userId)
    {
        _cache.Remove(GetCacheKey(userId));
    }

    public long GetSessionsVersion(Guid userId)
    {
        return _versions.GetOrAdd(userId, 1L);
    }

    public long BumpSessionsVersion(Guid userId)
    {
        return _versions.AddOrUpdate(userId, 2L, (_, current) => current + 1L);
    }

    private static string GetLoginAlertsKey(Guid userId) => $"auth:login-alerts:{userId}";

    public void RecordLoginAlert(Guid userId, LoginAlertEvent alert)
    {
        // Logins are rare, so one lock keeps the read-modify-write of the per-user list simple and safe
        lock (_loginAlertLock)
        {
            var cutoff = DateTime.UtcNow - LoginAlertTtl;
            var existing = _cache.TryGetValue(GetLoginAlertsKey(userId), out LoginAlertEvent[]? current) && current != null
                ? current
                : Array.Empty<LoginAlertEvent>();

            // Newest first, expired entries dropped, bounded length
            var updated = new[] { alert }
                .Concat(existing.Where(a => a.NotificationId != alert.NotificationId && a.CreatedAtUtc >= cutoff))
                .Take(MaxLoginAlertsPerUser)
                .ToArray();

            _cache.Set(GetLoginAlertsKey(userId), updated, LoginAlertTtl);
        }
    }

    public LoginAlertEvent? GetLatestOtherSessionLoginAlert(Guid userId, Guid currentSessionId, Guid? lastSeenNotificationId)
    {
        if (!_cache.TryGetValue(GetLoginAlertsKey(userId), out LoginAlertEvent[]? alerts) || alerts == null || alerts.Length == 0)
            return null;

        // Newest first (at most MaxLoginAlertsPerUser entries). Reaching the caller's own sign-in or the last
        // alert it saw means every older one is already known, so the scan stops there.
        var cutoff = DateTime.UtcNow - LoginAlertTtl;
        foreach (var alert in alerts)
        {
            if (alert.CreatedAtUtc < cutoff)
                return null;
            if (alert.SourceSessionId == currentSessionId || alert.NotificationId == lastSeenNotificationId)
                return null;
            if (alert.TargetSessionIds == null || alert.TargetSessionIds.Contains(currentSessionId))
                return alert;
        }

        return null;
    }
}
