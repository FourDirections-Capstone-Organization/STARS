using Backend.Controllers;
using Backend.Models;
using Backend.Modules.AuthenticationAndCredentials;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;

namespace Backend.Tests.AuthenticationAndCredentials;

public class ConcurrentSessionSecurityTests
{
    [Fact]
    public void UserModel_HasNullableActiveSessionId()
    {
        var user = new User();
        Assert.Null(user.ActiveSessionId);

        var sessionId = Guid.NewGuid();
        user.ActiveSessionId = sessionId;
        Assert.Equal(sessionId, user.ActiveSessionId);
    }

    [Fact]
    public void MemorySessionStateCache_SetGetInvalidate_WorksCorrectly()
    {
        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var sessionCache = new MemorySessionStateCache(memoryCache);
        var userId = Guid.NewGuid();
        var sessionId = Guid.NewGuid();
        var now = DateTime.UtcNow;

        Assert.Null(sessionCache.Get(userId));

        var entry = new SessionCacheEntry(true, false, sessionId, now);
        sessionCache.Set(userId, entry);

        var cached = sessionCache.Get(userId);
        Assert.NotNull(cached);
        Assert.True(cached.IsActive);
        Assert.False(cached.IsDeactivated);
        Assert.Equal(sessionId, cached.ActiveSessionId);
        Assert.Equal(now, cached.LastActivityAt);

        sessionCache.Invalidate(userId);
        Assert.Null(sessionCache.Get(userId));
    }

    [Fact]
    public void AuthController_Ping_ReturnsNoContent()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var controller = new AuthController(null!, config);
        var result = controller.Ping();
        Assert.IsType<NoContentResult>(result);
    }
}
