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

public interface ISessionStateCache
{
    SessionCacheEntry? Get(Guid userId);
    void Set(Guid userId, SessionCacheEntry entry);
    void AddOrUpdateSession(Guid userId, Guid sessionId, DateTime lastActivityAt);
    void RemoveSession(Guid userId, Guid sessionId);
    void Invalidate(Guid userId);
    long GetSessionsVersion(Guid userId);
    long BumpSessionsVersion(Guid userId);
}

public sealed class MemorySessionStateCache : ISessionStateCache
{
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromSeconds(60);
    private readonly IMemoryCache _cache;
    private readonly ConcurrentDictionary<Guid, long> _versions = new();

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
}
