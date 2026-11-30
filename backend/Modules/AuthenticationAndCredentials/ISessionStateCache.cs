using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

public sealed record SessionCacheEntry(
    bool IsActive,
    bool IsDeactivated,
    Guid? ActiveSessionId,
    DateTime? LastActivityAt);

public interface ISessionStateCache
{
    SessionCacheEntry? Get(Guid userId);
    void Set(Guid userId, SessionCacheEntry entry);
    void Invalidate(Guid userId);
}

public sealed class MemorySessionStateCache : ISessionStateCache
{
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromSeconds(60);
    private readonly IMemoryCache _cache;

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

    public void Invalidate(Guid userId)
    {
        _cache.Remove(GetCacheKey(userId));
    }
}
