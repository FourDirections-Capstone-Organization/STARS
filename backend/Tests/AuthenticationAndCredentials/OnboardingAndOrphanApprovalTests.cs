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
    private readonly CapturingEmailQueue _emailQueue = new();

    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private (AuthService Service, MemorySessionStateCache SessionCache) CreateAuthService(
        AppDbContext db,
        IMemoryCache memoryCache)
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
        var auditMock = new Mock<IAuditLogService>();
        var emailMock = new Mock<IEmailService>();

        var service = new AuthService(
            db,
            jwtSettings,
            emailMock.Object,
            auditMock.Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: sessionCache,
            emailQueue: _emailQueue);

        return (service, sessionCache);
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
        var (authService, sessionCache) = CreateAuthService(db, memoryCache);

        // Initial login with temporary password creates temporary session
        var initialLogin = await authService.LoginAndVerifyAsync(
            _emailQueue,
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
}
