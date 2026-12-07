using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.AuthenticationAndCredentials;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 2 of the MFA trusted device refactor: settings clamps, split-token generation and parsing,
/// constant-time validator checks, the trusted device cache and the schema/contract additions.
/// </summary>
public class TrustedDeviceSettingsAndCacheTests
{
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);

    // ---------------- TrustedDeviceSettings ----------------

    [Fact]
    public void TrustedDeviceSettings_Defaults_MatchStandardsBaseline()
    {
        var settings = new TrustedDeviceSettings();

        Assert.True(settings.Enabled);
        Assert.Equal(30, settings.EffectiveTrustDurationDays);
        Assert.Equal(5, settings.EffectiveMaxDevicesPerUser);
        Assert.True(settings.EnforceDeviceBinding);
        Assert.True(settings.RotateTokenOnUse);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(-10, 1)]
    [InlineData(1, 1)]
    [InlineData(14, 14)]
    [InlineData(30, 30)]
    [InlineData(90, 30)] // OWASP MFA Cheat Sheet: hard-capped lifespan
    [InlineData(int.MaxValue, 30)]
    public void TrustedDeviceSettings_TrustDuration_IsClampedTo1Through30Days(int configured, int expected)
    {
        Assert.Equal(expected, new TrustedDeviceSettings { TrustDurationDays = configured }.EffectiveTrustDurationDays);
    }

    [Theory]
    [InlineData(0, 1)]
    [InlineData(-3, 1)]
    [InlineData(5, 5)]
    [InlineData(20, 20)]
    [InlineData(500, 20)] // OWASP ASVS §3.3: bounded persistent credentials
    public void TrustedDeviceSettings_MaxDevices_IsClampedTo1Through20(int configured, int expected)
    {
        Assert.Equal(expected, new TrustedDeviceSettings { MaxDevicesPerUser = configured }.EffectiveMaxDevicesPerUser);
    }

    [Fact]
    public void TrustedDeviceSettings_BindsFromConfigurationSection()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["TrustedDeviceSettings:Enabled"] = "false",
                ["TrustedDeviceSettings:TrustDurationDays"] = "45",
                ["TrustedDeviceSettings:MaxDevicesPerUser"] = "3",
                ["TrustedDeviceSettings:EnforceDeviceBinding"] = "false",
                ["TrustedDeviceSettings:RotateTokenOnUse"] = "false"
            })
            .Build();

        var settings = configuration.GetSection(TrustedDeviceSettings.SectionName).Get<TrustedDeviceSettings>()!;

        Assert.False(settings.Enabled);
        Assert.Equal(30, settings.EffectiveTrustDurationDays);
        Assert.Equal(3, settings.EffectiveMaxDevicesPerUser);
        Assert.False(settings.EnforceDeviceBinding);
        Assert.False(settings.RotateTokenOnUse);
    }

    [Fact]
    public void TrustedDeviceSettings_AppSettingsJson_DeclaresStandardsDefaults()
    {
        var path = FindBackendFile("appsettings.json");
        var configuration = new ConfigurationBuilder().AddJsonFile(path, optional: false).Build();

        var settings = configuration.GetSection(TrustedDeviceSettings.SectionName).Get<TrustedDeviceSettings>();

        Assert.NotNull(settings);
        Assert.True(settings!.Enabled);
        Assert.Equal(30, settings.TrustDurationDays);
        Assert.Equal(5, settings.MaxDevicesPerUser);
        Assert.True(settings.EnforceDeviceBinding);
        Assert.True(settings.RotateTokenOnUse);
    }

    [Fact]
    public void TrustedDeviceSettings_CookieNames_UseHostPrefixOnHttps()
    {
        // RFC 6265bis §4.1.3.2
        Assert.Equal("__Host-stars_mfa_device", TrustedDeviceSettings.CookieName);
        Assert.StartsWith("__Host-", TrustedDeviceSettings.CookieName);
        Assert.Equal("stars_mfa_device", TrustedDeviceSettings.DevelopmentCookieName);
    }

    // ---------------- TrustedDeviceTokenHelper ----------------

    [Fact]
    public void GenerateToken_ProducesSplitTokenWith128BitSelectorAnd256BitValidator()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();

        Assert.Equal(22, token.Selector.Length);
        Assert.Equal(43, token.Validator.Length);
        Assert.Equal(16, Base64UrlDecode(token.Selector).Length);
        Assert.Equal(32, Base64UrlDecode(token.Validator).Length);
        Assert.Equal($"{token.Selector}.{token.Validator}", token.CookieValue);
        Assert.Equal(TrustedDeviceTokenHelper.CookieValueLength, token.CookieValue.Length);
        Assert.Matches("^[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}$", token.CookieValue);
    }

    [Fact]
    public void GenerateToken_StoresOnlySha256HexOfValidator()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();

        var expected = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token.Validator)));
        Assert.Equal(expected, token.ValidatorHash);
        Assert.Equal(64, token.ValidatorHash.Length);
        Assert.DoesNotContain(token.Validator, token.ValidatorHash);
    }

    [Fact]
    public void GenerateToken_IsUniqueAcrossManyCalls()
    {
        var selectors = new HashSet<string>();
        var validators = new HashSet<string>();

        for (var i = 0; i < 1_000; i++)
        {
            var token = TrustedDeviceTokenHelper.GenerateToken();
            Assert.True(selectors.Add(token.Selector));
            Assert.True(validators.Add(token.Validator));
        }
    }

    [Fact]
    public void GenerateRotatedValidator_KeepsSelectorAndReplacesValidator()
    {
        var original = TrustedDeviceTokenHelper.GenerateToken();

        var rotated = TrustedDeviceTokenHelper.GenerateRotatedValidator(original.Selector);

        Assert.Equal(original.Selector, rotated.Selector);
        Assert.NotEqual(original.Validator, rotated.Validator);
        Assert.NotEqual(original.ValidatorHash, rotated.ValidatorHash);
        Assert.Equal($"{original.Selector}.{rotated.Validator}", rotated.CookieValue);
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(original.Validator, rotated.ValidatorHash));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("not+base64/url=")]
    public void GenerateRotatedValidator_RejectsInvalidSelector(string? selector)
    {
        Assert.Throws<ArgumentException>(() => TrustedDeviceTokenHelper.GenerateRotatedValidator(selector!));
    }

    [Fact]
    public void TryParseCookieValue_RoundTripsGeneratedToken()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();

        Assert.True(TrustedDeviceTokenHelper.TryParseCookieValue(token.CookieValue, out var selector, out var validator));
        Assert.Equal(token.Selector, selector);
        Assert.Equal(token.Validator, validator);
    }

    public static TheoryData<string?> MalformedCookies()
    {
        var valid = TrustedDeviceTokenHelper.GenerateToken().CookieValue;
        return new TheoryData<string?>
        {
            null,
            string.Empty,
            "   ",
            "abc.def",
            valid + "A",                                   // too long
            valid[..^1],                                   // too short
            valid.Replace('.', 'A'),                       // no separator
            valid[..21] + "." + valid[21] + valid[23..],   // separator moved
            "+" + valid[1..],                              // standard Base64 character
            valid[..^1] + "=",                             // padding
            valid[..10] + " " + valid[11..],               // whitespace
            valid[..30] + "." + valid[31..],               // second separator
            valid[..5] + "é" + valid[6..]                  // non-ASCII
        };
    }

    [Theory]
    [MemberData(nameof(MalformedCookies))]
    public void TryParseCookieValue_RejectsMalformedOrTamperedValues(string? raw)
    {
        Assert.False(TrustedDeviceTokenHelper.TryParseCookieValue(raw, out var selector, out var validator));
        Assert.Equal(string.Empty, selector);
        Assert.Equal(string.Empty, validator);
    }

    [Fact]
    public void ValidatorMatches_AcceptsOnlyTheIssuedValidator()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();
        var other = TrustedDeviceTokenHelper.GenerateToken();

        Assert.True(TrustedDeviceTokenHelper.ValidatorMatches(token.Validator, token.ValidatorHash));
        Assert.True(TrustedDeviceTokenHelper.ValidatorMatches(token.Validator, token.ValidatorHash.ToLowerInvariant()));
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(other.Validator, token.ValidatorHash));
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(token.Validator, string.Empty));
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(string.Empty, token.ValidatorHash));
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(null, null));
        Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(token.Validator, token.ValidatorHash[..^2]));
    }

    // ---------------- MemoryTrustedDeviceCache ----------------

    private static TrustedDeviceCacheEntry NewEntry(Guid userId, DateTime? expiresAt = null)
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();
        return new TrustedDeviceCacheEntry(
            Guid.NewGuid(),
            userId,
            token.Selector,
            token.ValidatorHash,
            "Chrome",
            "Windows",
            expiresAt ?? DateTime.UtcNow.AddDays(30));
    }

    [Fact]
    public void Cache_SetThenTryGet_ReturnsEntry()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var entry = NewEntry(Guid.NewGuid());

        cache.Set(entry);

        Assert.True(cache.TryGet(entry.Selector, out var cached));
        Assert.Equal(entry, cached);
        Assert.False(cached.IsRevoked);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("unknown-selector")]
    public void Cache_TryGet_MissesForUnknownSelector(string? selector)
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);

        Assert.False(cache.TryGet(selector!, out var cached));
        Assert.Null(cached);
    }

    [Fact]
    public void Cache_Set_IgnoresAlreadyExpiredEntries()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var entry = NewEntry(Guid.NewGuid(), DateTime.UtcNow.AddSeconds(-1));

        cache.Set(entry);

        Assert.False(cache.TryGet(entry.Selector, out _));
    }

    [Fact]
    public async Task Cache_Entry_ExpiresAtAbsoluteExpiresAt()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var entry = NewEntry(Guid.NewGuid(), DateTime.UtcNow.AddMilliseconds(150));

        cache.Set(entry);
        Assert.True(cache.TryGet(entry.Selector, out _));

        await Task.Delay(400);

        Assert.False(cache.TryGet(entry.Selector, out _));
    }

    [Fact]
    public void Cache_MarkRevoked_KeepsExpiryAndFlagsEntry()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var userId = Guid.NewGuid();
        var entry = NewEntry(userId, DateTime.UtcNow.AddDays(12));
        cache.Set(entry);

        cache.MarkRevoked(entry.Selector, userId);

        Assert.True(cache.TryGet(entry.Selector, out var cached));
        Assert.True(cached.IsRevoked);
        Assert.Equal(entry.ExpiresAt, cached.ExpiresAt);
        Assert.Equal(entry.DeviceId, cached.DeviceId);
    }

    [Fact]
    public void Cache_MarkRevoked_NegativeCachesUnknownSelector()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var userId = Guid.NewGuid();
        var selector = TrustedDeviceTokenHelper.GenerateToken().Selector;
        var expiresAt = DateTime.UtcNow.AddDays(3);

        cache.MarkRevoked(selector, userId, expiresAt);

        Assert.True(cache.TryGet(selector, out var cached));
        Assert.True(cached.IsRevoked);
        Assert.Equal(userId, cached.UserId);
        Assert.Equal(expiresAt, cached.ExpiresAt);
        Assert.Equal(string.Empty, cached.ValidatorHash);
    }

    [Fact]
    public void Cache_MarkRevoked_WithoutExpiry_UsesMaximumTrustDuration()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var selector = TrustedDeviceTokenHelper.GenerateToken().Selector;

        cache.MarkRevoked(selector, Guid.NewGuid());

        Assert.True(cache.TryGet(selector, out var cached));
        Assert.True(cached.IsRevoked);
        Assert.InRange(
            cached.ExpiresAt,
            DateTime.UtcNow.AddDays(TrustedDeviceSettings.MaxTrustDurationDays).AddMinutes(-1),
            DateTime.UtcNow.AddDays(TrustedDeviceSettings.MaxTrustDurationDays).AddMinutes(1));
    }

    [Fact]
    public void Cache_InvalidateUser_RemovesOnlyThatUsersSelectors()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var userA = Guid.NewGuid();
        var userB = Guid.NewGuid();
        var a1 = NewEntry(userA);
        var a2 = NewEntry(userA);
        var b1 = NewEntry(userB);
        cache.Set(a1);
        cache.Set(a2);
        cache.Set(b1);
        cache.MarkRevoked(TrustedDeviceTokenHelper.GenerateToken().Selector, userA);

        cache.InvalidateUser(userA);

        Assert.False(cache.TryGet(a1.Selector, out _));
        Assert.False(cache.TryGet(a2.Selector, out _));
        Assert.True(cache.TryGet(b1.Selector, out _));
    }

    [Fact]
    public void Cache_InvalidateUser_ThenSet_TracksNewSelectors()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var userId = Guid.NewGuid();
        cache.Set(NewEntry(userId));
        cache.InvalidateUser(userId);
        cache.InvalidateUser(userId); // second call is a no-op

        var fresh = NewEntry(userId);
        cache.Set(fresh);
        Assert.True(cache.TryGet(fresh.Selector, out _));

        cache.InvalidateUser(userId);
        Assert.False(cache.TryGet(fresh.Selector, out _));
    }

    [Fact]
    public void Cache_Set_ReplacingEntry_KeepsSelectorIndexed()
    {
        using var memCache = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memCache);
        var userId = Guid.NewGuid();
        var entry = NewEntry(userId);
        cache.Set(entry);

        // Rotation replaces the cached validator hash under the same selector.
        var rotated = entry with { ValidatorHash = TrustedDeviceTokenHelper.GenerateRotatedValidator(entry.Selector).ValidatorHash };
        cache.Set(rotated);

        Assert.True(cache.TryGet(entry.Selector, out var cached));
        Assert.Equal(rotated.ValidatorHash, cached.ValidatorHash);

        cache.InvalidateUser(userId);
        Assert.False(cache.TryGet(entry.Selector, out _));
    }

    // ---------------- Contract (DTOs) ----------------

    [Fact]
    public void AuthResponseDto_NeverSerializesRawCookieOrClearFlag()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();
        var dto = new AuthResponseDTO
        {
            TrustedDeviceUsed = true,
            TrustedDeviceExpiresAt = DateTime.UtcNow.AddDays(30),
            IssuedTrustedDeviceCookieValue = token.CookieValue,
            ClearTrustedDeviceCookie = true
        };

        var json = JsonSerializer.Serialize(dto, WebJson);

        Assert.DoesNotContain(token.CookieValue, json);
        Assert.DoesNotContain(token.Validator, json);
        Assert.DoesNotContain(token.Selector, json);
        Assert.DoesNotContain("issuedTrustedDeviceCookieValue", json);
        Assert.DoesNotContain("clearTrustedDeviceCookie", json);
        Assert.Contains("\"trustedDeviceUsed\":true", json);
        Assert.Contains("\"trustedDeviceExpiresAt\":", json);
    }

    [Fact]
    public void AuthResponseDto_DefaultsAreBackwardCompatible()
    {
        var json = JsonSerializer.Serialize(new AuthResponseDTO(), WebJson);

        Assert.Contains("\"trustedDeviceUsed\":false", json);
        Assert.DoesNotContain("trustedDeviceExpiresAt", json);
    }

    [Fact]
    public void MfaVerifyRequestDto_RememberDevice_IsOptInAndDefaultsToFalse()
    {
        var legacy = JsonSerializer.Deserialize<MfaVerifyRequestDTO>(
            "{\"challengeId\":\"" + Guid.NewGuid() + "\",\"challengeToken\":\"t\",\"code\":\"123456\",\"method\":\"totp\"}",
            WebJson)!;
        var optedIn = JsonSerializer.Deserialize<MfaVerifyRequestDTO>(
            "{\"challengeId\":\"" + Guid.NewGuid() + "\",\"challengeToken\":\"t\",\"code\":\"123456\",\"method\":\"totp\",\"rememberDevice\":true}",
            WebJson)!;

        Assert.False(new MfaVerifyRequestDTO().RememberDevice);
        Assert.False(legacy.RememberDevice);
        Assert.True(optedIn.RememberDevice);
    }

    [Fact]
    public void TrustedDeviceItemDto_NeverExposesSelectorOrValidatorHash()
    {
        var properties = typeof(TrustedDeviceItemDTO).GetProperties().Select(p => p.Name).ToArray();

        Assert.DoesNotContain("Selector", properties);
        Assert.DoesNotContain("ValidatorHash", properties);
        Assert.Contains("IsCurrentDevice", properties);
        Assert.Contains("ExpiresAt", properties);
        Assert.Contains("LastUsedAt", properties);

        var list = new TrustedDevicesListResponseDTO { MaxTrustedDevices = 5, TrustDurationDays = 30 };
        Assert.Empty(list.Devices);
    }

    // ---------------- Schema ----------------

    private static AppDbContext CreateNpgsqlModelContext() =>
        // Never opens a connection: only the model metadata is inspected.
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=model_only")
            .Options);

    [Fact]
    public void Schema_TrustedDevices_HasUniqueSelectorAndCompositeUserIndex()
    {
        using var db = CreateNpgsqlModelContext();
        var entity = db.Model.FindEntityType(typeof(TrustedDevice))!;

        Assert.Equal("TrustedDevices", entity.GetTableName());

        var selectorIndex = Assert.Single(entity.GetIndexes(), i => i.GetDatabaseName() == "IX_TrustedDevices_Selector");
        Assert.True(selectorIndex.IsUnique);
        Assert.Equal(new[] { nameof(TrustedDevice.Selector) }, selectorIndex.Properties.Select(p => p.Name));

        var userIndex = Assert.Single(entity.GetIndexes(), i => i.GetDatabaseName() == "IX_TrustedDevices_UserId_RevokedAt_ExpiresAt");
        Assert.False(userIndex.IsUnique);
        Assert.Equal(
            new[] { nameof(TrustedDevice.UserId), nameof(TrustedDevice.RevokedAt), nameof(TrustedDevice.ExpiresAt) },
            userIndex.Properties.Select(p => p.Name));

        var fk = Assert.Single(entity.GetForeignKeys());
        Assert.Equal(typeof(User), fk.PrincipalEntityType.ClrType);
        Assert.Equal(DeleteBehavior.Cascade, fk.DeleteBehavior);
    }

    [Theory]
    [InlineData(nameof(TrustedDevice.Selector), 64, false)]
    [InlineData(nameof(TrustedDevice.ValidatorHash), 128, false)]
    [InlineData(nameof(TrustedDevice.DeviceName), 120, false)]
    [InlineData(nameof(TrustedDevice.DeviceType), 30, false)]
    [InlineData(nameof(TrustedDevice.Browser), 60, false)]
    [InlineData(nameof(TrustedDevice.OperatingSystem), 60, false)]
    [InlineData(nameof(TrustedDevice.IpAddress), 64, true)]
    [InlineData(nameof(TrustedDevice.Location), 160, false)]
    [InlineData(nameof(TrustedDevice.RevokedReason), 60, true)]
    public void Schema_TrustedDevices_ColumnLengthsMatchSessionConventions(string property, int maxLength, bool nullable)
    {
        using var db = CreateNpgsqlModelContext();
        var column = db.Model.FindEntityType(typeof(TrustedDevice))!.FindProperty(property)!;

        Assert.Equal(maxLength, column.GetMaxLength());
        Assert.Equal(nullable, column.IsNullable);
    }

    [Fact]
    public async Task Schema_TrustedDevices_PersistsAndQueriesBySelector()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"TrustedDeviceSchema_{Guid.NewGuid()}")
            .Options;
        await using var db = new AppDbContext(options);
        var userId = Guid.NewGuid();
        var token = TrustedDeviceTokenHelper.GenerateToken();
        var now = DateTime.UtcNow;

        db.TrustedDevices.Add(new TrustedDevice
        {
            UserId = userId,
            Selector = token.Selector,
            ValidatorHash = token.ValidatorHash,
            DeviceName = "Chrome on Windows",
            Browser = "Chrome",
            OperatingSystem = "Windows",
            CreatedAt = now,
            LastUsedAt = now,
            ExpiresAt = now.AddDays(30)
        });
        await db.SaveChangesAsync();

        var stored = await db.TrustedDevices.AsNoTracking().SingleAsync(d => d.Selector == token.Selector);
        Assert.Equal(userId, stored.UserId);
        Assert.Equal(token.ValidatorHash, stored.ValidatorHash);
        Assert.Null(stored.RevokedAt);
        Assert.Null(stored.RevokedReason);
        Assert.True(TrustedDeviceTokenHelper.ValidatorMatches(token.Validator, stored.ValidatorHash));
    }

    // ---------------- Helpers ----------------

    private static byte[] Base64UrlDecode(string value)
    {
        var base64 = value.Replace('-', '+').Replace('_', '/');
        base64 = base64.PadRight(base64.Length + (4 - base64.Length % 4) % 4, '=');
        return Convert.FromBase64String(base64);
    }

    private static string FindBackendFile(string fileName)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, fileName);
            if (File.Exists(candidate) && File.Exists(Path.Combine(dir.FullName, "Backend.csproj")))
                return candidate;
            dir = dir.Parent;
        }

        throw new FileNotFoundException($"Could not locate backend {fileName}.");
    }
}
