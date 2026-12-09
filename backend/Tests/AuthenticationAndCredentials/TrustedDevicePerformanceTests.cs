using System.Diagnostics;
using System.Reflection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit.Abstractions;
using Backend.Data;
using Backend.Models;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Backend.Modules.Utilities;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Step 7 performance benchmarks for trusted devices (docs/MFA_TRUSTED_DEVICE_REMEMBER_ME_PLAN.md §3.2):
/// token crypto p50 &lt; 0.5 ms, cache-first rejection &lt; 0.5 ms with zero database access, and no extra
/// work at all when a sign-in carries no device cookie.
/// </summary>
public class TrustedDevicePerformanceTests
{
    private const int Iterations = 1000;
    private const double BudgetMs = 0.5;
    private const string WindowsChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    private readonly ITestOutputHelper _output;

    public TrustedDevicePerformanceTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public void TokenCrypto_GenerateParseHashAndCompare_P50UnderHalfMillisecond()
    {
        // JIT warm-up
        for (var i = 0; i < 100; i++)
            RunTokenCycle();

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            RunTokenCycle();
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        var p99 = samples[(int)(Iterations * 0.99)];
        _output.WriteLine($"GenerateToken + TryParseCookieValue + HashToken + FixedTimeEquals over {Iterations} runs: p50 {p50 * 1000:F1} us, p99 {p99 * 1000:F1} us");
        Assert.True(p50 < BudgetMs, $"p50 was {p50:F4} ms, expected < {BudgetMs} ms");
    }

    [Fact]
    public void ClientHintsParsing_P50UnderFiftyMicroseconds()
    {
        const string reducedEdgeUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
        const string secChUa = "\"Not_A Brand\";v=\"8\", \"Chromium\";v=\"120\", \"Microsoft Edge\";v=\"120\"";
        const string platform = "\"Windows\"";

        for (var i = 0; i < 200; i++)
            _ = DeviceInfoParser.Parse(reducedEdgeUa, secChUa, platform);

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            var info = DeviceInfoParser.Parse(reducedEdgeUa, secChUa, platform);
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            Assert.Equal("Edge", info.Browser);
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        var p99 = samples[(int)(Iterations * 0.99)];
        _output.WriteLine($"DeviceInfoParser.Parse(ua, sec-ch-ua, platform) over {Iterations} runs: p50 {p50 * 1000:F2} us, p99 {p99 * 1000:F2} us");
        Assert.True(p50 < 0.05, $"p50 was {p50:F5} ms, expected < 0.05 ms");
    }

    [Fact]
    public void GraceWindowValidatorVerification_P50UnderHalfMillisecond()
    {
        var previous = TrustedDeviceTokenHelper.GenerateToken();
        TrustedDeviceTokenHelper.TryParseCookieValue(previous.CookieValue, out var selector, out var staleValidator);
        var current = TrustedDeviceTokenHelper.GenerateRotatedValidator(selector);

        // Mirrors EvaluateTrustedDeviceAsync: the current hash misses, then the previous hash hits.
        static void Verify(string validator, string currentHash, string previousHash)
        {
            Assert.False(TrustedDeviceTokenHelper.ValidatorMatches(validator, currentHash));
            Assert.True(TrustedDeviceTokenHelper.ValidatorMatches(validator, previousHash));
        }

        for (var i = 0; i < 100; i++)
            Verify(staleValidator, current.ValidatorHash, previous.ValidatorHash);

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            Verify(staleValidator, current.ValidatorHash, previous.ValidatorHash);
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        var p99 = samples[(int)(Iterations * 0.99)];
        _output.WriteLine($"Grace-window double validator check over {Iterations} runs: p50 {p50 * 1000:F1} us, p99 {p99 * 1000:F1} us");
        Assert.True(p50 < BudgetMs, $"p50 was {p50:F4} ms, expected < {BudgetMs} ms");
    }

    private static void RunTokenCycle()
    {
        var token = TrustedDeviceTokenHelper.GenerateToken();
        Assert.True(TrustedDeviceTokenHelper.TryParseCookieValue(token.CookieValue, out _, out var validator));
        _ = TokenHasher.HashToken(validator);
        Assert.True(TrustedDeviceTokenHelper.ValidatorMatches(validator, token.ValidatorHash));
    }

    [Theory]
    [InlineData("revoked")]
    [InlineData("expired")]
    [InlineData("crossUser")]
    public async Task CacheFirstRejection_ForDeadCookies_UnderHalfMillisecondWithZeroDatabaseAccess(string scenario)
    {
        using var memory = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memory);
        var user = NewUser();
        var selector = TrustedDeviceTokenHelper.GenerateToken();
        var now = DateTime.UtcNow;

        switch (scenario)
        {
            case "revoked":
                cache.MarkRevoked(selector.Selector, user.Id, now.AddDays(10));
                break;
            case "expired":
                // An entry whose absolute expiry lies just ahead, evaluated at a later "now"
                cache.Set(Entry(selector, user.Id, now.AddHours(1)));
                now = now.AddHours(2);
                break;
            default:
                cache.Set(Entry(selector, Guid.NewGuid(), now.AddDays(10)));
                break;
        }

        // The context is disposed: any PostgreSQL/EF access while evaluating the cookie would throw
        var auth = CreateAuthService(DisposedDb(), cache);
        var cookie = selector.CookieValue;

        for (var i = 0; i < 100; i++)
            await EvaluateAsync(auth, user, cookie, now); // JIT warm-up

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            var (device, clear) = await EvaluateAsync(auth, user, cookie, now);
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;

            Assert.Null(device);
            Assert.Equal(scenario != "crossUser", clear); // other users' cookies are ignored, not cleared
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        _output.WriteLine($"Cache-first rejection ({scenario}): p50 {p50 * 1000:F1} us over {Iterations} runs, 0 database queries");
        Assert.True(p50 < BudgetMs, $"p50 was {p50:F4} ms, expected < {BudgetMs} ms");
    }

    [Fact]
    public void CookieJar_ParseAndUpsertWithTenAccounts_P50UnderFiftyMicroseconds()
    {
        const int maxTokens = 10;
        var accounts = Enumerable.Range(0, maxTokens).Select(_ => TrustedDeviceTokenHelper.GenerateToken()).ToArray();
        var jar = string.Join(TrustedDeviceTokenHelper.JarSeparator, accounts.Select(a => a.CookieValue));
        var eleventh = TrustedDeviceTokenHelper.GenerateToken();

        // EC-MA03 / EC-MA04: a full jar stays at 10 tokens; the 11th account evicts the oldest one only
        string Cycle()
        {
            var entries = TrustedDeviceTokenHelper.ParseCookieJar(jar, maxTokens, out var malformed);
            Assert.Equal(maxTokens, entries.Count);
            Assert.False(malformed);
            return TrustedDeviceTokenHelper.UpsertToken(jar, eleventh.CookieValue, maxTokens);
        }

        var updated = Cycle();
        var parsed = TrustedDeviceTokenHelper.ParseCookieJar(updated, maxTokens, out _);
        Assert.Equal(maxTokens, parsed.Count);
        Assert.Equal(eleventh.Selector, parsed[^1].Selector);
        Assert.DoesNotContain(parsed, e => e.Selector == accounts[0].Selector);
        Assert.Equal(accounts[1].Selector, parsed[0].Selector);
        // 10 x 66-char tokens + 9 separators, plus the 23-byte cookie name: 692 bytes, far below 4,096
        Assert.Equal(maxTokens * TrustedDeviceTokenHelper.CookieValueLength + (maxTokens - 1), updated.Length);

        for (var i = 0; i < 200; i++)
            _ = Cycle();

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            _ = Cycle();
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        var p99 = samples[(int)(Iterations * 0.99)];
        _output.WriteLine($"ParseCookieJar + UpsertToken (10 accounts, {updated.Length}-char jar) over {Iterations} runs: p50 {p50 * 1000:F2} us, p99 {p99 * 1000:F2} us");
        Assert.True(p50 < 0.05, $"p50 was {p50:F5} ms, expected < 0.05 ms");
    }

    [Theory]
    [InlineData("revoked")]
    [InlineData("expired")]
    [InlineData("crossUser")]
    public async Task MultiAccountJar_CacheFirstRejection_UnderHalfMillisecondWithZeroDatabaseAccess(string scenario)
    {
        using var memory = new MemoryCache(new MemoryCacheOptions());
        var cache = new MemoryTrustedDeviceCache(memory);
        var user = NewUser();
        var now = DateTime.UtcNow;

        // Nine other accounts trust this browser and are live in the cache
        var foreign = Enumerable.Range(0, 9).Select(_ => TrustedDeviceTokenHelper.GenerateToken()).ToArray();
        foreach (var token in foreign)
            cache.Set(Entry(token, Guid.NewGuid(), now.AddDays(20)));

        // The tenth token is this user's dead token, or one more foreign token for crossUser
        var tenth = TrustedDeviceTokenHelper.GenerateToken();
        switch (scenario)
        {
            case "revoked":
                cache.MarkRevoked(tenth.Selector, user.Id, now.AddDays(10));
                break;
            case "expired":
                cache.Set(Entry(tenth, user.Id, now.AddHours(1)));
                now = now.AddHours(2);
                break;
            default:
                cache.Set(Entry(tenth, Guid.NewGuid(), now.AddDays(10)));
                break;
        }

        var cookie = string.Join(TrustedDeviceTokenHelper.JarSeparator, foreign.Select(t => t.CookieValue).Append(tenth.CookieValue));
        var foreignJar = string.Join(TrustedDeviceTokenHelper.JarSeparator, foreign.Select(t => t.CookieValue));

        // The context is disposed: any PostgreSQL/EF access while evaluating the jar would throw
        var auth = CreateAuthService(DisposedDb(), cache);

        for (var i = 0; i < 100; i++)
            await EvaluateJarAsync(auth, user, cookie, now); // JIT warm-up

        var samples = new double[Iterations];
        for (var i = 0; i < Iterations; i++)
        {
            var start = Stopwatch.GetTimestamp();
            var (device, clear, updated) = await EvaluateJarAsync(auth, user, cookie, now);
            samples[i] = Stopwatch.GetElapsedTime(start).TotalMilliseconds;

            Assert.Null(device);
            Assert.False(clear); // EC-MA06: the other accounts' tokens keep the cookie alive
            if (scenario == "crossUser")
                Assert.Null(updated); // only other users' live tokens: the jar is left untouched
            else
                Assert.Equal(foreignJar, updated); // only this user's dead selector is pruned
        }

        Array.Sort(samples);
        var p50 = samples[Iterations / 2];
        var p99 = samples[(int)(Iterations * 0.99)];
        _output.WriteLine($"Multi-account cache-first rejection ({scenario}, 10-token jar): p50 {p50 * 1000:F1} us, p99 {p99 * 1000:F1} us over {Iterations} runs, 0 database queries");
        Assert.True(p50 < BudgetMs, $"p50 was {p50:F4} ms, expected < {BudgetMs} ms");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not-a-valid-cookie")]
    public async Task LoginWithoutUsableCookie_DoesNoCacheLookupAndNoDatabaseAccess(string? cookie)
    {
        var cache = new Mock<ITrustedDeviceCache>(MockBehavior.Strict); // any call fails the test
        var auth = CreateAuthService(DisposedDb(), cache.Object);

        var (device, _) = await EvaluateAsync(auth, NewUser(), cookie, DateTime.UtcNow);

        Assert.Null(device);
        cache.VerifyNoOtherCalls();
    }

    [Fact]
    public async Task LoginWithoutCookie_AddsNegligibleOverhead()
    {
        var auth = CreateAuthService(DisposedDb(), new Mock<ITrustedDeviceCache>(MockBehavior.Strict).Object);
        var user = NewUser();
        var now = DateTime.UtcNow;

        for (var i = 0; i < 100; i++)
            await EvaluateAsync(auth, user, null, now);

        var sw = Stopwatch.StartNew();
        for (var i = 0; i < Iterations; i++)
            await EvaluateAsync(auth, user, null, now);
        sw.Stop();

        var meanMs = sw.Elapsed.TotalMilliseconds / Iterations;
        _output.WriteLine($"No-cookie evaluation: mean {meanMs * 1000:F2} us over {Iterations} runs (0 queries, 0 cache lookups)");
        Assert.True(meanMs < 0.1, $"Mean was {meanMs:F4} ms, expected < 0.1 ms");
    }

    // ---- helpers ----

    private static User NewUser() => new()
    {
        Id = Guid.NewGuid(),
        EmployeeNumber = "TD-PERF-1",
        Email = "perf@speedex.test",
        Username = "td-perf-1",
        FirstName = "Perf",
        LastName = "User"
    };

    private static TrustedDeviceCacheEntry Entry(TrustedDeviceToken token, Guid userId, DateTime expiresAt) =>
        new(Guid.NewGuid(), userId, token.Selector, token.ValidatorHash, "Chrome", "Windows", expiresAt);

    private static AppDbContext DisposedDb()
    {
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString()).Options);
        db.Dispose();
        return db;
    }

    private static AuthService CreateAuthService(AppDbContext db, ITrustedDeviceCache cache) => new(
        db,
        Options.Create(new JwtSettings
        {
            SecretKey = "trusted-device-perf-jwt-secret-key-1234567890",
            Issuer = "STARS",
            Audience = "STARS",
            ExpirationInMinutes = 60,
            RefreshTokenExpirationInDays = 7
        }),
        Mock.Of<IEmailService>(),
        new AuditLogService(db, NullLogger<AuditLogService>.Instance),
        NullLogger<AuthService>.Instance,
        trustedDeviceSettings: Options.Create(new TrustedDeviceSettings()),
        trustedDeviceCache: cache);

    private static readonly MethodInfo EvaluateMethod = typeof(AuthService).GetMethod(
        "EvaluateTrustedDeviceAsync", BindingFlags.Instance | BindingFlags.NonPublic)
        ?? throw new InvalidOperationException("AuthService.EvaluateTrustedDeviceAsync not found");

    /// <summary>Invokes the private cookie evaluation directly, so only the cache-or-database step is measured.</summary>
    private static async Task<(TrustedDevice? Device, bool ClearCookie)> EvaluateAsync(
        AuthService auth, User user, string? cookie, DateTime now)
    {
        var (device, clear, _) = await EvaluateJarAsync(auth, user, cookie, now);
        return (device, clear);
    }

    /// <summary>Same as <see cref="EvaluateAsync"/>, plus the pruned jar the controller would write back.</summary>
    private static async Task<(TrustedDevice? Device, bool ClearCookie, string? UpdatedCookieValue)> EvaluateJarAsync(
        AuthService auth, User user, string? cookie, DateTime now)
    {
        var info = DeviceInfoParser.Parse(WindowsChrome);
        var task = (Task)EvaluateMethod.Invoke(auth, new object?[] { user, cookie, info, "203.0.113.5", now })!;
        await task.ConfigureAwait(false);

        var result = task.GetType().GetProperty("Result")!.GetValue(task)!;
        var type = result.GetType();
        return (
            (TrustedDevice?)type.GetProperty("Device")!.GetValue(result),
            (bool)type.GetProperty("ClearCookie")!.GetValue(result)!,
            (string?)type.GetProperty("UpdatedCookieValue")!.GetValue(result));
    }
}
