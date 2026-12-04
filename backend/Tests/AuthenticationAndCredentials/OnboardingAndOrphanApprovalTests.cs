using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using Backend.Data;
using Backend.Middleware;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;

namespace Backend.Tests.AuthenticationAndCredentials;

public class OnboardingAndOrphanApprovalTests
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
        IMemoryCache memoryCache,
        ILoginApprovalCache? customApprovalCache = null)
    {
        var jwtSettings = Options.Create(new JwtSettings
        {
            SecretKey = "super-secret-key-for-onboarding-and-orphan-tests-123456",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 15,
            RefreshTokenExpirationInDays = 7
        });
        var sessionCache = new MemorySessionStateCache(memoryCache);
        var approvalCache = customApprovalCache ?? new MemoryLoginApprovalCache(memoryCache);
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

        return (service, sessionCache, (approvalCache as MemoryLoginApprovalCache) ?? new MemoryLoginApprovalCache(memoryCache));
    }

    private static User CreateUser(bool isPasswordChanged = true, string password = "TempPassword123!")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-ONB-001",
            Username = "onbuser",
            Email = "onbuser@example.com",
            FirstName = "Onboard",
            LastName = "Tester",
            Role = default,
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = isPasswordChanged,
            HasAcceptedTerms = false,
            AllowedSystems = "STARS,DMS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async System.Threading.Tasks.Task CompleteOnboardingAsync_IssuesFreshSession_AndImmediateAcceptTermsAndMiddlewareSucceed()
    {
        await using var db = CreateDbContext();
        var user = CreateUser(isPasswordChanged: false, password: "TempPassword123!");
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, sessionCache, _) = CreateAuthService(db, memoryCache);

        // Initial login with temporary password creates temporary session
        var initialLogin = await authService.LoginAsync(
            new LoginDTO { Identifier = user.EmployeeNumber, Password = "TempPassword123!" },
            "127.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        Assert.True(initialLogin.IsSuccess);
        var oldSessionId = initialLogin.Data!.SessionId;

        // Complete onboarding atomically
        var onboardingResult = await authService.CompleteOnboardingAsync(
            new CompleteOnboardingDTO
            {
                EmployeeNumber = user.EmployeeNumber,
                CurrentPassword = "TempPassword123!",
                NewPassword = "PermanentPassword123!"
            },
            "127.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");

        Assert.True(onboardingResult.IsSuccess);
        Assert.NotNull(onboardingResult.Data);
        Assert.False(string.IsNullOrWhiteSpace(onboardingResult.Data!.AccessToken));
        Assert.False(string.IsNullOrWhiteSpace(onboardingResult.Data.RefreshToken));
        Assert.True(onboardingResult.Data.IsPasswordChanged);
        Assert.NotEqual(oldSessionId, onboardingResult.Data.SessionId);

        // Old session must be revoked
        var oldSession = await db.UserSessions.FindAsync(oldSessionId);
        Assert.NotNull(oldSession);
        Assert.NotNull(oldSession!.RevokedAt);
        Assert.Equal("OnboardingCompleted", oldSession.RevokedReason);

        // New session must be active
        var newSession = await db.UserSessions.FindAsync(onboardingResult.Data.SessionId);
        Assert.NotNull(newSession);
        Assert.Null(newSession!.RevokedAt);

        // Immediate AcceptTermsAsync succeeds
        var acceptResult = await authService.AcceptTermsAsync(user.Id, "v1.0");
        Assert.True(acceptResult.IsSuccess);

        var updatedUser = await db.Users.FindAsync(user.Id);
        Assert.True(updatedUser!.HasAcceptedTerms);

        // Immediate SessionTimeoutMiddleware check with the new session's claims succeeds (not 401 SESSION_TERMINATED)
        var middleware = new SessionTimeoutMiddleware(
            _ => System.Threading.Tasks.Task.CompletedTask,
            new SessionSettings { InactivityTimeoutInMinutes = 15 });
        var httpContext = new DefaultHttpContext();
        httpContext.Request.Path = "/api/Auth/me";
        httpContext.User = new ClaimsPrincipal(new ClaimsIdentity(new[]
        {
            new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new Claim("sid", onboardingResult.Data.SessionId!.Value.ToString())
        }, "TestAuth"));

        await middleware.InvokeAsync(httpContext, db);
        Assert.Equal(200, httpContext.Response.StatusCode);
    }

    [Fact]
    public async System.Threading.Tasks.Task LoginAsync_SameDeviceOrphanedSessionWithoutRecentPoll_IsReplacedWithoutApproval()
    {
        await using var db = CreateDbContext();
        var user = CreateUser();
        var userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36";
        var deviceInfo = DeviceInfoParser.Parse(userAgent);
        var now = DateTime.UtcNow;

        var orphanedSession = new UserSession
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            RefreshTokenHash = "hash1",
            RefreshTokenExpiry = now.AddDays(7),
            DeviceName = deviceInfo.DeviceName,
            DeviceType = deviceInfo.DeviceType,
            Browser = deviceInfo.Browser,
            OperatingSystem = deviceInfo.OperatingSystem,
            IpAddress = "127.0.0.1",
            CreatedAt = now.AddSeconds(-45),
            LastActivityAt = now.AddSeconds(-45)
        };
        db.Users.Add(user);
        db.UserSessions.Add(orphanedSession);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        var loginResult = await authService.LoginAsync(
            new LoginDTO { Identifier = user.EmployeeNumber, Password = "TempPassword123!" },
            "127.0.0.1",
            userAgent);

        Assert.True(loginResult.IsSuccess);
        Assert.False(loginResult.Data!.RequiresApproval);
        Assert.False(string.IsNullOrWhiteSpace(loginResult.Data.AccessToken));

        var reloadedOrphan = await db.UserSessions.FindAsync(orphanedSession.Id);
        Assert.NotNull(reloadedOrphan!.RevokedAt);
        Assert.Equal("OrphanedSessionReplaced", reloadedOrphan.RevokedReason);
    }

    private sealed class WarmedUpLoginApprovalCache : ILoginApprovalCache
    {
        private readonly MemoryLoginApprovalCache _inner;
        public WarmedUpLoginApprovalCache(IMemoryCache cache, DateTime startedAtUtc)
        {
            _inner = new MemoryLoginApprovalCache(cache);
            CacheStartedAtUtc = startedAtUtc;
        }
        public DateTime CacheStartedAtUtc { get; }
        public IReadOnlyList<PendingLoginApprovalDTO>? GetPendingForUser(Guid userId) => _inner.GetPendingForUser(userId);
        public void SetPendingForUser(Guid userId, IReadOnlyList<PendingLoginApprovalDTO> pending) => _inner.SetPendingForUser(userId, pending);
        public void AddPendingForUser(Guid userId, PendingLoginApprovalDTO item) => _inner.AddPendingForUser(userId, item);
        public void RemovePendingForUser(Guid userId, Guid requestId) => _inner.RemovePendingForUser(userId, requestId);
        public void InvalidatePendingForUser(Guid userId) => _inner.InvalidatePendingForUser(userId);
        public LoginApprovalCacheSnapshot? GetRequestStatus(Guid requestId) => _inner.GetRequestStatus(requestId);
        public void SetRequestStatus(LoginApprovalCacheSnapshot snapshot) => _inner.SetRequestStatus(snapshot);
        public void InvalidateRequestStatus(Guid requestId) => _inner.InvalidateRequestStatus(requestId);
        public void RecordApproverPoll(Guid userId, Guid sessionId, DateTime utcNow) => _inner.RecordApproverPoll(userId, sessionId, utcNow);
        public DateTime? GetLastApproverPollUtc(Guid sessionId) => _inner.GetLastApproverPollUtc(sessionId);
    }

    [Fact]
    public async System.Threading.Tasks.Task LoginAsync_NeverOpenedStarsOrphanedSession_IsReplacedWithoutApproval()
    {
        await using var db = CreateDbContext();
        var user = CreateUser();
        var now = DateTime.UtcNow;

        var neverOpenedSession = new UserSession
        {
            Id = Guid.NewGuid(),
            UserId = user.Id,
            RefreshTokenHash = "hash-dms-only",
            RefreshTokenExpiry = now.AddDays(7),
            DeviceName = "Other Device",
            DeviceType = "Desktop",
            Browser = "Edge",
            OperatingSystem = "Windows",
            IpAddress = "10.0.0.5",
            CreatedAt = now.AddSeconds(-60),
            LastActivityAt = now.AddSeconds(-60)
        };
        db.Users.Add(user);
        db.UserSessions.Add(neverOpenedSession);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var warmedCache = new WarmedUpLoginApprovalCache(memoryCache, now.AddMinutes(-5));
        var (authService, _, _) = CreateAuthService(db, memoryCache, warmedCache);

        var loginResult = await authService.LoginAsync(
            new LoginDTO { Identifier = user.EmployeeNumber, Password = "TempPassword123!" },
            "127.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");

        Assert.True(loginResult.IsSuccess);
        Assert.False(loginResult.Data!.RequiresApproval);

        var reloadedOrphan = await db.UserSessions.FindAsync(neverOpenedSession.Id);
        Assert.NotNull(reloadedOrphan!.RevokedAt);
        Assert.Equal("OrphanedSessionReplaced", reloadedOrphan.RevokedReason);
    }

    [Fact]
    public async System.Threading.Tasks.Task LoginAsync_WhenDevice1PollsApprovals_Device2StillRequiresApproval()
    {
        await using var db = CreateDbContext();
        var user = CreateUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        using var memoryCache = new MemoryCache(new MemoryCacheOptions());
        var (authService, _, _) = CreateAuthService(db, memoryCache);

        // Device 1 logs in and actively polls pending-login-approvals
        var d1 = await authService.LoginAsync(
            new LoginDTO { Identifier = user.EmployeeNumber, Password = "TempPassword123!" },
            "10.0.0.1",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36");
        Assert.True(d1.IsSuccess);
        await authService.GetPendingLoginApprovalsAsync(user.Id, d1.Data!.SessionId);

        // Device 2 logs in from a different device/IP -> must still require approval
        var d2 = await authService.LoginAsync(
            new LoginDTO { Identifier = user.EmployeeNumber, Password = "TempPassword123!" },
            "10.0.0.2",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1");

        Assert.True(d2.IsSuccess);
        Assert.True(d2.Data!.RequiresApproval);
        Assert.NotNull(d2.Data.ApprovalRequestId);
    }
}
