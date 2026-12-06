using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Hot-path view of an MFA challenge. Holds only hashes and timestamps, never the OTP or token.
/// </summary>
public sealed record MfaChallengeCacheSnapshot(
    Guid ChallengeId,
    Guid UserId,
    string ChallengeTokenHash,
    string Status,
    DateTime ExpiresAt,
    DateTime ResendAvailableAt,
    int ResendCount);

/// <summary>
/// Lets /mfa/verify, /mfa/resend and /mfa/cancel reject expired, consumed or bad-token requests
/// without touching PostgreSQL. The database stays the source of truth: a cache miss falls back to it.
/// </summary>
public interface IMfaChallengeCache
{
    MfaChallengeCacheSnapshot? Get(Guid challengeId);
    void Set(MfaChallengeCacheSnapshot snapshot);
    void Invalidate(Guid challengeId);
}

public sealed class MemoryMfaChallengeCache : IMfaChallengeCache
{
    private static readonly TimeSpan MaxTtl = TimeSpan.FromSeconds(MfaSettings.MaxOtpLifetimeSeconds);
    private static readonly TimeSpan TerminalStateTtl = TimeSpan.FromSeconds(300);
    private static readonly TimeSpan MinTtl = TimeSpan.FromSeconds(10);
    private readonly IMemoryCache _cache;

    public MemoryMfaChallengeCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private static string GetKey(Guid challengeId) => $"auth:mfa-challenge:{challengeId}";

    public MfaChallengeCacheSnapshot? Get(Guid challengeId)
    {
        return _cache.TryGetValue(GetKey(challengeId), out MfaChallengeCacheSnapshot? snapshot)
            ? snapshot
            : null;
    }

    public void Set(MfaChallengeCacheSnapshot snapshot)
    {
        // Pending challenges live until shortly after expiry; terminal states are kept long enough
        // to reject replays and late clicks cheaply.
        TimeSpan ttl;
        if (snapshot.Status == Backend.Models.MfaChallengeStatus.Pending)
        {
            ttl = snapshot.ExpiresAt - DateTime.UtcNow + TimeSpan.FromSeconds(15);
            if (ttl > MaxTtl) ttl = MaxTtl;
        }
        else
        {
            ttl = TerminalStateTtl;
        }

        if (ttl < MinTtl) ttl = MinTtl;

        _cache.Set(GetKey(snapshot.ChallengeId), snapshot, ttl);
    }

    public void Invalidate(Guid challengeId)
    {
        _cache.Remove(GetKey(challengeId));
    }
}
