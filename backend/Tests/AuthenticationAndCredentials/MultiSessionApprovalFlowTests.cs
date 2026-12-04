using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using System.Text.Json;
using Backend.Data;
using Backend.Middleware;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;

namespace Backend.Tests.AuthenticationAndCredentials;

public class MultiSessionApprovalFlowTests
{
    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private static (AuthService Service, MemorySessionStateCache SessionCache, MemoryLoginApprovalCache ApprovalCache) CreateAuthService(
        AppDbContext db,
        IMemoryCache memoryCache)
    {
        var jwtSettings = Options.Create(new JwtSettings
        {
            SecretKey = "super-secret-key-for-multi-session-approval-tests-123456",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 15,
            RefreshTokenExpirationInDays = 7
        });
        var sessionCache = new MemorySessionStateCache(memoryCache);
        var approvalCache = new MemoryLoginApprovalCache(memoryCache);
        var auditMock = new Mock<IAuditLogService>();
        var emailMock = new Mock<IEmailService>();

        var service = new AuthService(
            db,
            jwtSettings,
            emailMock.Object,
            auditMock.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache,
            loginApprovalCache: approvalCache);

        return (service, sessionCache, approvalCache);
    }

    private static User CreateVerifiedUser(string password = "Password123!")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-MS-001",
            Username = "msuser",
            Email = "msuser@example.com",
            FirstName = "Multi",
            LastName = "Session",
            Role = default,
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async System.Threading.Tasks.Task ApproveFlow_RedeemOnce_CreatesSecondSession_AndRejectsReplay()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        // Device 1 logs in
        var d1 = await authService.LoginAsync(
            new LoginDTO { Identifier = "msuser", Password = "Password123!" },
            "127.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/120.0.0.0");
        Assert.True(d1.IsSuccess);
        Assert.False(d1.Data!.RequiresApproval);
        var sid1 = d1.Data.SessionId!.Value;

        // Device 2 attempts login -> RequiresApproval
        var d2 = await authService.LoginAsync(
            new LoginDTO { Identifier = "msuser", Password = "Password123!" },
            "192.168.1.50",
            "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/120.0.0.0 Mobile Safari/537.36");
        Assert.True(d2.IsSuccess);
        Assert.True(d2.Data!.RequiresApproval);
        var reqId = d2.Data.ApprovalRequestId!.Value;
        var token = d2.Data.ApprovalToken!;

        // Device 1 sees pending approval
        var pending = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.True(pending.IsSuccess);
        Assert.Single(pending.Data!);
        Assert.Equal("Chrome on Android", pending.Data![0].DeviceName);

        // Device 2 polls while Pending
        var pollPending = await authService.CheckLoginApprovalStatusAsync(reqId, token);
        Assert.True(pollPending.IsSuccess);
        Assert.Equal("Pending", pollPending.Data!.Status);

        // Device 1 approves
        var approve = await authService.RespondToLoginApprovalAsync(user.Id, reqId, approve: true, responderSessionId: sid1);
        Assert.True(approve.IsSuccess);

        // Pending list is now empty
        var pendingAfter = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Empty(pendingAfter.Data!);

        // Device 2 redeems approval -> gets tokens with distinct sid2
        var redeem = await authService.CheckLoginApprovalStatusAsync(reqId, token);
        Assert.True(redeem.IsSuccess);
        Assert.Equal("Approved", redeem.Data!.Status);
        Assert.NotNull(redeem.Data.Auth);
        var sid2 = redeem.Data.Auth!.SessionId!.Value;
        Assert.NotEqual(sid1, sid2);

        // Cache snapshot contains both sid1 and sid2
        var snapshot = sessionCache.Get(user.Id);
        Assert.NotNull(snapshot);
        Assert.NotNull(snapshot!.ActiveSessions);
        Assert.True(snapshot.ActiveSessions!.ContainsKey(sid1));
        Assert.True(snapshot.ActiveSessions!.ContainsKey(sid2));

        // Replay redemption fails
        var replay = await authService.CheckLoginApprovalStatusAsync(reqId, token);
        Assert.False(replay.IsSuccess);
    }

    [Fact]
    public async System.Threading.Tasks.Task DenyFlow_ReturnsDenied_AndCreatesNoUserSession()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.5");
        Assert.True(d2.Data!.RequiresApproval);

        var deny = await authService.RespondToLoginApprovalAsync(
            user.Id,
            d2.Data.ApprovalRequestId!.Value,
            approve: false,
            responderSessionId: d1.Data!.SessionId);
        Assert.True(deny.IsSuccess);

        var status = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        Assert.True(status.IsSuccess);
        Assert.Equal("Denied", status.Data!.Status);
        Assert.Null(status.Data.Auth);

        Assert.Equal(1, await db.UserSessions.CountAsync(s => s.UserId == user.Id));
    }

    [Fact]
    public async System.Threading.Tasks.Task ExpiryFlow_After120Seconds_ReturnsExpired()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, approvalCache) = CreateAuthService(db, memoryCache);

        await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.5");

        var req = await db.LoginApprovalRequests.FindAsync(d2.Data!.ApprovalRequestId!.Value);
        Assert.NotNull(req);
        req!.ExpiresAt = DateTime.UtcNow.AddSeconds(-5);
        await db.SaveChangesAsync();
        approvalCache.InvalidateRequestStatus(req.Id);

        var status = await authService.CheckLoginApprovalStatusAsync(req.Id, d2.Data.ApprovalToken!);
        Assert.True(status.IsSuccess);
        Assert.Equal("Expired", status.Data!.Status);
    }

    [Fact]
    public async System.Threading.Tasks.Task RevokeSession_AndRevokeOthers_EvictCacheAndBumpVersion()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var sid1 = d1.Data!.SessionId!.Value;

        // Approve Device 2
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;

        // Approve Device 3
        var d3 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.3");
        await authService.RespondToLoginApprovalAsync(user.Id, d3.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem3 = await authService.CheckLoginApprovalStatusAsync(d3.Data.ApprovalRequestId.Value, d3.Data.ApprovalToken!);
        var sid3 = redeem3.Data!.Auth!.SessionId!.Value;

        // Check sinceVersion short-circuit
        var list1 = await authService.GetSessionsAsync(user.Id, sid1);
        Assert.False(list1.Data!.Unchanged);
        var listUnchanged = await authService.GetSessionsAsync(user.Id, sid1, sinceVersion: list1.Data.Version);
        Assert.True(listUnchanged.Data!.Unchanged);
        Assert.Empty(listUnchanged.Data.Sessions);

        // Revoke sid2
        var revoke2 = await authService.RevokeSessionAsync(user.Id, sid2, sid1);
        Assert.True(revoke2.IsSuccess);
        var snapAfterRevoke2 = sessionCache.Get(user.Id);
        Assert.NotNull(snapAfterRevoke2);
        Assert.False(snapAfterRevoke2!.ActiveSessions!.ContainsKey(sid2));
        Assert.True(snapAfterRevoke2.ActiveSessions.ContainsKey(sid1));
        Assert.True(snapAfterRevoke2.ActiveSessions.ContainsKey(sid3));

        // Revoke others from sid1 -> revokes sid3, keeps sid1
        var revokeOthers = await authService.RevokeOtherSessionsAsync(user.Id, sid1);
        Assert.True(revokeOthers.IsSuccess);
        Assert.Equal(1, revokeOthers.Data);
        var snapAfterOthers = sessionCache.Get(user.Id);
        Assert.False(snapAfterOthers!.ActiveSessions!.ContainsKey(sid3));
        Assert.True(snapAfterOthers.ActiveSessions.ContainsKey(sid1));
    }

    [Fact]
    public async System.Threading.Tasks.Task ChangePassword_AndDeactivate_RevokeAllSessionsAndPendingApprovals()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, approvalCache) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2");
        Assert.True(d1.IsSuccess);
        Assert.True(d2.Data!.RequiresApproval);

        // ChangePassword revokes all sessions and denies pending approvals (SEC-17)
        var changePwd = await authService.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = "Password123!",
            NewPassword = "NewPassword123!"
        });
        Assert.True(changePwd.IsSuccess);
        Assert.Null(sessionCache.Get(user.Id));
        Assert.Null(user.LastActivityAt);
        Assert.All(await db.UserSessions.Where(s => s.UserId == user.Id).ToListAsync(), s => Assert.NotNull(s.RevokedAt));
        Assert.All(await db.LoginApprovalRequests.Where(r => r.UserId == user.Id).ToListAsync(), r => Assert.Equal("Denied", r.Status));

        // Log in again and test UserService.DeactivateAsync (SEC-20)
        var d1Again = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "NewPassword123!" }, "127.0.0.1");
        Assert.True(d1Again.IsSuccess);

        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var userService = new UserService(
            db,
            new Mock<IEmailService>().Object,
            new Mock<IEmailVerificationService>().Object,
            new Mock<IAuditLogService>().Object,
            new Mock<IDmsIntegrationService>().Object,
            new Mock<IFomsIntegrationService>().Object,
            config,
            NullLogger<UserService>.Instance,
            sessionCache,
            loginApprovalCache: approvalCache);

        var deactivate = await userService.DeactivateAsync(user.Id, Guid.NewGuid());
        Assert.True(deactivate.IsSuccess);
        Assert.Null(sessionCache.Get(user.Id));
        Assert.All(await db.UserSessions.Where(s => s.UserId == user.Id).ToListAsync(), s => Assert.NotNull(s.RevokedAt));
    }

    [Fact]
    public async System.Threading.Tasks.Task Middleware_ConcurrentSidsAllowed_AndRevokedSidImmediatelyReturnsSessionRevoked()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var sid1 = d1.Data!.SessionId!.Value;

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;

        var services = new ServiceCollection()
            .AddSingleton<ISessionStateCache>(sessionCache)
            .BuildServiceProvider();

        var nextCount = 0;
        var middleware = new SessionTimeoutMiddleware(
            _ => { nextCount++; return System.Threading.Tasks.Task.CompletedTask; },
            new SessionSettings { InactivityTimeoutInMinutes = 15 });

        static DefaultHttpContext CreateContext(IServiceProvider sp, Guid uid, Guid sid)
        {
            var ctx = new DefaultHttpContext
            {
                RequestServices = sp,
                Response = { Body = new MemoryStream() }
            };
            ctx.Request.Path = "/api/tasks";
            ctx.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
            {
                new Claim(ClaimTypes.NameIdentifier, uid.ToString()),
                new Claim(JwtRegisteredClaimNames.Sid, sid.ToString())
            }, "TestAuth"));
            return ctx;
        }

        // Both sid1 and sid2 succeed concurrently
        await middleware.InvokeAsync(CreateContext(services, user.Id, sid1), db);
        await middleware.InvokeAsync(CreateContext(services, user.Id, sid2), db);
        Assert.Equal(2, nextCount);

        // Revoke sid2 -> sid2 immediately returns 401 SESSION_REVOKED while sid1 continues succeeding
        await authService.RevokeSessionAsync(user.Id, sid2, sid1);

        var revokedCtx = CreateContext(services, user.Id, sid2);
        await middleware.InvokeAsync(revokedCtx, db);
        Assert.Equal(401, revokedCtx.Response.StatusCode);
        revokedCtx.Response.Body.Seek(0, SeekOrigin.Begin);
        var body = await JsonDocument.ParseAsync(revokedCtx.Response.Body);
        Assert.Equal("SESSION_REVOKED", body.RootElement.GetProperty("code").GetString());

        await middleware.InvokeAsync(CreateContext(services, user.Id, sid1), db);
        Assert.Equal(3, nextCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task Middleware_PerSessionInactivityTimeout_ExpiresOnlyIdleSession()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1");
        var sid1 = d1.Data!.SessionId!.Value;

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;

        // Age sid2 past 15-minute inactivity timeout in cache & DB
        var staleTime = DateTime.UtcNow.AddMinutes(-20);
        sessionCache.AddOrUpdateSession(user.Id, sid2, staleTime);

        var services = new ServiceCollection()
            .AddSingleton<ISessionStateCache>(sessionCache)
            .BuildServiceProvider();

        var nextCount = 0;
        var middleware = new SessionTimeoutMiddleware(
            _ => { nextCount++; return System.Threading.Tasks.Task.CompletedTask; },
            new SessionSettings { InactivityTimeoutInMinutes = 15 });

        var ctx2 = new DefaultHttpContext
        {
            RequestServices = services,
            Response = { Body = new MemoryStream() }
        };
        ctx2.Request.Path = "/api/tasks";
        ctx2.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim(JwtRegisteredClaimNames.Sid, sid2.ToString())
        }, "TestAuth"));

        await middleware.InvokeAsync(ctx2, db);
        Assert.Equal(401, ctx2.Response.StatusCode);
        ctx2.Response.Body.Seek(0, SeekOrigin.Begin);
        var body2 = await JsonDocument.ParseAsync(ctx2.Response.Body);
        Assert.Equal("SESSION_TIMEOUT", body2.RootElement.GetProperty("code").GetString());

        // sid1 remains active
        var ctx1 = new DefaultHttpContext { RequestServices = services };
        ctx1.Request.Path = "/api/tasks";
        ctx1.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim(JwtRegisteredClaimNames.Sid, sid1.ToString())
        }, "TestAuth"));

        await middleware.InvokeAsync(ctx1, db);
        Assert.Equal(1, nextCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task CancelLoginApproval_ValidToken_CancelsEvictsCacheAndSyncsStatus()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        Assert.True(d2.Data!.RequiresApproval);
        var reqId = d2.Data.ApprovalRequestId!.Value;
        var token = d2.Data.ApprovalToken!;

        // Warm Device 1 pending list
        var pendingBefore = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Single(pendingBefore.Data!);

        // Cancel from Device 2
        var cancelResult = await authService.CancelLoginApprovalAsync(reqId, token);
        Assert.True(cancelResult.IsSuccess);

        // Device 1 pending list is immediately empty (cache evicted)
        var pendingAfter = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Empty(pendingAfter.Data!);

        // Status check returns Cancelled
        var status = await authService.CheckLoginApprovalStatusAsync(reqId, token);
        Assert.True(status.IsSuccess);
        Assert.Equal("Cancelled", status.Data!.Status);

        // Idempotent second cancel
        var cancelAgain = await authService.CancelLoginApprovalAsync(reqId, token);
        Assert.True(cancelAgain.IsSuccess);
    }

    [Fact]
    public async System.Threading.Tasks.Task CancelLoginApproval_InvalidToken_FailsAndLeavesPendingUntouched()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        var reqId = d2.Data!.ApprovalRequestId!.Value;

        var badCancel = await authService.CancelLoginApprovalAsync(reqId, "wrong-token-value");
        Assert.False(badCancel.IsSuccess);

        var pending = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Single(pending.Data!);
    }

    [Fact]
    public async System.Threading.Tasks.Task RepeatedLoginFromSameDevice_AutoExpiresPriorPendingRequest()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Mozilla/5.0 Chrome/120");
        var attempt1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Mozilla/5.0 Edge/120");
        var attempt2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Mozilla/5.0 Edge/120");

        Assert.NotEqual(attempt1.Data!.ApprovalRequestId, attempt2.Data!.ApprovalRequestId);

        // Device 1 should only see 1 active pending modal (attempt2)
        var pending = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Single(pending.Data!);
        Assert.Equal(attempt2.Data.ApprovalRequestId, pending.Data[0].RequestId);

        // Attempt 1 should report Expired
        var status1 = await authService.CheckLoginApprovalStatusAsync(attempt1.Data.ApprovalRequestId!.Value, attempt1.Data.ApprovalToken!);
        Assert.Equal("Expired", status1.Data!.Status);
    }

    [Theory]
    [InlineData("DMS")]
    [InlineData("FOMS")]
    public async System.Threading.Tasks.Task NonStarsAccounts_BypassStarsDeviceApprovalGate(string allowedSystems)
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        user.AllowedSystems = allowedSystems;
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        Assert.True(d1.IsSuccess);
        Assert.False(d1.Data!.RequiresApproval);

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        Assert.True(d2.IsSuccess);
        Assert.False(d2.Data!.RequiresApproval);
        Assert.False(string.IsNullOrEmpty(d2.Data.AccessToken));
    }

    [Fact]
    public async System.Threading.Tasks.Task PendingAndStatusResponses_ComputeRemainingSecondsDynamically()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");

        var pending = await authService.GetPendingLoginApprovalsAsync(user.Id);
        Assert.Single(pending.Data!);
        Assert.InRange(pending.Data[0].RemainingSeconds, 110, 120);

        var status = await authService.CheckLoginApprovalStatusAsync(d2.Data!.ApprovalRequestId!.Value, d2.Data.ApprovalToken!);
        Assert.Equal("Pending", status.Data!.Status);
        Assert.NotNull(status.Data.RemainingSeconds);
        Assert.InRange(status.Data.RemainingSeconds!.Value, 110, 120);
    }

    [Fact]
    public async System.Threading.Tasks.Task Middleware_PassivePoll_DoesNotRefreshLastActivity_AndTimesOutOnlyIdleSid()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var sid1 = d1.Data!.SessionId!.Value;

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;

        // Age sid2 by 5 minutes (past 1-minute throttle, within 15-minute timeout)
        var fiveMinutesAgo = DateTime.UtcNow.AddMinutes(-5);
        var s2Entity = await db.UserSessions.FindAsync(sid2);
        s2Entity!.LastActivityAt = fiveMinutesAgo;
        await db.SaveChangesAsync();
        sessionCache.AddOrUpdateSession(user.Id, sid2, fiveMinutesAgo);

        var services = new ServiceCollection()
            .AddSingleton<ISessionStateCache>(sessionCache)
            .BuildServiceProvider();

        var nextCount = 0;
        var middleware = new SessionTimeoutMiddleware(
            _ => { nextCount++; return System.Threading.Tasks.Task.CompletedTask; },
            new SessionSettings { InactivityTimeoutInMinutes = 15 });

        static DefaultHttpContext CreateContext(IServiceProvider sp, Guid uid, Guid sid, string path, bool passiveHeader = false)
        {
            var ctx = new DefaultHttpContext
            {
                RequestServices = sp,
                Response = { Body = new MemoryStream() }
            };
            ctx.Request.Path = path;
            if (passiveHeader)
                ctx.Request.Headers["X-Passive-Poll"] = "true";
            ctx.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
            {
                new Claim(ClaimTypes.NameIdentifier, uid.ToString()),
                new Claim(JwtRegisteredClaimNames.Sid, sid.ToString())
            }, "TestAuth"));
            return ctx;
        }

        // Passive poll with sid2 must succeed WITHOUT refreshing LastActivityAt
        var passiveCtx = CreateContext(services, user.Id, sid2, "/api/Auth/pending-login-approvals", passiveHeader: true);
        await middleware.InvokeAsync(passiveCtx, db);
        Assert.Equal(200, passiveCtx.Response.StatusCode);
        Assert.Equal(1, nextCount);

        var reloadedS2 = await db.UserSessions.AsNoTracking().FirstAsync(s => s.Id == sid2);
        Assert.True((DateTime.UtcNow - reloadedS2.LastActivityAt).TotalMinutes >= 4.5);

        // Age sid2 past 15 minutes -> passive poll returns 401 SESSION_TIMEOUT and revokes ONLY sid2
        var sixteenMinutesAgo = DateTime.UtcNow.AddMinutes(-16);
        s2Entity = await db.UserSessions.FindAsync(sid2);
        s2Entity!.LastActivityAt = sixteenMinutesAgo;
        await db.SaveChangesAsync();
        sessionCache.AddOrUpdateSession(user.Id, sid2, sixteenMinutesAgo);

        var timedOutCtx = CreateContext(services, user.Id, sid2, "/api/Auth/pending-login-approvals", passiveHeader: true);
        await middleware.InvokeAsync(timedOutCtx, db);
        Assert.Equal(401, timedOutCtx.Response.StatusCode);

        timedOutCtx.Response.Body.Position = 0;
        using var reader = new StreamReader(timedOutCtx.Response.Body);
        var body = await reader.ReadToEndAsync();
        Assert.Contains("SESSION_TIMEOUT", body);

        reloadedS2 = await db.UserSessions.AsNoTracking().FirstAsync(s => s.Id == sid2);
        Assert.Equal("InactivityTimeout", reloadedS2.RevokedReason);
        Assert.Contains(db.AuditLogs, l => l.UserId == user.Id && l.TargetEntityId == sid2 && l.Module == "Authentication");

        // sid1 remains active and unaffected
        var activeCtx = CreateContext(services, user.Id, sid1, "/api/tasks");
        await middleware.InvokeAsync(activeCtx, db);
        Assert.Equal(200, activeCtx.Response.StatusCode);
        Assert.Equal(2, nextCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task RefreshTokenAsync_RejectsIdleSid_RevokesOnlyIdleSid_LeavesActiveSidIntact()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var sid1 = d1.Data!.SessionId!.Value;

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;
        var rt2 = redeem2.Data.Auth.RefreshToken;

        // Make sid2 idle > 15 minutes
        var s2Entity = await db.UserSessions.FindAsync(sid2);
        s2Entity!.LastActivityAt = DateTime.UtcNow.AddMinutes(-16);
        await db.SaveChangesAsync();
        sessionCache.AddOrUpdateSession(user.Id, sid2, s2Entity.LastActivityAt);

        var refresh2 = await authService.RefreshTokenAsync(rt2);
        Assert.False(refresh2.IsSuccess);
        Assert.Contains("inactivity", refresh2.Message!, StringComparison.OrdinalIgnoreCase);

        var reloadedS2 = await db.UserSessions.AsNoTracking().FirstAsync(s => s.Id == sid2);
        Assert.NotNull(reloadedS2.RevokedAt);
        Assert.Equal("InactivityTimeout", reloadedS2.RevokedReason);

        // Device 1 remains active and refreshable
        var refresh1 = await authService.RefreshTokenAsync(d1.Data.RefreshToken);
        Assert.True(refresh1.IsSuccess);
        Assert.False(string.IsNullOrEmpty(refresh1.Data!.AccessToken));
    }

    [Fact]
    public async System.Threading.Tasks.Task LogoutAsync_WithInactivityReason_RevokesOnlyTargetSid_WithInactivityTimeout()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        var d1 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "127.0.0.1", "Device1");
        var sid1 = d1.Data!.SessionId!.Value;

        var d2 = await authService.LoginAsync(new LoginDTO { Identifier = "msuser", Password = "Password123!" }, "10.0.0.2", "Device2");
        await authService.RespondToLoginApprovalAsync(user.Id, d2.Data!.ApprovalRequestId!.Value, true, sid1);
        var redeem2 = await authService.CheckLoginApprovalStatusAsync(d2.Data.ApprovalRequestId.Value, d2.Data.ApprovalToken!);
        var sid2 = redeem2.Data!.Auth!.SessionId!.Value;

        var logout2 = await authService.LogoutAsync(user.Id, sid2, "inactivity");
        Assert.True(logout2.IsSuccess);

        var s2 = await db.UserSessions.AsNoTracking().FirstAsync(s => s.Id == sid2);
        var s1 = await db.UserSessions.AsNoTracking().FirstAsync(s => s.Id == sid1);
        Assert.NotNull(s2.RevokedAt);
        Assert.Equal("InactivityTimeout", s2.RevokedReason);
        Assert.Null(s1.RevokedAt);
    }

    [Fact]
    public async System.Threading.Tasks.Task GetSessionLogsAsync_PaginatesFiltersMapsAndShortCircuitsByVersion()
    {
        await using var db = CreateDbContext();
        var user = CreateVerifiedUser();
        var otherUserId = Guid.NewGuid();
        db.Users.Add(user);

        var baseTime = DateTime.UtcNow.AddMinutes(-10);
        db.AuditLogs.AddRange(
            new AuditLog
            {
                Id = Guid.NewGuid(),
                UserId = user.Id,
                ActionType = AuditActionType.Login,
                TargetEntity = "User",
                Description = "Logged in from Chrome on Windows",
                IpAddress = "10.0.0.1",
                Module = "Authentication",
                Timestamp = baseTime.AddMinutes(1)
            },
            new AuditLog
            {
                Id = Guid.NewGuid(),
                UserId = user.Id,
                ActionType = AuditActionType.Update,
                TargetEntity = "LoginApprovalRequest",
                Description = "Approved login request from Edge",
                IpAddress = "10.0.0.2",
                Module = "Authentication",
                Timestamp = baseTime.AddMinutes(2)
            },
            new AuditLog
            {
                Id = Guid.NewGuid(),
                UserId = user.Id,
                ActionType = AuditActionType.Logout,
                TargetEntity = "UserSession",
                Description = "Session expired due to inactivity on Edge",
                IpAddress = "10.0.0.2",
                Module = "Authentication",
                Timestamp = baseTime.AddMinutes(3)
            },
            new AuditLog
            {
                Id = Guid.NewGuid(),
                UserId = otherUserId,
                ActionType = AuditActionType.Login,
                TargetEntity = "User",
                Description = "Other user login",
                IpAddress = "192.168.1.1",
                Module = "Authentication",
                Timestamp = baseTime.AddMinutes(4)
            },
            new AuditLog
            {
                Id = Guid.NewGuid(),
                UserId = user.Id,
                ActionType = AuditActionType.Update,
                TargetEntity = "Task",
                Description = "Updated task",
                Module = "TaskManagement",
                Timestamp = baseTime.AddMinutes(5)
            });

        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        // Page 1, size 2 -> newest 2 of user's 3 Authentication logs
        var page1 = await authService.GetSessionLogsAsync(user.Id, page: 1, pageSize: 2);
        Assert.True(page1.IsSuccess);
        Assert.False(page1.Data!.Unchanged);
        Assert.Equal(3, page1.Data.TotalCount);
        Assert.Equal(2, page1.Data.TotalPages);
        Assert.Equal(2, page1.Data.Logs.Count);
        Assert.Equal("Expired", page1.Data.Logs[0].EventType);
        Assert.Equal("Approved", page1.Data.Logs[1].EventType);

        // Search filter
        var filtered = await authService.GetSessionLogsAsync(user.Id, page: 1, pageSize: 10, search: "Chrome");
        Assert.Single(filtered.Data!.Logs);
        Assert.Equal("Login", filtered.Data.Logs[0].EventType);

        // Version short-circuit
        var currentVersion = sessionCache.GetSessionsVersion(user.Id);
        var unchanged = await authService.GetSessionLogsAsync(user.Id, sinceVersion: currentVersion);
        Assert.True(unchanged.Data!.Unchanged);
        Assert.Empty(unchanged.Data.Logs);
    }
}
