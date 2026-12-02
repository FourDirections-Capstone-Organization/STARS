using System.Net;
using Backend.Data;
using Backend.Models;
using Backend.Modules.AuthenticationAndCredentials;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

public class MultiSessionModelAndParserTests
{
    [Theory]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0", "Edge on Windows", "Desktop", "Edge", "Windows")]
    [InlineData("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36", "Chrome on Windows", "Desktop", "Chrome", "Windows")]
    [InlineData("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", "Safari on macOS", "Desktop", "Safari", "macOS")]
    [InlineData("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0", "Firefox on macOS", "Desktop", "Firefox", "macOS")]
    [InlineData("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36", "Chrome on Android", "Mobile", "Chrome", "Android")]
    [InlineData("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", "Safari on iPhone", "Mobile", "Safari", "iOS")]
    [InlineData(null, "Unknown Device", "Desktop", "Unknown Browser", "Unknown OS")]
    [InlineData("", "Unknown Device", "Desktop", "Unknown Browser", "Unknown OS")]
    public void DeviceInfoParser_ParsesUserAgentAccurately(
        string? userAgent,
        string expectedName,
        string expectedType,
        string expectedBrowser,
        string expectedOs)
    {
        var parsed = DeviceInfoParser.Parse(userAgent);

        Assert.Equal(expectedName, parsed.DeviceName);
        Assert.Equal(expectedType, parsed.DeviceType);
        Assert.Equal(expectedBrowser, parsed.Browser);
        Assert.Equal(expectedOs, parsed.OperatingSystem);
    }

    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("::1")]
    [InlineData("10.0.0.15")]
    [InlineData("172.16.5.42")]
    [InlineData("192.168.1.100")]
    public async Task IpLocationResolver_PrivateAndLoopbackIps_ReturnLocalNetworkWithoutHttp(string ip)
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var httpFactory = new Mock<IHttpClientFactory>(MockBehavior.Strict);
        var resolver = new IpLocationResolver(cache, httpFactory.Object);

        var location = await resolver.ResolveLocationAsync(ip);

        Assert.Equal("Local Network", location);
        httpFactory.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task IpLocationResolver_ReverseProxyHeaders_TakePrecedenceWithoutHttp()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var httpFactory = new Mock<IHttpClientFactory>(MockBehavior.Strict);
        var resolver = new IpLocationResolver(cache, httpFactory.Object);

        var headers = new HeaderDictionary
        {
            ["X-Vercel-IP-City"] = "Manila",
            ["X-Vercel-IP-Country"] = "PH"
        };

        var location = await resolver.ResolveLocationAsync("203.0.113.10", headers);

        Assert.Equal("Manila, PH", location);
        httpFactory.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task IpLocationResolver_UsesMemoryCacheForPublicIp()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        cache.Set("geo:ip:203.0.113.42", "Makati, Metro Manila, Philippines", TimeSpan.FromHours(1));
        var httpFactory = new Mock<IHttpClientFactory>(MockBehavior.Strict);
        var resolver = new IpLocationResolver(cache, httpFactory.Object);

        var location = await resolver.ResolveLocationAsync("203.0.113.42");

        Assert.Equal("Makati, Metro Manila, Philippines", location);
        httpFactory.VerifyNoOtherCalls();
    }

    [Fact]
    public void DatabaseStartupDdl_ContainsMultiSessionTablesAndIndexes()
    {
        var ddl = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains("CREATE TABLE IF NOT EXISTS \"UserSessions\"", ddl);
        Assert.Contains("CREATE INDEX IF NOT EXISTS \"IX_UserSessions_UserId_RevokedAt\"", ddl);
        Assert.Contains("CREATE INDEX IF NOT EXISTS \"IX_UserSessions_RefreshTokenHash\"", ddl);
        Assert.Contains("CREATE TABLE IF NOT EXISTS \"LoginApprovalRequests\"", ddl);
        Assert.Contains("CREATE INDEX IF NOT EXISTS \"IX_LoginApprovalRequests_UserId_Status_ExpiresAt\"", ddl);
    }

    [Fact]
    public async Task AppDbContext_PersistsUserSessionAndLoginApprovalRequest()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"MultiSessionModelTest_{Guid.NewGuid()}")
            .Options;

        await using var db = new AppDbContext(options);
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-MS-001",
            Email = "ms001@example.com",
            FirstName = "Test",
            LastName = "User",
            PasswordHash = "hash"
        };
        db.Users.Add(user);

        var session = new UserSession
        {
            UserId = user.Id,
            RefreshTokenHash = "sha256-rt",
            RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
            DeviceName = "Chrome on Windows",
            DeviceType = "Desktop",
            Browser = "Chrome",
            OperatingSystem = "Windows",
            IpAddress = "127.0.0.1",
            Location = "Local Network"
        };
        db.UserSessions.Add(session);

        var approval = new LoginApprovalRequest
        {
            UserId = user.Id,
            ApprovalTokenHash = "sha256-at",
            Status = "Pending",
            DeviceName = "Safari on iPhone",
            DeviceType = "Mobile",
            Browser = "Safari",
            OperatingSystem = "iOS",
            IpAddress = "203.0.113.1",
            Location = "Manila, PH",
            ExpiresAt = DateTime.UtcNow.AddSeconds(120)
        };
        db.LoginApprovalRequests.Add(approval);

        await db.SaveChangesAsync();

        Assert.Equal(1, await db.UserSessions.CountAsync());
        Assert.Equal(1, await db.LoginApprovalRequests.CountAsync());
    }

    [Fact]
    public void MemorySessionStateCache_SupportsMultiSessionSnapshotAndVersioning()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemorySessionStateCache(memCache);
        var userId = Guid.NewGuid();
        var sid1 = Guid.NewGuid();
        var sid2 = Guid.NewGuid();
        var t1 = DateTime.UtcNow.AddMinutes(-2);
        var t2 = DateTime.UtcNow;

        Assert.Equal(1L, cache.GetSessionsVersion(userId));
        Assert.Equal(2L, cache.BumpSessionsVersion(userId));
        Assert.Equal(2L, cache.GetSessionsVersion(userId));

        cache.Set(userId, new SessionCacheEntry(
            IsActive: true,
            IsDeactivated: false,
            ActiveSessionId: sid1,
            LastActivityAt: t1,
            ActiveSessions: new Dictionary<Guid, DateTime> { [sid1] = t1 }));

        cache.AddOrUpdateSession(userId, sid2, t2);
        var afterAdd = cache.Get(userId);
        Assert.NotNull(afterAdd);
        Assert.NotNull(afterAdd!.ActiveSessions);
        Assert.Equal(2, afterAdd.ActiveSessions!.Count);
        Assert.True(afterAdd.ActiveSessions.ContainsKey(sid1));
        Assert.True(afterAdd.ActiveSessions.ContainsKey(sid2));

        cache.RemoveSession(userId, sid1);
        var afterRemove = cache.Get(userId);
        Assert.NotNull(afterRemove);
        Assert.Single(afterRemove!.ActiveSessions!);
        Assert.False(afterRemove.ActiveSessions!.ContainsKey(sid1));
        Assert.True(afterRemove.ActiveSessions.ContainsKey(sid2));
        Assert.Equal(sid2, afterRemove.ActiveSessionId);

        cache.Invalidate(userId);
        Assert.Null(cache.Get(userId));
    }

    [Fact]
    public void MemoryLoginApprovalCache_HandlesPendingListsAndRequestSnapshots()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryLoginApprovalCache(memCache);
        var userId = Guid.NewGuid();
        var req1 = Guid.NewGuid();
        var reqExpired = Guid.NewGuid();

        Assert.Null(cache.GetPendingForUser(userId));

        cache.AddPendingForUser(userId, new Backend.Models.DTOs.PendingLoginApprovalDTO
        {
            RequestId = reqExpired,
            DeviceName = "Old Device",
            ExpiresAt = DateTime.UtcNow.AddSeconds(-5)
        });
        cache.AddPendingForUser(userId, new Backend.Models.DTOs.PendingLoginApprovalDTO
        {
            RequestId = req1,
            DeviceName = "Chrome on Android",
            ExpiresAt = DateTime.UtcNow.AddSeconds(120)
        });

        var pending = cache.GetPendingForUser(userId);
        Assert.NotNull(pending);
        Assert.Single(pending!);
        Assert.Equal(req1, pending![0].RequestId);

        var snapshot = new LoginApprovalCacheSnapshot(req1, userId, "hash-1", "Pending", DateTime.UtcNow.AddSeconds(120));
        cache.SetRequestStatus(snapshot);
        Assert.Equal("Pending", cache.GetRequestStatus(req1)?.Status);

        cache.RemovePendingForUser(userId, req1);
        Assert.Empty(cache.GetPendingForUser(userId)!);

        cache.InvalidateRequestStatus(req1);
        Assert.Null(cache.GetRequestStatus(req1));
    }
}
