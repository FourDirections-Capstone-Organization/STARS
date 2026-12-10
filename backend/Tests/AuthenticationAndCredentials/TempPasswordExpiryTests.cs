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
using Backend.Modules.Utilities;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>Temporary password lifetime (EC-07, EC-08): NIST SP 800-63B-4 / OWASP ASVS 2.3.</summary>
public class TempPasswordExpiryTests
{
    private const string TempPassword = "Tmp#Pass2345word";
    private const string NewPassword = "Permanent#Pass2345";
    private readonly CapturingEmailQueue _emailQueue = new();

    private static AppDbContext CreateDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);

    private AuthService CreateAuthService(AppDbContext db) =>
        new(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "SuperSecretKeyForTestingPurposes12345!",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7
            }),
            new Mock<IEmailService>().Object,
            new Mock<IAuditLogService>().Object,
            NullLogger<AuthService>.Instance,
            emailQueue: _emailQueue);

    private static User CreateTempPasswordUser(DateTime? expiresAtUtc, bool isPasswordChanged = false)
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-7001",
            Email = "temp.user@example.com",
            FirstName = "Temp",
            LastName = "User",
            Role = UserRole.Coordinator,
            IsActive = true,
            IsDeactivated = false,
            IsEmailVerified = true,
            IsPasswordChanged = isPasswordChanged,
            HasAcceptedTerms = true,
            AllowedSystems = "STARS",
            TempPasswordExpiresAtUtc = expiresAtUtc
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, TempPassword);
        return user;
    }

    private async Task<(AppDbContext Db, AuthService Auth, User User)> SeedAsync(DateTime? expiresAtUtc, bool isPasswordChanged = false)
    {
        var db = CreateDbContext();
        var user = CreateTempPasswordUser(expiresAtUtc, isPasswordChanged);
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return (db, CreateAuthService(db), user);
    }

    [Fact]
    public async Task Login_WithUnexpiredTemporaryPassword_Succeeds_AndStillRequiresPasswordChange()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddHours(23));
        using var _ = db;

        var result = await auth.LoginAndVerifyAsync(_emailQueue, new LoginDTO { Identifier = user.EmployeeNumber, Password = TempPassword });

        Assert.True(result.IsSuccess, result.Message);
        Assert.False(result.Data!.IsPasswordChanged); // frontend sends the employee to /set-password
    }

    [Fact]
    public async Task Login_WithExpiredTemporaryPassword_IsRejectedWithExpiryMessage()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddMinutes(-1));
        using var _ = db;

        var result = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = TempPassword });

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.TemporaryPasswordExpiredMessage, result.Message);
        Assert.Empty(await db.UserSessions.ToListAsync());
        Assert.Empty(await db.MfaChallenges.ToListAsync());
    }

    [Fact]
    public async Task Login_WithWrongPassword_OnExpiredAccount_StaysGeneric()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddMinutes(-1));
        using var _ = db;

        var result = await auth.LoginAsync(new LoginDTO { Identifier = user.EmployeeNumber, Password = "Wrong#Password999" });

        // SEC-09: expiry is only revealed to someone who already knows the password
        Assert.False(result.IsSuccess);
        Assert.DoesNotContain("expired", result.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Login_WithoutExpiry_RemainsBackwardCompatible()
    {
        var (db, auth, user) = await SeedAsync(expiresAtUtc: null);
        using var _ = db;

        var result = await auth.LoginAndVerifyAsync(_emailQueue, new LoginDTO { Identifier = user.EmployeeNumber, Password = TempPassword });

        Assert.True(result.IsSuccess, result.Message);
    }

    [Fact]
    public async Task Login_AfterPermanentPasswordSet_IgnoresStaleExpiry()
    {
        // Defensive: a leftover expiry never locks out someone who already has a permanent password
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddDays(-3), isPasswordChanged: true);
        using var _ = db;

        var result = await auth.LoginAndVerifyAsync(_emailQueue, new LoginDTO { Identifier = user.EmployeeNumber, Password = TempPassword });

        Assert.True(result.IsSuccess, result.Message);
    }

    [Fact]
    public async Task ChangePassword_ClearsExpiry_AndMarksPasswordChanged()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddHours(10));
        using var _ = db;

        var result = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = TempPassword,
            NewPassword = NewPassword,
            ConfirmPassword = NewPassword
        });

        Assert.True(result.IsSuccess, result.Message);
        var updated = await db.Users.SingleAsync(u => u.Id == user.Id);
        Assert.True(updated.IsPasswordChanged);
        Assert.Null(updated.TempPasswordExpiresAtUtc);
    }

    [Fact]
    public async Task ResetPassword_ClearsExpiry_AndMarksPasswordChanged()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddMinutes(-30));
        using var _ = db;
        const string resetToken = "reset-token-for-expiry-test";
        user.PasswordResetToken = TokenHasher.HashToken(resetToken);
        user.PasswordResetTokenExpiry = DateTime.UtcNow.AddHours(1);
        await db.SaveChangesAsync();

        var result = await auth.ResetPasswordAsync(new ResetPasswordDTO
        {
            Token = resetToken,
            NewPassword = NewPassword,
            ConfirmPassword = NewPassword
        });

        Assert.True(result.IsSuccess, result.Message);
        var updated = await db.Users.SingleAsync(u => u.Id == user.Id);
        Assert.True(updated.IsPasswordChanged);
        Assert.Null(updated.TempPasswordExpiresAtUtc);
    }

    [Fact]
    public async Task CompleteOnboarding_WithExpiredTemporaryPassword_IsRejected()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddMinutes(-5));
        using var _ = db;

        var result = await auth.CompleteOnboardingAsync(new CompleteOnboardingDTO
        {
            EmployeeNumber = user.EmployeeNumber,
            CurrentPassword = TempPassword,
            NewPassword = NewPassword
        });

        Assert.False(result.IsSuccess);
        Assert.Equal(AuthService.TemporaryPasswordExpiredMessage, result.Message);
        var unchanged = await db.Users.SingleAsync(u => u.Id == user.Id);
        Assert.False(unchanged.IsPasswordChanged);
    }

    [Fact]
    public async Task CompleteOnboarding_WithValidTemporaryPassword_ClearsExpiry()
    {
        var (db, auth, user) = await SeedAsync(DateTime.UtcNow.AddHours(5));
        using var _ = db;

        var result = await auth.CompleteOnboardingAsync(new CompleteOnboardingDTO
        {
            EmployeeNumber = user.EmployeeNumber,
            CurrentPassword = TempPassword,
            NewPassword = NewPassword
        });

        Assert.True(result.IsSuccess, result.Message);
        var updated = await db.Users.SingleAsync(u => u.Id == user.Id);
        Assert.True(updated.IsPasswordChanged);
        Assert.Null(updated.TempPasswordExpiresAtUtc);
    }
}
