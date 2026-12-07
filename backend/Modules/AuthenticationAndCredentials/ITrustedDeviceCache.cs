using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Hot-path view of a trusted device, keyed by its public selector. Holds only the SHA-256 validator
/// hash, never the raw validator or cookie (SEC-06). <paramref name="IsRevoked"/> entries are negative
/// cache entries that let stale cookies be rejected without a PostgreSQL query.
/// <paramref name="PreviousValidatorHash"/> and <paramref name="PreviousValidatorExpiresAt"/> mirror the
/// rotation grace window of <see cref="Backend.Models.TrustedDevice"/> (hash only, never the validator).
/// </summary>
public sealed record TrustedDeviceCacheEntry(
    Guid DeviceId,
    Guid UserId,
    string Selector,
    string ValidatorHash,
    string Browser,
    string OperatingSystem,
    DateTime ExpiresAt,
    bool IsRevoked = false,
    string? PreviousValidatorHash = null,
    DateTime? PreviousValidatorExpiresAt = null);

/// <summary>
/// Lets /api/Auth/login reject revoked, expired or cross-user trusted-device cookies without touching
/// PostgreSQL. The database stays the source of truth: a cache miss falls back to it.
/// </summary>
public interface ITrustedDeviceCache
{
    /// <summary>Returns the cached entry for <paramref name="selector"/>, revoked entries included.</summary>
    bool TryGet(string selector, [NotNullWhen(true)] out TrustedDeviceCacheEntry? entry);

    /// <summary>Caches the entry until its absolute <see cref="TrustedDeviceCacheEntry.ExpiresAt"/>; already-expired entries are ignored.</summary>
    void Set(TrustedDeviceCacheEntry entry);

    /// <summary>
    /// Negative-caches <paramref name="selector"/> as revoked until the device would have expired, so the
    /// stale cookie never reaches PostgreSQL again. Without a cached entry or <paramref name="expiresAt"/>,
    /// the maximum trust duration is used.
    /// </summary>
    void MarkRevoked(string selector, Guid userId, DateTime? expiresAt = null);

    /// <summary>Drops every cached selector of the user; the next lookup re-reads the database.</summary>
    void InvalidateUser(Guid userId);
}

public sealed class MemoryTrustedDeviceCache : ITrustedDeviceCache
{
    private readonly IMemoryCache _cache;

    // UserId -> selectors cached for that user, for O(1) user-level invalidation.
    private readonly ConcurrentDictionary<Guid, ConcurrentDictionary<string, byte>> _selectorsByUser = new();

    public MemoryTrustedDeviceCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private static string GetKey(string selector) => $"auth:trusted-device:{selector}";

    public bool TryGet(string selector, [NotNullWhen(true)] out TrustedDeviceCacheEntry? entry)
    {
        if (!string.IsNullOrEmpty(selector)
            && _cache.TryGetValue(GetKey(selector), out TrustedDeviceCacheEntry? cached)
            && cached is not null)
        {
            entry = cached;
            return true;
        }

        entry = null;
        return false;
    }

    public void Set(TrustedDeviceCacheEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);

        if (string.IsNullOrEmpty(entry.Selector))
            return;

        var expiresAtUtc = DateTime.SpecifyKind(entry.ExpiresAt, DateTimeKind.Utc);
        if (expiresAtUtc <= DateTime.UtcNow)
            return;

        var key = GetKey(entry.Selector);
        var options = new MemoryCacheEntryOptions
        {
            AbsoluteExpiration = new DateTimeOffset(expiresAtUtc)
        };
        options.RegisterPostEvictionCallback(OnEvicted, entry);

        _selectorsByUser.GetOrAdd(entry.UserId, _ => new ConcurrentDictionary<string, byte>())[entry.Selector] = 0;
        _cache.Set(key, entry, options);
    }

    public void MarkRevoked(string selector, Guid userId, DateTime? expiresAt = null)
    {
        if (string.IsNullOrEmpty(selector))
            return;

        if (TryGet(selector, out var existing) && existing.UserId == userId)
        {
            Set(existing with { IsRevoked = true });
            return;
        }

        Set(new TrustedDeviceCacheEntry(
            Guid.Empty,
            userId,
            selector,
            string.Empty,
            string.Empty,
            string.Empty,
            expiresAt ?? DateTime.UtcNow.AddDays(TrustedDeviceSettings.MaxTrustDurationDays),
            IsRevoked: true));
    }

    public void InvalidateUser(Guid userId)
    {
        if (!_selectorsByUser.TryRemove(userId, out var selectors))
            return;

        foreach (var selector in selectors.Keys)
        {
            _cache.Remove(GetKey(selector));
        }
    }

    /// <summary>Keeps the per-user index in step with expirations and removals (a replaced entry stays indexed).</summary>
    private void OnEvicted(object key, object? value, EvictionReason reason, object? state)
    {
        if (reason == EvictionReason.Replaced || state is not TrustedDeviceCacheEntry entry)
            return;

        // A newer entry may already sit under the same key (evictions are reported asynchronously).
        if (_cache.TryGetValue(key, out _))
            return;

        // The per-user set itself is kept even when empty: removing it could race with a concurrent Set
        // and drop a live selector from the index. It is bounded by the number of users who trusted a device.
        if (_selectorsByUser.TryGetValue(entry.UserId, out var selectors))
        {
            selectors.TryRemove(entry.Selector, out _);
        }
    }
}
