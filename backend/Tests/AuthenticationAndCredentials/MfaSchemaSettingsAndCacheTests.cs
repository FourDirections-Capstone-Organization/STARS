using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 2 of the email OTP MFA refactor: schema, settings clamps and challenge cache.
/// </summary>
public class MfaSchemaSettingsAndCacheTests
{
    [Fact]
    public void MfaSettings_Defaults_MatchNistAndAgencyPolicy()
    {
        var settings = new MfaSettings();

        Assert.True(settings.Enabled);
        Assert.Equal(6, settings.EffectiveOtpLength);
        Assert.Equal(300, settings.EffectiveOtpLifetimeSeconds);
        Assert.Equal(5, settings.EffectiveMaxConsecutiveFailedAttempts);
        Assert.Equal(15, settings.EffectiveLockoutDurationMinutes);
        Assert.Equal(60, settings.EffectiveResendCooldownSeconds);
        Assert.Equal(3, settings.EffectiveMaxResendsPerChallenge);
    }

    [Theory]
    [InlineData(3600, 600)] // EC-4: clamped to the NIST 10-minute ceiling
    [InlineData(601, 600)]
    [InlineData(10, 60)]
    [InlineData(300, 300)]
    public void MfaSettings_OtpLifetime_IsClampedTo60Through600Seconds(int configured, int expected)
    {
        var settings = new MfaSettings { OtpLifetimeSeconds = configured };
        Assert.Equal(expected, settings.EffectiveOtpLifetimeSeconds);
    }

    [Theory]
    [InlineData(1000, 100)]
    [InlineData(0, 1)]
    [InlineData(-5, 1)]
    [InlineData(5, 5)]
    public void MfaSettings_MaxConsecutiveFailures_IsClampedTo1Through100(int configured, int expected)
    {
        var settings = new MfaSettings { MaxConsecutiveFailedAttempts = configured };
        Assert.Equal(expected, settings.EffectiveMaxConsecutiveFailedAttempts);
    }

    [Theory]
    [InlineData(4)]
    [InlineData(8)]
    public void MfaSettings_OtpLength_IsAlwaysSixDigits(int configured)
    {
        var settings = new MfaSettings { OtpLength = configured };
        Assert.Equal(6, settings.EffectiveOtpLength);
    }

    [Fact]
    public void MemoryMfaChallengeCache_StoresUpdatesAndInvalidatesSnapshots()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryMfaChallengeCache(memCache);
        var challengeId = Guid.NewGuid();
        var userId = Guid.NewGuid();
        var now = DateTime.UtcNow;

        Assert.Null(cache.Get(challengeId));

        cache.Set(new MfaChallengeCacheSnapshot(
            challengeId, userId, "token-hash", MfaChallengeStatus.Pending, now.AddSeconds(300), now.AddSeconds(60), 0));

        var pending = cache.Get(challengeId);
        Assert.NotNull(pending);
        Assert.Equal(MfaChallengeStatus.Pending, pending!.Status);
        Assert.Equal("token-hash", pending.ChallengeTokenHash);
        Assert.Equal(userId, pending.UserId);

        // Terminal state stays cached so a replay is rejected without a DB query
        cache.Set(pending with { Status = MfaChallengeStatus.Verified });
        Assert.Equal(MfaChallengeStatus.Verified, cache.Get(challengeId)!.Status);

        cache.Invalidate(challengeId);
        Assert.Null(cache.Get(challengeId));
    }

    [Fact]
    public void MemoryMfaChallengeCache_ExpiredPendingSnapshot_IsStillReadableForFastRejection()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryMfaChallengeCache(memCache);
        var challengeId = Guid.NewGuid();
        var expiredAt = DateTime.UtcNow.AddSeconds(-1);

        cache.Set(new MfaChallengeCacheSnapshot(
            challengeId, Guid.NewGuid(), "hash", MfaChallengeStatus.Pending, expiredAt, expiredAt, 0));

        var snapshot = cache.Get(challengeId);
        Assert.NotNull(snapshot);
        Assert.True(snapshot!.ExpiresAt <= DateTime.UtcNow);
    }

    [Fact]
    public void User_MfaColumns_DefaultToUnlocked()
    {
        var user = new User();
        Assert.Equal(0, user.MfaConsecutiveFailedAttempts);
        Assert.Null(user.MfaLockedUntil);
    }

    [Fact]
    public void AuthResponseDTO_ExposesMfaChallengeFields_AndNoApprovalFields()
    {
        var type = typeof(AuthResponseDTO);

        foreach (var name in new[] { "RequiresMfa", "MfaChallengeId", "MfaChallengeToken", "MaskedEmail", "MfaExpiresAt", "RemainingSeconds", "ResendCooldownSeconds", "SessionId" })
        {
            Assert.NotNull(type.GetProperty(name));
        }

        foreach (var name in new[] { "RequiresApproval", "ApprovalRequestId", "ApprovalToken", "ApprovalExpiresAt" })
        {
            Assert.Null(type.GetProperty(name));
        }
    }

    [Fact]
    public void DatabaseStartupDdl_AddsUserMfaColumns()
    {
        var ddl = DatabaseStartupDdl.StartupDdlSql;
        Assert.Contains("ADD COLUMN IF NOT EXISTS \"MfaConsecutiveFailedAttempts\" integer NOT NULL DEFAULT 0", ddl);
        Assert.Contains("ADD COLUMN IF NOT EXISTS \"MfaLockedUntil\" timestamp with time zone NULL", ddl);
    }

    [Fact]
    public async Task ChangePassword_CancelsPendingMfaChallenges_AndEvictsCache()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"MfaRevoke_{Guid.NewGuid()}")
            .Options;
        await using var db = new AppDbContext(options);

        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = "EMP-MFA-001",
            Username = "mfauser",
            Email = "mfauser@example.com",
            FirstName = "Mfa",
            LastName = "User",
            IsActive = true,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            AllowedSystems = "STARS"
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, "OldPassword123!");
        db.Users.Add(user);

        var now = DateTime.UtcNow;
        var pending = new MfaChallenge
        {
            UserId = user.Id,
            ChallengeTokenHash = "ct",
            OtpCodeHash = "otp",
            ExpiresAt = now.AddSeconds(300),
            ResendAvailableAt = now.AddSeconds(60)
        };
        var verified = new MfaChallenge
        {
            UserId = user.Id,
            ChallengeTokenHash = "ct2",
            OtpCodeHash = "otp2",
            Status = MfaChallengeStatus.Verified,
            ConsumedAt = now,
            ExpiresAt = now.AddSeconds(300),
            ResendAvailableAt = now.AddSeconds(60)
        };
        db.MfaChallenges.AddRange(pending, verified);
        await db.SaveChangesAsync();

        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var mfaCache = new MemoryMfaChallengeCache(memCache);
        mfaCache.Set(new MfaChallengeCacheSnapshot(
            pending.Id, user.Id, "ct", MfaChallengeStatus.Pending, pending.ExpiresAt, pending.ResendAvailableAt, 0));

        var auth = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-key-for-mfa-revocation-tests-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 15,
                RefreshTokenExpirationInDays = 7
            }),
            new Mock<IEmailService>().Object,
            new Mock<IAuditLogService>().Object,
            NullLogger<AuthService>.Instance,
            sessionStateCache: new MemorySessionStateCache(memCache),
            mfaChallengeCache: mfaCache);

        var result = await auth.ChangePasswordAsync(user.Id, new ChangePasswordDTO
        {
            CurrentPassword = "OldPassword123!",
            NewPassword = "N3w-Str0ng-Passphrase!",
            ConfirmPassword = "N3w-Str0ng-Passphrase!"
        });

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal(MfaChallengeStatus.Cancelled, (await db.MfaChallenges.FindAsync(pending.Id))!.Status);
        Assert.Equal(MfaChallengeStatus.Verified, (await db.MfaChallenges.FindAsync(verified.Id))!.Status);
        Assert.Null(mfaCache.Get(pending.Id));
    }
}
