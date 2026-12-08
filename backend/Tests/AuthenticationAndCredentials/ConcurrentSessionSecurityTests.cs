using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text.Json;
using Backend.Controllers;
using Backend.Data;
using Backend.Middleware;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.TaskManagement;
using Backend.Modules.Email;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;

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
    public void AuthController_Ping_ReturnsNoContentWithNoStoreHeaders()
    {
        var controller = new AuthController(null!, CreateConfig())
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

        var result = controller.Ping();

        Assert.IsType<NoContentResult>(result);
        var headers = controller.HttpContext.Response.Headers;
        Assert.Equal("no-store, private", headers.CacheControl.ToString());
        Assert.Equal("no-cache", headers.Pragma.ToString());
    }

    [Fact]
    public async System.Threading.Tasks.Task LoginAsync_ConcurrentLogin_CreatesSeparateSessionWithoutKickingDevice1()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        await using var db = new AppDbContext(options);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-CONC-001",
            Username = "concuser",
            Email = "conc@example.com",
            FirstName = "Conc",
            LastName = "User",
            Role = default,
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, "Password123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var jwtSettings = Options.Create(new JwtSettings
        {
            SecretKey = "super-secret-key-for-testing-concurrent-sessions-123456",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 15,
            RefreshTokenExpirationInDays = 7
        });

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var sessionCache = new MemorySessionStateCache(memoryCache);
        var auditMock = new Mock<IAuditLogService>();
        var emailMock = new Mock<IEmailService>();
        var emailQueue = new CapturingEmailQueue();

        var authService = new AuthService(
            db,
            jwtSettings,
            emailMock.Object,
            auditMock.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache,
            emailQueue: emailQueue);

        // 1. PC Login (Device 1) -> creates active UserSession immediately
        var pcLogin = await authService.LoginAndVerifyAsync(
            emailQueue,
            new LoginDTO { Identifier = "concuser", Password = "Password123!" },
            "10.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        Assert.True(pcLogin.IsSuccess);
        Assert.False(string.IsNullOrEmpty(pcLogin.Data!.AccessToken));
        var pcSessionId = pcLogin.Data.SessionId;
        Assert.NotNull(pcSessionId);

        var handler = new JwtSecurityTokenHandler();
        var pcJwt = handler.ReadJwtToken(pcLogin.Data.AccessToken);
        var pcSidClaim = pcJwt.Claims.FirstOrDefault(c => c.Type == JwtRegisteredClaimNames.Sid)?.Value;
        Assert.Equal(pcSessionId.Value.ToString(), pcSidClaim);

        // 2. Mobile Login (Device 2) -> gets its own session, does NOT kick Device 1
        var mobileLogin = await authService.LoginAndVerifyAsync(
            emailQueue,
            new LoginDTO { Identifier = "concuser", Password = "Password123!" },
            "10.0.0.2",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");
        Assert.True(mobileLogin.IsSuccess);
        Assert.False(string.IsNullOrEmpty(mobileLogin.Data!.AccessToken));
        var mobileSessionId = mobileLogin.Data.SessionId;
        Assert.NotNull(mobileSessionId);
        Assert.NotEqual(pcSessionId, mobileSessionId);

        // 3. Device 1's refresh token is STILL valid
        var pcRefresh = await authService.RefreshTokenAsync(pcLogin.Data.RefreshToken);
        Assert.True(pcRefresh.IsSuccess);

        // 4. Both sessions are active concurrently
        var sessionsList = await authService.GetSessionsAsync(user.Id, pcSessionId);
        Assert.True(sessionsList.IsSuccess);
        Assert.Equal(2, sessionsList.Data!.Sessions.Count(s => s.Status == "Logged In"));

        // 5. Single-session logout revokes only PC session while Mobile stays active
        var logoutPc = await authService.LogoutAsync(user.Id, pcSessionId);
        Assert.True(logoutPc.IsSuccess);
        Assert.False(sessionCache.Get(user.Id)?.ActiveSessions?.ContainsKey(pcSessionId.Value) ?? false);
        var mobileRefreshAfterPcLogout = await authService.RefreshTokenAsync(mobileLogin.Data.RefreshToken);
        Assert.True(mobileRefreshAfterPcLogout.IsSuccess);

        // 6. Full logout (or revoking last session) clears ActiveSessionId and invalidates cache
        var logoutAll = await authService.LogoutAsync(user.Id);
        Assert.True(logoutAll.IsSuccess);
        Assert.Null(user.ActiveSessionId);
        Assert.Null(sessionCache.Get(user.Id));
    }

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_LegacyFallback_NeverSupersedesOtherDeviceSid()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        await using var db = new AppDbContext(options);

        var userId = Guid.NewGuid();
        var pcSid = Guid.NewGuid();
        var mobileSid = Guid.NewGuid();

        db.Users.Add(new User
        {
            Id = userId,
            EmployeeNumber = "EMP-MW-001",
            Username = "mwuser",
            Email = "mw@example.com",
            FirstName = "MW",
            LastName = "User",
            IsActive = true,
            IsDeactivated = false,
            ActiveSessionId = mobileSid,
            LastActivityAt = DateTime.UtcNow
        });
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var sessionCache = new MemorySessionStateCache(memoryCache);
        var services = new ServiceCollection()
            .AddSingleton<ISessionStateCache>(sessionCache)
            .BuildServiceProvider();

        var nextCalled = false;
        var middleware = new SessionTimeoutMiddleware(
            _ => { nextCalled = true; return System.Threading.Tasks.Task.CompletedTask; },
            new SessionSettings { InactivityTimeoutInMinutes = 30 });

        // 1. Another device's sid -> allowed (signing in elsewhere never supersedes this session)
        var pcContext = new DefaultHttpContext
        {
            RequestServices = services,
            Response = { Body = new MemoryStream() }
        };
        pcContext.Request.Path = "/api/tasks";
        pcContext.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
            new Claim(JwtRegisteredClaimNames.Sid, pcSid.ToString())
        }, "TestAuth"));

        await middleware.InvokeAsync(pcContext, db);
        Assert.True(nextCalled);
        Assert.NotEqual(401, pcContext.Response.StatusCode);
        nextCalled = false;

        // 2. Mobile token with current sid -> 200 OK (and hits cache)
        var mobileContext = new DefaultHttpContext
        {
            RequestServices = services
        };
        mobileContext.Request.Path = "/api/tasks";
        mobileContext.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
            new Claim(JwtRegisteredClaimNames.Sid, mobileSid.ToString())
        }, "TestAuth"));

        await middleware.InvokeAsync(mobileContext, db);
        Assert.True(nextCalled);
        Assert.NotNull(sessionCache.Get(userId));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Session revocation auto-logout: SESSION_REVOKED contract, passive liveness, rate-limit partition
    // ─────────────────────────────────────────────────────────────────────────

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_LastActiveSessionRevoked_ReturnsSessionRevoked()
    {
        // EC-06: once the only session is revoked, the user has LastActivityAt == null and no active
        // UserSessions. The sid check must still win so the device gets SESSION_REVOKED (countdown modal).
        await using var db = CreateDb();
        var userId = Guid.NewGuid();
        var revokedSid = Guid.NewGuid();
        db.Users.Add(CreateUser(userId, lastActivityAt: null));
        db.UserSessions.Add(new UserSession
        {
            Id = revokedSid,
            UserId = userId,
            RefreshTokenHash = "hash",
            RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
            LastActivityAt = DateTime.UtcNow,
            RevokedAt = DateTime.UtcNow,
            RevokedReason = "UserRevoked"
        });
        await db.SaveChangesAsync();

        var (middleware, nextCalls) = CreateMiddleware();
        var context = CreateHttpContext(CreateServices(new MemorySessionStateCache(new MemoryCache(new MemoryCacheOptions()))), userId, revokedSid);

        await middleware.InvokeAsync(context, db);

        Assert.Equal(401, context.Response.StatusCode);
        Assert.Equal("SESSION_REVOKED", ReadResponseCode(context));
        Assert.Equal(0, nextCalls());
    }

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_LegacyTokenWithoutSid_LoggedOut_ReturnsSessionTerminated()
    {
        // EC-07: legacy users without sid / UserSessions keep the SEC-08 SESSION_TERMINATED rejection.
        await using var db = CreateDb();
        var userId = Guid.NewGuid();
        db.Users.Add(CreateUser(userId, lastActivityAt: null));
        await db.SaveChangesAsync();

        var (middleware, nextCalls) = CreateMiddleware();
        var context = CreateHttpContext(CreateServices(new MemorySessionStateCache(new MemoryCache(new MemoryCacheOptions()))), userId, sid: null);

        await middleware.InvokeAsync(context, db);

        Assert.Equal(401, context.Response.StatusCode);
        Assert.Equal("SESSION_TERMINATED", ReadResponseCode(context));
        Assert.Equal(0, nextCalls());
        Assert.Null((await db.Users.FindAsync(userId))!.LastActivityAt);
    }

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_PassivePoll_DoesNotExtendActivity_ButRejectsRevokedSession()
    {
        // EC-08: X-Passive-Poll never moves LastActivityAt (SEC-08 inactivity timer stays accurate),
        // while a revoked sid is still rejected immediately.
        await using var db = CreateDb();
        var userId = Guid.NewGuid();
        var sid = Guid.NewGuid();
        var staleActivity = DateTime.UtcNow.AddMinutes(-5);
        db.Users.Add(CreateUser(userId, lastActivityAt: staleActivity));
        db.UserSessions.Add(new UserSession
        {
            Id = sid,
            UserId = userId,
            RefreshTokenHash = "hash",
            RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
            LastActivityAt = staleActivity
        });
        await db.SaveChangesAsync();

        var sessionCache = new MemorySessionStateCache(new MemoryCache(new MemoryCacheOptions()));
        var services = CreateServices(sessionCache);
        var (middleware, nextCalls) = CreateMiddleware();

        var passive = CreateHttpContext(services, userId, sid, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(passive, db);

        Assert.Equal(1, nextCalls());
        Assert.NotEqual(401, passive.Response.StatusCode);
        Assert.Equal(staleActivity, (await db.UserSessions.FindAsync(sid))!.LastActivityAt);
        Assert.Equal(staleActivity, (await db.Users.FindAsync(userId))!.LastActivityAt);
        Assert.Equal(staleActivity, sessionCache.Get(userId)!.ActiveSessions![sid]);

        // A real (non-passive) request does extend the activity timestamp
        var active = CreateHttpContext(services, userId, sid, path: "/api/tasks");
        await middleware.InvokeAsync(active, db);
        Assert.Equal(2, nextCalls());
        Assert.True((await db.UserSessions.FindAsync(sid))!.LastActivityAt > staleActivity);

        // Revocation (as AuthService does it) is seen by the very next passive poll
        sessionCache.RemoveSession(userId, sid);
        var afterRevoke = CreateHttpContext(services, userId, sid, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(afterRevoke, db);

        Assert.Equal(401, afterRevoke.Response.StatusCode);
        Assert.Equal("SESSION_REVOKED", ReadResponseCode(afterRevoke));
        Assert.Equal(2, nextCalls());
    }

    [Fact]
    public async System.Threading.Tasks.Task RevokeSession_FromOtherDevice_RevokedDeviceGetsSessionRevoked_OnPingAndRefresh()
    {
        // EC-01 / EC-05 end to end: Device A revokes Device B. B's next passive ping and its refresh-token
        // call both return 401 SESSION_REVOKED; A is unaffected.
        await using var db = CreateDb();
        var (authService, sessionCache, emailQueue, user) = await CreateAuthServiceWithUserAsync(db);

        var deviceA = await LoginAsync(authService, emailQueue, "10.0.0.1", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        var deviceB = await LoginAsync(authService, emailQueue, "10.0.0.2", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");

        var revoke = await authService.RevokeSessionAsync(user.Id, deviceB.SessionId!.Value, deviceA.SessionId);
        Assert.True(revoke.IsSuccess);

        var services = CreateServices(sessionCache);
        var (middleware, nextCalls) = CreateMiddleware();

        var bPing = CreateHttpContext(services, user.Id, deviceB.SessionId.Value, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(bPing, db);
        Assert.Equal(401, bPing.Response.StatusCode);
        Assert.Equal("SESSION_REVOKED", ReadResponseCode(bPing));

        var aPing = CreateHttpContext(services, user.Id, deviceA.SessionId!.Value, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(aPing, db);
        Assert.NotEqual(401, aPing.Response.StatusCode);
        Assert.Equal(1, nextCalls());

        var controller = new AuthController(authService, CreateConfig());
        var refresh = await controller.RefreshToken(new RefreshTokenDTO { RefreshToken = deviceB.RefreshToken });
        var unauthorized = Assert.IsType<UnauthorizedObjectResult>(refresh);
        Assert.Equal("SESSION_REVOKED", ReadObjectCode(unauthorized.Value));
    }

    [Fact]
    public async System.Threading.Tasks.Task AuthController_RefreshToken_MapsOnlyRevokedFailuresToSessionRevoked()
    {
        var authService = new Mock<IAuthService>();
        authService.Setup(s => s.RefreshTokenAsync("revoked"))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Failure("Session has been revoked"));
        authService.Setup(s => s.RefreshTokenAsync("expired"))
            .ReturnsAsync(ApiResponseDTO<AuthResponseDTO>.Failure("Refresh token has expired"));
        var controller = new AuthController(authService.Object, CreateConfig());

        var revoked = Assert.IsType<UnauthorizedObjectResult>(
            await controller.RefreshToken(new RefreshTokenDTO { RefreshToken = "revoked" }));
        Assert.Equal("SESSION_REVOKED", ReadObjectCode(revoked.Value));

        var expired = Assert.IsType<UnauthorizedObjectResult>(
            await controller.RefreshToken(new RefreshTokenDTO { RefreshToken = "expired" }));
        Assert.Null(ReadObjectCode(expired.Value));
    }

    [Fact]
    public async System.Threading.Tasks.Task RevokeOtherSessionsAsync_RealignsStaleActiveSessionIdToCurrentSession()
    {
        // EC-02: after "Revoke All Other Sessions" the caller keeps a valid ActiveSessionId.
        await using var db = CreateDb();
        var (authService, sessionCache, emailQueue, user) = await CreateAuthServiceWithUserAsync(db);

        var deviceA = await LoginAsync(authService, emailQueue, "10.0.0.1", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        var deviceB = await LoginAsync(authService, emailQueue, "10.0.0.2", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");

        user.ActiveSessionId = deviceB.SessionId;
        await db.SaveChangesAsync();

        var result = await authService.RevokeOtherSessionsAsync(user.Id, deviceA.SessionId);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, result.Data);
        Assert.Equal(deviceA.SessionId, (await db.Users.FindAsync(user.Id))!.ActiveSessionId);
        Assert.NotNull((await db.UserSessions.FindAsync(deviceB.SessionId!.Value))!.RevokedAt);
        Assert.Null((await db.UserSessions.FindAsync(deviceA.SessionId!.Value))!.RevokedAt);

        Assert.False(sessionCache.Get(user.Id)?.ActiveSessions?.ContainsKey(deviceB.SessionId.Value) ?? false);

        // Through the middleware (cache miss -> DB reload): B is revoked, A stays valid
        var services = CreateServices(sessionCache);
        var (middleware, nextCalls) = CreateMiddleware();
        var bContext = CreateHttpContext(services, user.Id, deviceB.SessionId.Value, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(bContext, db);
        Assert.Equal("SESSION_REVOKED", ReadResponseCode(bContext));

        var aContext = CreateHttpContext(services, user.Id, deviceA.SessionId.Value, path: "/api/Auth/ping", passivePoll: true);
        await middleware.InvokeAsync(aContext, db);
        Assert.Equal(1, nextCalls());
    }

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_PassivePollCacheHit_IsSubMillisecondWithZeroDbQueries()
    {
        // Performance: 1,000 passive cache-hit validations average < 0.5 ms. The DbContext is disposed after
        // warm-up, so any database access at all would throw: this proves 0 DB queries on the hot path.
        var userId = Guid.NewGuid();
        var sid = Guid.NewGuid();
        var staleActivity = DateTime.UtcNow.AddMinutes(-5);
        var sessionCache = new MemorySessionStateCache(new MemoryCache(new MemoryCacheOptions()));
        var services = CreateServices(sessionCache);
        var (middleware, nextCalls) = CreateMiddleware();

        var db = CreateDb();
        db.Users.Add(CreateUser(userId, lastActivityAt: staleActivity));
        db.UserSessions.Add(new UserSession
        {
            Id = sid,
            UserId = userId,
            RefreshTokenHash = "hash",
            RefreshTokenExpiry = DateTime.UtcNow.AddDays(7),
            LastActivityAt = staleActivity
        });
        await db.SaveChangesAsync();

        for (var i = 0; i < 50; i++)
        {
            await middleware.InvokeAsync(CreateHttpContext(services, userId, sid, path: "/api/Auth/ping", passivePoll: true), db);
        }
        await db.DisposeAsync();

        const int iterations = 1000;
        var contexts = Enumerable.Range(0, iterations)
            .Select(_ => CreateHttpContext(services, userId, sid, path: "/api/Auth/ping", passivePoll: true))
            .ToArray();

        var stopwatch = System.Diagnostics.Stopwatch.StartNew();
        foreach (var context in contexts)
        {
            await middleware.InvokeAsync(context, db);
        }
        stopwatch.Stop();

        Assert.Equal(50 + iterations, nextCalls());
        Assert.All(contexts, c => Assert.NotEqual(401, c.Response.StatusCode));
        var averageMs = stopwatch.Elapsed.TotalMilliseconds / iterations;
        Assert.True(averageMs < 0.5, $"Average passive validation took {averageMs:F4} ms");
    }

    [Fact]
    public void SessionPingRateLimiter_PartitionsPingsPerSessionToken_AndLeavesOtherPathsUnlimited()
    {
        using var limiter = SessionPingRateLimiter.Create(_ => "203.0.113.10");

        // One session token gets its own 60/min bucket ...
        var sessionA = CreateRateLimitContext("/api/Auth/ping", "Bearer token-a");
        for (var i = 0; i < SessionPingRateLimiter.PerSessionPermitLimit; i++)
        {
            using var lease = limiter.AttemptAcquire(sessionA);
            Assert.True(lease.IsAcquired);
        }
        using (var over = limiter.AttemptAcquire(sessionA))
        {
            Assert.False(over.IsAcquired);
        }

        // ... which never starves another session behind the same NAT IP
        using (var sessionB = limiter.AttemptAcquire(CreateRateLimitContext("/api/auth/ping/", "Bearer token-b")))
        {
            Assert.True(sessionB.IsAcquired);
        }

        // Non-ping API traffic is not limited by this limiter (the general per-IP bucket handles it)
        for (var i = 0; i < 200; i++)
        {
            using var lease = limiter.AttemptAcquire(CreateRateLimitContext("/api/tasks", "Bearer token-a"));
            Assert.True(lease.IsAcquired);
        }

        // Anonymous pings share a small per-IP bucket
        for (var i = 0; i < SessionPingRateLimiter.AnonymousPermitLimit; i++)
        {
            using var lease = limiter.AttemptAcquire(CreateRateLimitContext("/api/auth/ping", null));
            Assert.True(lease.IsAcquired);
        }
        using (var anonOver = limiter.AttemptAcquire(CreateRateLimitContext("/api/auth/ping", "Basic abc")))
        {
            Assert.False(anonOver.IsAcquired);
        }
    }

    [Theory]
    [InlineData("/api/auth/ping", true)]
    [InlineData("/api/Auth/ping", true)]
    [InlineData("/api/auth/ping/", true)]
    [InlineData("/api/auth/pingx", false)]
    [InlineData("/api/auth/sessions", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void SessionPingRateLimiter_IsSessionPingPath(string? path, bool expected)
    {
        Assert.Equal(expected, SessionPingRateLimiter.IsSessionPingPath(path));
    }

    [Theory]
    [InlineData("Bearer abc.def", "abc.def")]
    [InlineData("bearer   abc.def  ", "abc.def")]
    [InlineData("Bearer ", null)]
    [InlineData("Basic abc", null)]
    [InlineData(null, null)]
    public void SessionPingRateLimiter_ExtractBearerToken(string? header, string? expected)
    {
        Assert.Equal(expected, SessionPingRateLimiter.ExtractBearerToken(CreateRateLimitContext("/api/auth/ping", header)));
    }

    private static IConfiguration CreateConfig() =>
        new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();

    private static AppDbContext CreateDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);

    private static User CreateUser(Guid id, DateTime? lastActivityAt) => new()
    {
        Id = id,
        EmployeeNumber = $"EMP-{id.ToString()[..8]}",
        Username = $"user-{id.ToString()[..8]}",
        Email = $"{id.ToString()[..8]}@example.com",
        FirstName = "Revoke",
        LastName = "User",
        IsActive = true,
        IsDeactivated = false,
        LastActivityAt = lastActivityAt
    };

    private static IServiceProvider CreateServices(ISessionStateCache sessionCache) =>
        new ServiceCollection()
            .AddSingleton(sessionCache)
            .BuildServiceProvider();

    private static (SessionTimeoutMiddleware middleware, Func<int> nextCalls) CreateMiddleware()
    {
        var calls = 0;
        var middleware = new SessionTimeoutMiddleware(
            _ => { calls++; return System.Threading.Tasks.Task.CompletedTask; },
            new SessionSettings { InactivityTimeoutInMinutes = 15 });
        return (middleware, () => calls);
    }

    private static DefaultHttpContext CreateHttpContext(
        IServiceProvider services, Guid userId, Guid? sid, string path = "/api/tasks", bool passivePoll = false)
    {
        var claims = new List<Claim> { new(ClaimTypes.NameIdentifier, userId.ToString()) };
        if (sid.HasValue)
            claims.Add(new Claim(JwtRegisteredClaimNames.Sid, sid.Value.ToString()));

        var context = new DefaultHttpContext
        {
            RequestServices = services,
            User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth"))
        };
        context.Response.Body = new MemoryStream();
        context.Request.Path = path;
        if (passivePoll)
        {
            context.Request.Headers["X-Heartbeat"] = "true";
            context.Request.Headers["X-Passive-Poll"] = "true";
        }
        return context;
    }

    private static DefaultHttpContext CreateRateLimitContext(string path, string? authorization)
    {
        var context = new DefaultHttpContext();
        context.Request.Path = path;
        if (authorization is not null)
            context.Request.Headers.Authorization = authorization;
        return context;
    }

    private static string? ReadResponseCode(HttpContext context)
    {
        context.Response.Body.Position = 0;
        using var document = JsonDocument.Parse(context.Response.Body);
        return document.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    private static string? ReadObjectCode(object? value)
    {
        using var document = JsonDocument.Parse(JsonSerializer.Serialize(value));
        return document.RootElement.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    private static async System.Threading.Tasks.Task<(AuthService authService, MemorySessionStateCache sessionCache, CapturingEmailQueue emailQueue, User user)>
        CreateAuthServiceWithUserAsync(AppDbContext db)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-REVOKE-001",
            Username = "revokeuser",
            Email = "revoke@example.com",
            FirstName = "Revoke",
            LastName = "User",
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, "Password123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var jwtSettings = Options.Create(new JwtSettings
        {
            SecretKey = "super-secret-key-for-testing-concurrent-sessions-123456",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 15,
            RefreshTokenExpirationInDays = 7
        });

        var sessionCache = new MemorySessionStateCache(new MemoryCache(new MemoryCacheOptions()));
        var emailQueue = new CapturingEmailQueue();
        var authService = new AuthService(
            db,
            jwtSettings,
            new Mock<IEmailService>().Object,
            new Mock<IAuditLogService>().Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache,
            emailQueue: emailQueue);

        return (authService, sessionCache, emailQueue, user);
    }

    private static async System.Threading.Tasks.Task<AuthResponseDTO> LoginAsync(
        AuthService authService, CapturingEmailQueue emailQueue, string ip, string userAgent)
    {
        var login = await authService.LoginAndVerifyAsync(
            emailQueue,
            new LoginDTO { Identifier = "revokeuser", Password = "Password123!" },
            ip,
            userAgent);
        Assert.True(login.IsSuccess, login.Message);
        Assert.NotNull(login.Data!.SessionId);
        return login.Data;
    }
}
