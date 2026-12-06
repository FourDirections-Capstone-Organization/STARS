using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

public class LoginPerformanceOptimizationTests
{
    private readonly CapturingEmailQueue _emailQueue = new();

    private static AppDbContext CreateDbContext()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options;
        return new AppDbContext(options);
    }

    private AuthService CreateAuthService(AppDbContext db, IAuditLogService? auditLogService = null)
    {
        var mockEmail = new Mock<IEmailService>();
        var audit = auditLogService ?? new Mock<IAuditLogService>().Object;
        var jwtOptions = Options.Create(new JwtSettings
        {
            SecretKey = "SuperSecretKeyForTestingPurposes12345!",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        });
        return new AuthService(
            db,
            jwtOptions,
            mockEmail.Object,
            audit,
            NullLogger<AuthService>.Instance,
            emailQueue: _emailQueue);
    }

    private static User CreateTestUser(string password = "Password123!")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-2026-01",
            Email = "juan.delacruz@example.com",
            Username = "juandc",
            FirstName = "Juan",
            MiddleName = "Santos",
            LastName = "Dela Cruz",
            Suffix = "Jr.",
            ContactNumber = "09171234567",
            IsActive = true,
            IsDeactivated = false,
            IsPasswordChanged = true,
            IsEmailVerified = true,
            HasAcceptedTerms = true,
            AllowedSystems = "STARS,DMS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, password);
        return user;
    }

    [Fact]
    public async Task LoginAsync_ReturnsProfileFieldsInAuthResponseDTO()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var authService = CreateAuthService(db);
        var result = await authService.LoginAndVerifyAsync(_emailQueue, new LoginDTO
        {
            Identifier = user.EmployeeNumber,
            Password = "Password123!"
        });

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal("Juan", result.Data.FirstName);
        Assert.Equal("Santos", result.Data.MiddleName);
        Assert.Equal("Dela Cruz", result.Data.LastName);
        Assert.Equal("Jr.", result.Data.Suffix);
        Assert.Equal("09171234567", result.Data.ContactNumber);
        Assert.Equal("STARS,DMS", result.Data.AllowedSystems);
    }

    [Fact]
    public async Task RefreshTokenAsync_ReturnsProfileFieldsInAuthResponseDTO()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var authService = CreateAuthService(db);
        var loginResult = await authService.LoginAndVerifyAsync(_emailQueue, new LoginDTO
        {
            Identifier = user.EmployeeNumber,
            Password = "Password123!"
        });
        Assert.True(loginResult.IsSuccess);

        var refreshResult = await authService.RefreshTokenAsync(loginResult.Data!.RefreshToken);

        Assert.True(refreshResult.IsSuccess);
        Assert.NotNull(refreshResult.Data);
        Assert.Equal("Juan", refreshResult.Data.FirstName);
        Assert.Equal("Santos", refreshResult.Data.MiddleName);
        Assert.Equal("Dela Cruz", refreshResult.Data.LastName);
        Assert.Equal("Jr.", refreshResult.Data.Suffix);
        Assert.Equal("09171234567", refreshResult.Data.ContactNumber);
        Assert.Equal("STARS,DMS", refreshResult.Data.AllowedSystems);
    }

    [Theory]
    [InlineData("emp-2026-01")]
    [InlineData("EMP-2026-01")]
    [InlineData("JUAN.DELACRUZ@EXAMPLE.COM")]
    [InlineData("JUANDC")]
    public async Task LoginAsync_CaseInsensitiveIdentifierLookup_Succeeds(string identifier)
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var authService = CreateAuthService(db);
        var result = await authService.LoginAndVerifyAsync(_emailQueue, new LoginDTO
        {
            Identifier = identifier,
            Password = "Password123!"
        });

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);
        Assert.Equal(user.Id, result.Data.UserId);
    }

    [Fact]
    public void DatabaseStartupDdl_ContainsAuthFunctionalAndPartialIndexes()
    {
        Assert.Contains("IX_Users_Lower_EmployeeNumber", DatabaseStartupDdl.StartupDdlSql);
        Assert.Contains("IX_Users_Lower_Email", DatabaseStartupDdl.StartupDdlSql);
        Assert.Contains("IX_Users_Lower_Username", DatabaseStartupDdl.StartupDdlSql);
        Assert.Contains("IX_Users_RefreshToken", DatabaseStartupDdl.StartupDdlSql);
    }

    [Fact]
    public async Task LoginAsync_PersistsRefreshTokenActivityAndAuditLogInSingleSave()
    {
        using var db = CreateDbContext();
        var user = CreateTestUser();
        db.Users.Add(user);
        await db.SaveChangesAsync();

        var auditService = new AuditLogService(db, NullLogger<AuditLogService>.Instance);
        var authService = CreateAuthService(db, auditService);

        var result = await authService.LoginAndVerifyAsync(_emailQueue, new LoginDTO
        {
            Identifier = user.EmployeeNumber,
            Password = "Password123!"
        }, ipAddress: "203.0.113.10");

        Assert.True(result.IsSuccess);
        Assert.NotNull(result.Data);

        var savedUser = await db.Users.FindAsync(user.Id);
        Assert.NotNull(savedUser);
        Assert.NotNull(savedUser!.RefreshToken);
        Assert.NotEqual(result.Data.RefreshToken, savedUser.RefreshToken);
        Assert.NotNull(savedUser.LastActivityAt);

        var auditEntry = await db.AuditLogs.FirstOrDefaultAsync(a => a.UserId == user.Id && a.ActionType == AuditActionType.Login);
        Assert.NotNull(auditEntry);
        Assert.Equal("203.0.113.10", auditEntry!.IpAddress);
    }
}
