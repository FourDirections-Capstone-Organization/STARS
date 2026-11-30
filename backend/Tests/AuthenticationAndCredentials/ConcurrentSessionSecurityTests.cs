using System.IdentityModel.Tokens.Jwt;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.TaskManagement;
using Backend.Modules.Email;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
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
    public async System.Threading.Tasks.Task LoginAsync_ConcurrentLogin_RotatesActiveSessionId_EmitsDistinctSid_AndInvalidatesPriorRefreshToken()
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

        var authService = new AuthService(
            db,
            jwtSettings,
            emailMock.Object,
            auditMock.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache);

        // 1. PC Login
        var pcLogin = await authService.LoginAsync(new LoginDTO { Identifier = "concuser", Password = "Password123!" }, "10.0.0.1");
        Assert.True(pcLogin.IsSuccess);
        var pcSessionId = user.ActiveSessionId;
        Assert.NotNull(pcSessionId);

        var handler = new JwtSecurityTokenHandler();
        var pcJwt = handler.ReadJwtToken(pcLogin.Data!.AccessToken);
        var pcSidClaim = pcJwt.Claims.FirstOrDefault(c => c.Type == JwtRegisteredClaimNames.Sid)?.Value;
        Assert.Equal(pcSessionId.Value.ToString(), pcSidClaim);

        // 2. Mobile Login
        var mobileLogin = await authService.LoginAsync(new LoginDTO { Identifier = "concuser", Password = "Password123!" }, "10.0.0.2");
        Assert.True(mobileLogin.IsSuccess);
        var mobileSessionId = user.ActiveSessionId;
        Assert.NotNull(mobileSessionId);
        Assert.NotEqual(pcSessionId, mobileSessionId);

        var mobileJwt = handler.ReadJwtToken(mobileLogin.Data!.AccessToken);
        var mobileSidClaim = mobileJwt.Claims.FirstOrDefault(c => c.Type == JwtRegisteredClaimNames.Sid)?.Value;
        Assert.Equal(mobileSessionId.Value.ToString(), mobileSidClaim);

        // 3. PC refresh token is now invalid
        var pcRefresh = await authService.RefreshTokenAsync(pcLogin.Data.RefreshToken);
        Assert.False(pcRefresh.IsSuccess);

        // 4. AuditLog noted prior active session superseded
        Assert.Contains(auditMock.Invocations, i =>
            i.Method.Name == nameof(IAuditLogService.StageLog) &&
            i.Arguments.Count > 5 &&
            (i.Arguments[5]?.ToString()?.Contains("prior active session superseded") ?? false));

        // 5. Logout clears ActiveSessionId and invalidates cache
        var logout = await authService.LogoutAsync(user.Id);
        Assert.True(logout.IsSuccess);
        Assert.Null(user.ActiveSessionId);
        Assert.Null(sessionCache.Get(user.Id));
    }
}
