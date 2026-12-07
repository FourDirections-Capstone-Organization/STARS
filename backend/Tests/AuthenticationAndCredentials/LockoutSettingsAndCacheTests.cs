using System.Text.Json;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.Email;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 2 of the incremental login lockout refactor: settings clamps, tier mapping,
/// the login lockout cache, the security alert email and the contract/schema additions.
/// </summary>
public class LockoutSettingsAndCacheTests
{
    // ---------------- LockoutSettings ----------------

    [Fact]
    public void LockoutSettings_Defaults_MatchStandardsBaseline()
    {
        var settings = new LockoutSettings();

        Assert.Equal(5, settings.EffectiveAttemptsPerTier);
        Assert.Equal(new[] { 15, 30, 60 }, settings.EffectiveTierDurationsMinutes);
        Assert.Equal(24, settings.EffectiveTierResetWindowHours);
        Assert.Equal(3, settings.EffectivePersistentRetryLogThreshold);
    }

    [Theory]
    [InlineData(1, 3)]
    [InlineData(-4, 3)]
    [InlineData(5, 5)]
    [InlineData(10, 10)]
    [InlineData(50, 10)] // PCI DSS v4.0 Req 8.3.4: never more than 10 attempts
    public void LockoutSettings_AttemptsPerTier_IsClampedTo3Through10(int configured, int expected)
    {
        Assert.Equal(expected, new LockoutSettings { AttemptsPerTier = configured }.EffectiveAttemptsPerTier);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(24, 24)]
    [InlineData(1000, 168)]
    public void LockoutSettings_TierResetWindow_IsClampedTo1Through168Hours(int configured, int expected)
    {
        Assert.Equal(expected, new LockoutSettings { TierResetWindowHours = configured }.EffectiveTierResetWindowHours);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(3, 3)]
    [InlineData(99, 20)]
    public void LockoutSettings_PersistentRetryThreshold_IsClampedTo1Through20(int configured, int expected)
    {
        Assert.Equal(expected, new LockoutSettings { PersistentRetryLogThreshold = configured }.EffectivePersistentRetryLogThreshold);
    }

    [Fact]
    public void LockoutSettings_TierDurations_AreClampedAndEmptyFallsBackToDefault()
    {
        Assert.Equal(new[] { 1, 30, 1440 }, new LockoutSettings { TierDurationsMinutes = [0, 30, 9999] }.EffectiveTierDurationsMinutes);
        Assert.Equal(new[] { 15, 30, 60 }, new LockoutSettings { TierDurationsMinutes = [] }.EffectiveTierDurationsMinutes);
        Assert.Equal(new[] { 15, 30, 60 }, new LockoutSettings { TierDurationsMinutes = null }.EffectiveTierDurationsMinutes);
    }

    [Theory]
    [InlineData(1, 15)]
    [InlineData(2, 30)]
    [InlineData(3, 60)]
    [InlineData(4, 60)] // ceiling: backoff never grows past the last tier
    [InlineData(25, 60)]
    [InlineData(0, 15)] // defensive: tier below 1 behaves as tier 1
    [InlineData(-3, 15)]
    public void LockoutSettings_GetLockoutDurationMinutes_MapsTiersWithCeiling(int tier, int expectedMinutes)
    {
        Assert.Equal(expectedMinutes, new LockoutSettings().GetLockoutDurationMinutes(tier));
    }

    [Fact]
    public void LockoutSettings_BindsFromConfiguration_ReplacingDefaultTiersInsteadOfAppending()
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["LockoutSettings:AttemptsPerTier"] = "4",
                ["LockoutSettings:TierDurationsMinutes:0"] = "10",
                ["LockoutSettings:TierDurationsMinutes:1"] = "20",
                ["LockoutSettings:TierResetWindowHours"] = "12",
                ["LockoutSettings:PersistentRetryLogThreshold"] = "5"
            })
            .Build();

        var services = new ServiceCollection();
        services.Configure<LockoutSettings>(config.GetSection(LockoutSettings.SectionName));
        using var provider = services.BuildServiceProvider();
        var settings = provider.GetRequiredService<IOptions<LockoutSettings>>().Value;

        Assert.Equal(4, settings.EffectiveAttemptsPerTier);
        Assert.Equal(new[] { 10, 20 }, settings.EffectiveTierDurationsMinutes);
        Assert.Equal(20, settings.GetLockoutDurationMinutes(3));
        Assert.Equal(12, settings.EffectiveTierResetWindowHours);
        Assert.Equal(5, settings.EffectivePersistentRetryLogThreshold);
    }

    [Fact]
    public void LockoutSettings_MissingSection_UsesDefaults()
    {
        var services = new ServiceCollection();
        services.Configure<LockoutSettings>(new ConfigurationBuilder().Build().GetSection(LockoutSettings.SectionName));
        using var provider = services.BuildServiceProvider();
        var settings = provider.GetRequiredService<IOptions<LockoutSettings>>().Value;

        Assert.Equal(5, settings.EffectiveAttemptsPerTier);
        Assert.Equal(new[] { 15, 30, 60 }, settings.EffectiveTierDurationsMinutes);
    }

    // ---------------- MemoryLoginLockoutCache ----------------

    private static MemoryLoginLockoutCache CreateCache() => new(new MemoryCache(new MemoryCacheOptions()));

    private static User CreateUser(string employeeNumber = "EMP-1001", string email = "juan.delacruz@speedex.com", string? username = "jdelacruz") =>
        new()
        {
            EmployeeNumber = employeeNumber,
            Email = email,
            Username = username,
            FirstName = "Juan",
            LastName = "Dela Cruz",
            PasswordHash = "hash"
        };

    [Fact]
    public void Cache_Miss_ReturnsFalse()
    {
        var cache = CreateCache();

        Assert.False(cache.TryGet("EMP-1001", out var entry));
        Assert.Null(entry);
        Assert.False(cache.TryGet("", out _));
        Assert.False(cache.TryGet("   ", out _));
    }

    [Fact]
    public void Cache_Set_HitsByEmployeeNumberEmailAndUsername_CaseAndWhitespaceInsensitive()
    {
        var cache = CreateCache();
        var user = CreateUser();
        var end = DateTime.UtcNow.AddMinutes(15);

        cache.Set(user, end, 1);

        foreach (var identifier in new[] { "EMP-1001", " emp-1001 ", "JUAN.DELACRUZ@SPEEDEX.COM", "jdelacruz", "JDelaCruz  " })
        {
            Assert.True(cache.TryGet(identifier, out var entry), $"Expected a hit for '{identifier}'");
            Assert.Equal(user.Id, entry.UserId);
            Assert.Equal(end, entry.LockoutEndUtc);
            Assert.Equal(1, entry.LockoutTier);
        }

        Assert.False(cache.TryGet("EMP-2002", out _));
    }

    [Fact]
    public void Cache_Set_WithoutUsername_StillCachesEmployeeNumberAndEmail()
    {
        var cache = CreateCache();
        var user = CreateUser(username: null);

        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);

        Assert.True(cache.TryGet("EMP-1001", out _));
        Assert.True(cache.TryGet("juan.delacruz@speedex.com", out _));
    }

    [Fact]
    public void Cache_Set_WithPastOrCurrentEnd_IsIgnored()
    {
        var cache = CreateCache();
        var user = CreateUser();

        cache.Set(user, DateTime.UtcNow.AddSeconds(-1), 1);

        Assert.False(cache.TryGet("EMP-1001", out _));
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id));
    }

    [Fact]
    public async Task Cache_Entry_ExpiresAtLockoutEnd()
    {
        var cache = CreateCache();
        var user = CreateUser();

        cache.Set(user, DateTime.UtcNow.AddMilliseconds(150), 1);
        Assert.True(cache.TryGet("EMP-1001", out _));

        await Task.Delay(400);

        Assert.False(cache.TryGet("EMP-1001", out _));
        Assert.False(cache.TryGet("jdelacruz", out _));
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id));
    }

    [Fact]
    public void Cache_Invalidate_RemovesAllIdentifiersOfThatUserOnly()
    {
        var cache = CreateCache();
        var locked = CreateUser();
        var other = CreateUser("EMP-2002", "maria.santos@speedex.com", "msantos");
        var end = DateTime.UtcNow.AddMinutes(15);

        cache.Set(locked, end, 2);
        cache.Set(other, end, 1);
        cache.Invalidate(locked.Id);

        Assert.False(cache.TryGet("EMP-1001", out _));
        Assert.False(cache.TryGet("juan.delacruz@speedex.com", out _));
        Assert.False(cache.TryGet("jdelacruz", out _));
        Assert.True(cache.TryGet("EMP-2002", out var remaining));
        Assert.Equal(other.Id, remaining.UserId);
    }

    [Fact]
    public void Cache_Invalidate_UnknownUser_IsNoOp()
    {
        var cache = CreateCache();
        cache.Invalidate(Guid.NewGuid());
    }

    [Fact]
    public void Cache_Set_NewTier_ReplacesEntryOnEveryIdentifier()
    {
        var cache = CreateCache();
        var user = CreateUser();

        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);
        var tier2End = DateTime.UtcNow.AddMinutes(30);
        cache.Set(user, tier2End, 2);

        Assert.True(cache.TryGet("juan.delacruz@speedex.com", out var entry));
        Assert.Equal(2, entry.LockoutTier);
        Assert.Equal(tier2End, entry.LockoutEndUtc);
    }

    [Fact]
    public void Cache_Set_ChangedUsername_DropsTheStaleIdentifier()
    {
        var cache = CreateCache();
        var user = CreateUser();
        var end = DateTime.UtcNow.AddMinutes(15);

        cache.Set(user, end, 1);
        user.Username = "juan.dc";
        cache.Set(user, end, 1);

        Assert.False(cache.TryGet("jdelacruz", out _));
        Assert.True(cache.TryGet("juan.dc", out _));
        cache.Invalidate(user.Id);
        Assert.False(cache.TryGet("juan.dc", out _));
    }

    [Fact]
    public void Cache_PersistentRetry_ReturnsTrueExactlyOncePerWindowAtThreshold()
    {
        var cache = CreateCache();
        var user = CreateUser();
        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);

        var results = Enumerable.Range(0, 100)
            .Select(_ => cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3))
            .ToList();

        Assert.Equal(1, results.Count(r => r));
        Assert.True(results[2]); // the 3rd blocked attempt is the one that triggers the audit entry
    }

    [Fact]
    public async Task Cache_PersistentRetry_IsThreadSafe_UnderConcurrentBursts()
    {
        var cache = CreateCache();
        var user = CreateUser();
        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);
        var hits = 0;

        await Task.WhenAll(Enumerable.Range(0, 500).Select(_ => Task.Run(() =>
        {
            if (cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3))
                Interlocked.Increment(ref hits);
        })));

        Assert.Equal(1, hits);
    }

    [Fact]
    public void Cache_PersistentRetry_ResetsForNewWindow_ButNotWhenSameLockoutIsRewarmed()
    {
        var cache = CreateCache();
        var user = CreateUser();
        var tier1End = DateTime.UtcNow.AddMinutes(15);
        cache.Set(user, tier1End, 1);

        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));

        // Re-warming the same lockout from the database must not restart the count.
        cache.Set(user, tier1End, 1);
        Assert.True(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));

        // A new lockout window starts from zero again.
        cache.Set(user, DateTime.UtcNow.AddMinutes(30), 2);
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));
        Assert.True(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 3));
    }

    [Fact]
    public void Cache_PersistentRetry_UnknownOrInvalidatedUser_ReturnsFalse()
    {
        var cache = CreateCache();
        var user = CreateUser();

        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(Guid.NewGuid(), 1));

        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);
        cache.Invalidate(user.Id);
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 1));
    }

    [Fact]
    public void Cache_PersistentRetry_ThresholdBelowOne_IsTreatedAsOne()
    {
        var cache = CreateCache();
        var user = CreateUser();
        cache.Set(user, DateTime.UtcNow.AddMinutes(15), 1);

        Assert.True(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 0));
        Assert.False(cache.RecordBlockedAttemptAndShouldLogPersistentRetry(user.Id, 0));
    }

    // ---------------- Security alert email ----------------

    private static EmailService CreateEmailService() =>
        new(Options.Create(new SmtpSettings()), NullLogger<EmailService>.Instance, new ConfigurationBuilder().Build());

    [Fact]
    public void CreateLoginLockoutAlert_BuildsQueueItemWithContext()
    {
        var occurredAt = new DateTime(2026, 12, 7, 9, 30, 0, DateTimeKind.Utc);
        var item = EmailQueueItem.CreateLoginLockoutAlert(
            "user@example.com", "User", 5, 2, 30, "Chrome on Windows", "203.0.113.7", occurredAt);

        Assert.Equal(EmailJobKind.LoginLockoutSecurityAlert, item.Kind);
        Assert.Equal(5, (int)item.Kind);
        Assert.Equal("user@example.com", item.ToEmail);
        Assert.Equal(EmailService.LoginLockoutAlertEmailSubject, item.Title);
        Assert.Equal(5, item.FailedAttempts);
        Assert.Equal(2, item.LockoutTier);
        Assert.Equal(30, item.LockoutDurationMinutes);
        Assert.Equal("Chrome on Windows", item.DeviceName);
        Assert.Equal("203.0.113.7", item.IpAddress);
        Assert.Equal(occurredAt, item.OccurredAtUtc);
        Assert.Null(item.TokenOrPassword);
        Assert.Contains("LoginLockoutSecurityAlert", item.ToString());
    }

    [Fact]
    public void BuildLoginLockoutAlertEmail_ContainsContextAndRemediation_WithoutSecrets()
    {
        var occurredAt = new DateTime(2026, 12, 7, 9, 30, 0, DateTimeKind.Utc);
        var (subject, html) = CreateEmailService().BuildLoginLockoutAlertEmail(
            "Juan Dela Cruz", 5, 1, 15, "Chrome on Windows", "203.0.113.7", occurredAt);

        Assert.Equal(EmailService.LoginLockoutAlertEmailSubject, subject);
        Assert.Contains("Juan Dela Cruz", html);
        Assert.Contains("5 consecutive failed sign-in attempts", html);
        Assert.Contains("temporarily locked for 15 minutes", html);
        Assert.Contains("Tier 1", html);
        Assert.Contains("203.0.113.7", html);
        Assert.Contains("Chrome on Windows", html);
        Assert.Contains("December 7, 2026 at 09:30 UTC", html);
        Assert.Contains("Forgot Password", html);
        Assert.Contains("Manager", html);
        Assert.DoesNotContain("PasswordHash", html);
    }

    [Fact]
    public void BuildLoginLockoutAlertEmail_UsesDefaultsAndHtmlEncodesUntrustedInput()
    {
        var (_, defaults) = CreateEmailService().BuildLoginLockoutAlertEmail("", 0, 0, 1, "", "", DateTime.UtcNow);
        Assert.Contains("STARS User", defaults);
        Assert.Contains("Unknown Device", defaults);
        Assert.Contains("Unavailable", defaults);
        Assert.Contains("1 minute", defaults);
        Assert.Contains("Tier 1", defaults);

        var (_, encoded) = CreateEmailService().BuildLoginLockoutAlertEmail(
            "<b>Eve</b>", 5, 1, 15, "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", DateTime.UtcNow);
        Assert.DoesNotContain("<script>", encoded);
        Assert.DoesNotContain("<img src=x", encoded);
        Assert.DoesNotContain("<b>Eve</b>", encoded);
        Assert.Contains("&lt;script&gt;", encoded);
    }

    [Fact]
    public async Task Worker_DispatchesLoginLockoutAlertJob()
    {
        var queue = new EmailBackgroundQueue(capacity: 10);
        var emailServiceMock = new Mock<IEmailService>();
        var delivered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var occurredAt = DateTime.UtcNow;

        emailServiceMock
            .Setup(s => s.SendLoginLockoutAlertEmailAsync("user@example.com", "User", 5, 3, 60, "Firefox on Linux", "198.51.100.4", occurredAt))
            .Returns(() =>
            {
                delivered.TrySetResult(true);
                return Task.CompletedTask;
            });

        var services = new ServiceCollection();
        services.AddScoped(_ => emailServiceMock.Object);
        using var provider = services.BuildServiceProvider();
        var worker = new EmailBackgroundWorker(queue, provider.GetRequiredService<IServiceScopeFactory>(), NullLogger<EmailBackgroundWorker>.Instance);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        await worker.StartAsync(cts.Token);
        await queue.EnqueueAsync(
            EmailQueueItem.CreateLoginLockoutAlert("user@example.com", "User", 5, 3, 60, "Firefox on Linux", "198.51.100.4", occurredAt),
            cts.Token);

        var completed = await Task.WhenAny(delivered.Task, Task.Delay(7000, cts.Token));
        await worker.StopAsync(CancellationToken.None);

        Assert.Same(delivered.Task, completed);
        emailServiceMock.Verify(s => s.SendTaskNotificationEmailAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>()), Times.Never);
    }

    // ---------------- Contract & model additions ----------------

    [Fact]
    public void User_NewLockoutFields_DefaultToUnlocked()
    {
        var user = new User();

        Assert.Null(user.LockoutEndUtc);
        Assert.Equal(0, user.LockoutTier);
        Assert.Null(user.LastFailedLoginAt);
    }

    [Fact]
    public void ApiResponseDTO_LockoutFields_AreOmittedWhenNull_AndSerializedWhenSet()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);

        var plain = JsonSerializer.Serialize(ApiResponseDTO<object>.Failure("Invalid credentials"), options);
        Assert.DoesNotContain("lockoutEndUtc", plain);
        Assert.DoesNotContain("lockoutTier", plain);

        var end = new DateTime(2026, 12, 7, 10, 0, 0, DateTimeKind.Utc);
        var locked = ApiResponseDTO<object>.Failure("Locked", "AUTH_LOCKED_OUT");
        locked.RetryAfterSeconds = 900;
        locked.LockoutEndUtc = end;
        locked.LockoutTier = 1;

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(locked, options));
        Assert.Equal("AUTH_LOCKED_OUT", doc.RootElement.GetProperty("code").GetString());
        Assert.Equal(900, doc.RootElement.GetProperty("retryAfterSeconds").GetInt32());
        Assert.Equal(end, doc.RootElement.GetProperty("lockoutEndUtc").GetDateTime().ToUniversalTime());
        Assert.Equal(1, doc.RootElement.GetProperty("lockoutTier").GetInt32());
    }

    [Fact]
    public void UserResponseDTO_IsTemporarilyLocked_ReflectsLockoutEnd()
    {
        Assert.False(new UserResponseDTO().IsTemporarilyLocked);
        Assert.False(new UserResponseDTO { LockoutEndUtc = DateTime.UtcNow.AddMinutes(-1) }.IsTemporarilyLocked);
        Assert.True(new UserResponseDTO { LockoutEndUtc = DateTime.UtcNow.AddMinutes(10), LockoutTier = 1 }.IsTemporarilyLocked);

        var json = JsonSerializer.Serialize(
            new UserResponseDTO { LockoutEndUtc = DateTime.UtcNow.AddMinutes(10), LockoutTier = 2 },
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        Assert.Contains("\"isTemporarilyLocked\":true", json);
        Assert.Contains("\"lockoutTier\":2", json);
    }
}
