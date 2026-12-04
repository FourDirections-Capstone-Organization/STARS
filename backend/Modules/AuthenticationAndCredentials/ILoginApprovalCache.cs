using Backend.Models.DTOs;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

public sealed record LoginApprovalCacheSnapshot(
    Guid RequestId,
    Guid UserId,
    string ApprovalTokenHash,
    string Status,
    DateTime ExpiresAt);

public interface ILoginApprovalCache
{
    IReadOnlyList<PendingLoginApprovalDTO>? GetPendingForUser(Guid userId);
    void SetPendingForUser(Guid userId, IReadOnlyList<PendingLoginApprovalDTO> pending);
    void AddPendingForUser(Guid userId, PendingLoginApprovalDTO item);
    void RemovePendingForUser(Guid userId, Guid requestId);
    void InvalidatePendingForUser(Guid userId);

    LoginApprovalCacheSnapshot? GetRequestStatus(Guid requestId);
    void SetRequestStatus(LoginApprovalCacheSnapshot snapshot);
    void InvalidateRequestStatus(Guid requestId);

    DateTime CacheStartedAtUtc { get; }
    void RecordApproverPoll(Guid userId, Guid sessionId, DateTime utcNow);
    DateTime? GetLastApproverPollUtc(Guid sessionId);
}

/// <summary>
/// IMemoryCache-backed login approval cache (120s TTL) so idle Device 1 & Device 2 polling hits 0 DB queries.
/// </summary>
public sealed class MemoryLoginApprovalCache : ILoginApprovalCache
{
    private static readonly TimeSpan DefaultTtl = TimeSpan.FromSeconds(120);
    private static readonly TimeSpan ApproverPollSlidingTtl = TimeSpan.FromMinutes(15);
    private readonly IMemoryCache _cache;

    public DateTime CacheStartedAtUtc { get; } = DateTime.UtcNow;

    public MemoryLoginApprovalCache(IMemoryCache cache)
    {
        _cache = cache;
    }

    private static string GetUserPendingKey(Guid userId) => $"auth:pending-approvals:{userId}";
    private static string GetRequestKey(Guid requestId) => $"auth:approval-req:{requestId}";
    private static string GetApproverPollKey(Guid sessionId) => $"auth:approver-poll:{sessionId}";

    public IReadOnlyList<PendingLoginApprovalDTO>? GetPendingForUser(Guid userId)
    {
        if (!_cache.TryGetValue(GetUserPendingKey(userId), out IReadOnlyList<PendingLoginApprovalDTO>? items) || items == null)
        {
            return null;
        }

        var now = DateTime.UtcNow;
        var active = items.Where(i => i.ExpiresAt > now).ToList();
        if (active.Count != items.Count)
        {
            SetPendingForUser(userId, active);
        }

        foreach (var item in active)
        {
            item.RemainingSeconds = (int)Math.Max(0, Math.Ceiling((item.ExpiresAt - now).TotalSeconds));
        }

        return active;
    }

    public void SetPendingForUser(Guid userId, IReadOnlyList<PendingLoginApprovalDTO> pending)
    {
        _cache.Set(GetUserPendingKey(userId), pending, DefaultTtl);
    }

    public void AddPendingForUser(Guid userId, PendingLoginApprovalDTO item)
    {
        var existing = GetPendingForUser(userId);
        var list = existing != null
            ? existing.Where(x => x.RequestId != item.RequestId).ToList()
            : new List<PendingLoginApprovalDTO>();

        list.Insert(0, item);
        SetPendingForUser(userId, list);
    }

    public void RemovePendingForUser(Guid userId, Guid requestId)
    {
        var existing = GetPendingForUser(userId);
        if (existing == null)
        {
            return;
        }

        var filtered = existing.Where(x => x.RequestId != requestId).ToList();
        SetPendingForUser(userId, filtered);
    }

    public void InvalidatePendingForUser(Guid userId)
    {
        _cache.Remove(GetUserPendingKey(userId));
    }

    public LoginApprovalCacheSnapshot? GetRequestStatus(Guid requestId)
    {
        return _cache.TryGetValue(GetRequestKey(requestId), out LoginApprovalCacheSnapshot? snapshot)
            ? snapshot
            : null;
    }

    public void SetRequestStatus(LoginApprovalCacheSnapshot snapshot)
    {
        var ttl = snapshot.ExpiresAt > DateTime.UtcNow
            ? snapshot.ExpiresAt - DateTime.UtcNow + TimeSpan.FromSeconds(15)
            : DefaultTtl;
        if (ttl > DefaultTtl) ttl = DefaultTtl;
        if (ttl < TimeSpan.FromSeconds(10)) ttl = TimeSpan.FromSeconds(10);

        _cache.Set(GetRequestKey(snapshot.RequestId), snapshot, ttl);
    }

    public void InvalidateRequestStatus(Guid requestId)
    {
        _cache.Remove(GetRequestKey(requestId));
    }

    public void RecordApproverPoll(Guid userId, Guid sessionId, DateTime utcNow)
    {
        if (sessionId == Guid.Empty)
        {
            return;
        }

        _cache.Set(
            GetApproverPollKey(sessionId),
            utcNow,
            new MemoryCacheEntryOptions
            {
                SlidingExpiration = ApproverPollSlidingTtl
            });
    }

    public DateTime? GetLastApproverPollUtc(Guid sessionId)
    {
        if (sessionId == Guid.Empty)
        {
            return null;
        }

        return _cache.TryGetValue(GetApproverPollKey(sessionId), out DateTime lastPolledAtUtc)
            ? lastPolledAtUtc
            : null;
    }
}
