using System.Diagnostics.CodeAnalysis;
using Backend.Models.DTOs;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Short-lived cache of /api/Auth/discover-systems results so a user typing or re-focusing the login field does not
/// repeat the database lookup and the DMS/FOMS checks. Keyed by the normalized identifier.
/// </summary>
public interface ISystemDiscoveryCache
{
    bool TryGet(string identifier, [NotNullWhen(true)] out DiscoverSystemsResponseDTO? response);

    void Set(string identifier, DiscoverSystemsResponseDTO response);

    /// <summary>Removes the entries of every given identifier (Employee ID, username, email); blanks are ignored.</summary>
    void Invalidate(params string?[] identifiers);

    /// <summary>Employee IDs and usernames upper-case, emails lower-case; empty for blank input.</summary>
    static string Normalize(string? identifier)
    {
        if (string.IsNullOrWhiteSpace(identifier))
            return string.Empty;

        var trimmed = identifier.Trim();
        return trimmed.Contains('@') ? trimmed.ToLowerInvariant() : trimmed.ToUpperInvariant();
    }
}

public sealed class MemorySystemDiscoveryCache : ISystemDiscoveryCache
{
    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(30);

    private readonly IMemoryCache _cache;

    public MemorySystemDiscoveryCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private static string GetKey(string normalized) => $"auth:system-discovery:{normalized}";

    public bool TryGet(string identifier, [NotNullWhen(true)] out DiscoverSystemsResponseDTO? response)
    {
        response = null;
        var normalized = ISystemDiscoveryCache.Normalize(identifier);
        return normalized.Length > 0
            && _cache.TryGetValue(GetKey(normalized), out response)
            && response is not null;
    }

    public void Set(string identifier, DiscoverSystemsResponseDTO response)
    {
        var normalized = ISystemDiscoveryCache.Normalize(identifier);
        if (normalized.Length == 0)
            return;

        _cache.Set(GetKey(normalized), response, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = Ttl
        });
    }

    public void Invalidate(params string?[] identifiers)
    {
        foreach (var identifier in identifiers)
        {
            var normalized = ISystemDiscoveryCache.Normalize(identifier);
            if (normalized.Length > 0)
                _cache.Remove(GetKey(normalized));
        }
    }
}
