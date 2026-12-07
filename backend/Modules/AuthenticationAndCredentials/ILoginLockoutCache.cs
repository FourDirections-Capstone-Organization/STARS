using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using Backend.Models;
using Backend.Modules.Utilities;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>Hot-path view of an active login lockout. Holds no credentials.</summary>
public sealed record LoginLockoutCacheEntry(Guid UserId, DateTime LockoutEndUtc, int LockoutTier);

/// <summary>
/// Lets /api/Auth/login reject attempts against a temporarily locked account without a PostgreSQL
/// query or PBKDF2 hashing. The database stays the source of truth: a cache miss falls back to it.
/// </summary>
public interface ILoginLockoutCache
{
    /// <summary>Looks up an active lockout by employee number, email or username (case-insensitive).</summary>
    bool TryGet(string identifier, [NotNullWhen(true)] out LoginLockoutCacheEntry? entry);

    /// <summary>Caches the lockout under every identifier of <paramref name="user"/> until <paramref name="lockoutEndUtc"/>.</summary>
    void Set(User user, DateTime lockoutEndUtc, int lockoutTier);

    /// <summary>
    /// Counts one blocked attempt in the user's current lockout window. Returns true exactly once per
    /// window, when the count reaches <paramref name="threshold"/>, so persistent retries are audited
    /// without writing to the database on every request.
    /// </summary>
    bool RecordBlockedAttemptAndShouldLogPersistentRetry(Guid userId, int threshold = 3);

    /// <summary>Removes every cached identifier and the blocked-attempt counter of the user.</summary>
    void Invalidate(Guid userId);
}

public sealed class MemoryLoginLockoutCache : ILoginLockoutCache
{
    private readonly IMemoryCache _cache;
    private readonly ConcurrentDictionary<Guid, LockoutWindow> _windows = new();

    public MemoryLoginLockoutCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private sealed class LockoutWindow(string[] keys, DateTime lockoutEndUtc)
    {
        public string[] Keys { get; } = keys;
        public DateTime LockoutEndUtc { get; } = lockoutEndUtc;
        public int BlockedAttempts;
    }

    private static string GetKey(string normalizedIdentifier) => $"auth:login-lockout:{normalizedIdentifier}";

    /// <summary>Mirrors AuthService.FindUserByIdentifier: trimmed, lower-case, plus the auto-corrected email variant.</summary>
    private static IEnumerable<string> GetNormalizedIdentifiers(string? identifier)
    {
        if (string.IsNullOrWhiteSpace(identifier))
            yield break;

        var normalized = identifier.Trim().ToLowerInvariant();
        yield return normalized;

        if (normalized.Contains('@'))
        {
            var corrected = EmailHelper.AutoCorrectEmail(normalized).ToLowerInvariant();
            if (corrected.Length > 0 && corrected != normalized)
                yield return corrected;
        }
    }

    public bool TryGet(string identifier, [NotNullWhen(true)] out LoginLockoutCacheEntry? entry)
    {
        var now = DateTime.UtcNow;
        foreach (var normalized in GetNormalizedIdentifiers(identifier))
        {
            if (_cache.TryGetValue(GetKey(normalized), out LoginLockoutCacheEntry? cached)
                && cached is not null
                && cached.LockoutEndUtc > now)
            {
                entry = cached;
                return true;
            }
        }

        entry = null;
        return false;
    }

    public void Set(User user, DateTime lockoutEndUtc, int lockoutTier)
    {
        ArgumentNullException.ThrowIfNull(user);

        var now = DateTime.UtcNow;
        if (lockoutEndUtc <= now)
            return;

        PruneExpiredWindows(now);

        var keys = GetNormalizedIdentifiers(user.EmployeeNumber)
            .Concat(GetNormalizedIdentifiers(user.Email))
            .Concat(GetNormalizedIdentifiers(user.Username))
            .Distinct()
            .Select(GetKey)
            .ToArray();

        var entry = new LoginLockoutCacheEntry(user.Id, lockoutEndUtc, lockoutTier);
        var expiration = new DateTimeOffset(DateTime.SpecifyKind(lockoutEndUtc, DateTimeKind.Utc));
        foreach (var key in keys)
        {
            _cache.Set(key, entry, expiration);
        }

        // Re-warming the same lockout from the database keeps its blocked-attempt count; a new lockout
        // window starts from zero. Keys from a previous identifier set are dropped.
        _windows.AddOrUpdate(
            user.Id,
            _ => new LockoutWindow(keys, lockoutEndUtc),
            (_, existing) =>
            {
                foreach (var staleKey in existing.Keys.Except(keys))
                {
                    _cache.Remove(staleKey);
                }

                return existing.LockoutEndUtc == lockoutEndUtc && existing.Keys.SequenceEqual(keys)
                    ? existing
                    : new LockoutWindow(keys, lockoutEndUtc)
                    {
                        BlockedAttempts = existing.LockoutEndUtc == lockoutEndUtc ? existing.BlockedAttempts : 0
                    };
            });
    }

    public bool RecordBlockedAttemptAndShouldLogPersistentRetry(Guid userId, int threshold = 3)
    {
        if (!_windows.TryGetValue(userId, out var window) || window.LockoutEndUtc <= DateTime.UtcNow)
            return false;

        var effectiveThreshold = Math.Max(1, threshold);
        return Interlocked.Increment(ref window.BlockedAttempts) == effectiveThreshold;
    }

    public void Invalidate(Guid userId)
    {
        if (!_windows.TryRemove(userId, out var window))
            return;

        foreach (var key in window.Keys)
        {
            _cache.Remove(key);
        }
    }

    /// <summary>Bounded by the number of currently locked users, so a linear scan on Set is cheap.</summary>
    private void PruneExpiredWindows(DateTime now)
    {
        foreach (var (userId, window) in _windows)
        {
            if (window.LockoutEndUtc <= now)
            {
                _windows.TryRemove(new KeyValuePair<Guid, LockoutWindow>(userId, window));
            }
        }
    }
}
