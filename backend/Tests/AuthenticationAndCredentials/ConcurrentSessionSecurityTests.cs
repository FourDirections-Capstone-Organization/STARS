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
    public void AuthController_Ping_ReturnsNoContent()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var controller = new AuthController(null!, config);
        var result = controller.Ping();
        Assert.IsType<NoContentResult>(result);
    }

    [Fact]
    public async System.Threading.Tasks.Task LoginAsync_ConcurrentLogin_RequestsApprovalWithoutKickingDevice1_AndAllowsBothAfterApprove()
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
        var approvalCache = new MemoryLoginApprovalCache(memoryCache);
        var auditMock = new Mock<IAuditLogService>();
        var emailMock = new Mock<IEmailService>();

        var authService = new AuthService(
            db,
            jwtSettings,
            emailMock.Object,
            auditMock.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache,
            loginApprovalCache: approvalCache);

        // 1. PC Login (Device 1) -> creates active UserSession immediately
        var pcLogin = await authService.LoginAsync(
            new LoginDTO { Identifier = "concuser", Password = "Password123!" },
            "10.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        Assert.True(pcLogin.IsSuccess);
        Assert.False(pcLogin.Data!.RequiresApproval);
        var pcSessionId = pcLogin.Data.SessionId;
        Assert.NotNull(pcSessionId);

        var handler = new JwtSecurityTokenHandler();
        var pcJwt = handler.ReadJwtToken(pcLogin.Data.AccessToken);
        var pcSidClaim = pcJwt.Claims.FirstOrDefault(c => c.Type == JwtRegisteredClaimNames.Sid)?.Value;
        Assert.Equal(pcSessionId.Value.ToString(), pcSidClaim);

        // 2. Mobile Login (Device 2) -> requires approval, does NOT kick Device 1
        var mobileAttempt = await authService.LoginAsync(
            new LoginDTO { Identifier = "concuser", Password = "Password123!" },
            "10.0.0.2",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");
        Assert.True(mobileAttempt.IsSuccess);
        Assert.True(mobileAttempt.Data!.RequiresApproval);
        Assert.NotNull(mobileAttempt.Data.ApprovalRequestId);
        Assert.False(string.IsNullOrEmpty(mobileAttempt.Data.ApprovalToken));
        Assert.Equal(string.Empty, mobileAttempt.Data.AccessToken);

        // Device 1's refresh token is STILL valid
        var pcRefresh = await authService.RefreshTokenAsync(pcLogin.Data.RefreshToken);
        Assert.True(pcRefresh.IsSuccess);

        // 3. Device 1 approves Device 2 -> Device 2 redeems tokens
        var approveResult = await authService.RespondToLoginApprovalAsync(
            user.Id,
            mobileAttempt.Data.ApprovalRequestId!.Value,
            approve: true,
            responderSessionId: pcSessionId);
        Assert.True(approveResult.IsSuccess);

        var statusResult = await authService.CheckLoginApprovalStatusAsync(
            mobileAttempt.Data.ApprovalRequestId.Value,
            mobileAttempt.Data.ApprovalToken!);
        Assert.True(statusResult.IsSuccess);
        Assert.Equal("Approved", statusResult.Data!.Status);
        Assert.NotNull(statusResult.Data.Auth);
        var mobileSessionId = statusResult.Data.Auth!.SessionId;
        Assert.NotNull(mobileSessionId);
        Assert.NotEqual(pcSessionId, mobileSessionId);

        // 4. Both sessions are active concurrently
        var sessionsList = await authService.GetSessionsAsync(user.Id, pcSessionId);
        Assert.True(sessionsList.IsSuccess);
        Assert.Equal(2, sessionsList.Data!.Sessions.Count(s => s.Status == "Logged In"));

        // 5. Single-session logout revokes only PC session while Mobile stays active
        var logoutPc = await authService.LogoutAsync(user.Id, pcSessionId);
        Assert.True(logoutPc.IsSuccess);
        Assert.NotNull(sessionCache.Get(user.Id));
        var mobileRefreshAfterPcLogout = await authService.RefreshTokenAsync(statusResult.Data.Auth.RefreshToken);
        Assert.True(mobileRefreshAfterPcLogout.IsSuccess);

        // 6. Full logout (or revoking last session) clears ActiveSessionId and invalidates cache
        var logoutAll = await authService.LogoutAsync(user.Id);
        Assert.True(logoutAll.IsSuccess);
        Assert.Null(user.ActiveSessionId);
        Assert.Null(sessionCache.Get(user.Id));
    }

    [Fact]
    public async System.Threading.Tasks.Task SessionTimeoutMiddleware_RejectsSupersededSid_AndAllowsMatchingSid()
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

        // 1. PC token with old sid -> 401 SESSION_SUPERSEDED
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
        Assert.False(nextCalled);
        Assert.Equal(401, pcContext.Response.StatusCode);

        pcContext.Response.Body.Seek(0, SeekOrigin.Begin);
        var pcBody = await JsonDocument.ParseAsync(pcContext.Response.Body);
        Assert.Equal("SESSION_SUPERSEDED", pcBody.RootElement.GetProperty("code").GetString());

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
}
