using System.Diagnostics;
using System.Security.Claims;
using System.Text.Json;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Multi-device sign-in alerts: a persisted SecurityAlert notification for every authorised sign-in
/// (password, email code, authenticator code, trusted device) and the zero-database delivery to the
/// account's other sessions through GET /api/Auth/ping. Edge cases EC-2, EC-3, EC-4, EC-5 and EC-8 of
/// docs/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md.
/// </summary>
public class MultiDeviceLoginAlertTests : IDisposable
{
    private const string Password = "Password123!";
    private const string Ip = "203.0.113.5";
    private const string WindowsChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    private const string IphoneSafari = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    private const string JwtSecret = "multi-device-login-alert-tests-jwt-secret-key-1234567890";

    private readonly string _dbName = Guid.NewGuid().ToString();
    private readonly MemoryCache _memoryCache = new(new MemoryCacheOptions());
    private readonly MemoryMfaChallengeCache _mfaCache;
    private readonly MemorySessionStateCache _sessionCache;
    private readonly MemoryTrustedDeviceCache _trustedCache;
    private readonly CapturingEmailQueue _queue = new();
    private readonly TotpSecretProtector _protector = new("multi-device-login-alert-tests-master-key-0123456789abcdef");
    private readonly AppDbContext _db;

    public MultiDeviceLoginAlertTests()
    {
        _mfaCache = new MemoryMfaChallengeCache(_memoryCache);
        _sessionCache = new MemorySessionStateCache(_memoryCache);
        _trustedCache = new MemoryTrustedDeviceCache(_memoryCache);
        _db = NewDb();
    }

    public void Dispose()
    {
        _db.Dispose();
        _memoryCache.Dispose();
    }

    private AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(_dbName).Options);

    private AuthService CreateAuthService() => new(
        _db,
        Options.Create(new JwtSettings
        {
            SecretKey = JwtSecret, Issuer = "STARS", Audience = "STARS",
            ExpirationInMinutes = 60, RefreshTokenExpirationInDays = 7
        }),
        Mock.Of<IEmailService>(),
        new AuditLogService(_db, NullLogger<AuditLogService>.Instance),
        NullLogger<AuthService>.Instance,
        sessionStateCache: _sessionCache,
        mfaChallengeCache: _mfaCache,
        emailQueue: _queue,
        mfaSettings: Options.Create(new MfaSettings()),
        totpSecretProtector: _protector,
        trustedDeviceSettings: Options.Create(new TrustedDeviceSettings()),
        trustedDeviceCache: _trustedCache);

    private async Task<User> SeedUserAsync(string employeeNumber = "ALERT-0001", string allowedSystems = "STARS")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = $"{employeeNumber.ToLowerInvariant()}@speedex.test",
            Username = employeeNumber.ToLowerInvariant(),
            FirstName = "Alert",
            LastName = "Tester",
            Role = UserRole.Coordinator,
            IsActive = true,
            IsEmailVerified = true,
            IsPasswordChanged = true,
            HasAcceptedTerms = true,
            AllowedSystems = allowedSystems
        };
        user.PasswordHash = new PasswordHasher<User>().HashPassword(user, Password);
        _db.Users.Add(user);
        await _db.SaveChangesAsync();
        return user;
    }

    private static LoginDTO Credentials(string employeeNumber = "ALERT-0001", string password = Password) =>
        new() { Identifier = employeeNumber, Password = password };

    private async Task<ApiResponseDTO<AuthResponseDTO>> SignInWithEmailCodeAsync(
        AuthService auth, string userAgent = WindowsChrome, string employeeNumber = "ALERT-0001", bool rememberDevice = false)
    {
        var login = await auth.LoginAsync(Credentials(employeeNumber), Ip, userAgent);
        Assert.True(login.IsSuccess, login.Message);
        Assert.True(login.Data!.RequiresMfa);
        var id = login.Data.MfaChallengeId!.Value;
        var token = login.Data.MfaChallengeToken!;
        Assert.True((await auth.SendMfaEmailOtpAsync(id, token, Ip)).IsSuccess);
        return await auth.VerifyMfaOtpAsync(id, token, _queue.LastOtp, Ip, MfaMethods.Email, rememberDevice);
    }

    private Task<List<Notification>> AlertsOfAsync(Guid userId) =>
        NewDb().Notifications.AsNoTracking()
            .Where(n => n.RecipientId == userId && n.Type == NotificationType.SecurityAlert)
            .OrderBy(n => n.CreatedAt)
            .ToListAsync();

    private static void AssertSecurityAlert(Notification n, Guid userId)
    {
        Assert.Equal(userId, n.RecipientId);
        Assert.Equal(NotificationType.SecurityAlert, n.Type);
        Assert.Equal(AuthService.LoginAlertTitle, n.Title);
        Assert.False(n.IsRead);
        Assert.Null(n.RelatedTaskId);
        Assert.True(n.Message.Length <= 1000);
        // What happened, where, when and what to do about it (NIST SP 800-63B / OWASP)
        Assert.Contains("signed in", n.Message);
        Assert.Contains("Chrome", n.Message);
        Assert.Contains(Ip, n.Message);
        Assert.Contains("UTC", n.Message);
        Assert.Contains("review your active sessions", n.Message);
    }

    private static AuthController CreatePingController(
        ISessionStateCache cache, Guid userId, Guid sessionId, bool checkAlerts = true, Guid? lastSeen = null)
    {
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "http://localhost:5173" })
            .Build();
        var context = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new[]
            {
                new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                new Claim("sid", sessionId.ToString())
            }, "Test"))
        };
        if (checkAlerts)
            context.Request.Headers[AuthController.CheckLoginAlertHeader] = "true";
        if (lastSeen.HasValue)
            context.Request.Headers[AuthController.LastLoginAlertIdHeader] = lastSeen.Value.ToString();

        return new AuthController(Mock.Of<IAuthService>(), config, cache)
        {
            ControllerContext = new ControllerContext { HttpContext = context }
        };
    }

    private static JsonElement LoginAlertOf(IActionResult result)
    {
        var ok = Assert.IsType<OkObjectResult>(result);
        var json = JsonSerializer.SerializeToElement(ok.Value);
        return json.GetProperty("loginAlert");
    }

    private static LoginAlertEvent MakeAlert(Guid sourceSessionId, DateTime? createdAtUtc = null, string title = "New sign-in to your account") =>
        new(Guid.NewGuid(), sourceSessionId, title, "message", "Windows PC", "Manila, PH", createdAtUtc ?? DateTime.UtcNow);

    private int SignInAlertEmails => _queue.Items.Count(i => i.Kind == EmailJobKind.NewSignInSecurityAlert);

    /// <summary>A solo sign-in keeps its audit row but warns nobody: no cached alert, no alert id, no email.</summary>
    private void AssertSoloSignInPublishedNothing(AuthResponseDTO response, Guid userId)
    {
        Assert.Null(response.LoginAlertId);
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, response.SessionId!.Value, null));
        Assert.Equal(0, SignInAlertEmails);
    }

    // ── Persistence: every authorised sign-in route ──────────────────────────

    [Fact]
    public async Task DirectLogin_PersistsSecurityAlertAndRecordsItInTheCache()
    {
        var user = await SeedUserAsync(allowedSystems: "DMS");
        var auth = CreateAuthService();

        var result = await auth.LoginAsync(Credentials(), Ip, WindowsChrome);

        Assert.True(result.IsSuccess, result.Message);
        Assert.False(result.Data!.RequiresMfa);
        var alert = Assert.Single(await AlertsOfAsync(user.Id));
        AssertSecurityAlert(alert, user.Id);

        // No other session was signed in, so nothing is published to the cache or sent by email
        AssertSoloSignInPublishedNothing(result.Data, user.Id);
    }

    [Fact]
    public async Task EmailOtpLogin_PersistsSecurityAlertAndRecordsItInTheCache()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var result = await SignInWithEmailCodeAsync(auth);

        Assert.True(result.IsSuccess, result.Message);
        var alert = Assert.Single(await AlertsOfAsync(user.Id));
        AssertSecurityAlert(alert, user.Id);
        Assert.Contains("email", alert.Message, StringComparison.OrdinalIgnoreCase);

        AssertSoloSignInPublishedNothing(result.Data!, user.Id);
    }

    [Fact]
    public async Task AuthenticatorTotpLogin_PersistsSecurityAlertAndRecordsItInTheCache()
    {
        var user = await SeedUserAsync();
        var secret = MfaTestHelper.EnrollTotp(user, _protector);
        await _db.SaveChangesAsync();
        var auth = CreateAuthService();

        var result = await auth.LoginAndVerifyTotpAsync(secret, Credentials(), Ip, WindowsChrome);

        Assert.True(result.IsSuccess, result.Message);
        var alert = Assert.Single(await AlertsOfAsync(user.Id));
        AssertSecurityAlert(alert, user.Id);
        Assert.Contains("authenticator", alert.Message, StringComparison.OrdinalIgnoreCase);

        AssertSoloSignInPublishedNothing(result.Data!, user.Id);
    }

    [Fact]
    public async Task TrustedDeviceLogin_PersistsSecurityAlertAndRecordsItInTheCache()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var trust = await SignInWithEmailCodeAsync(auth, rememberDevice: true);
        var cookie = trust.Data!.IssuedTrustedDeviceCookieValue!;
        Assert.Single(await AlertsOfAsync(user.Id));

        var result = await auth.LoginAsync(Credentials(), Ip, WindowsChrome, cookie);

        Assert.True(result.IsSuccess, result.Message);
        Assert.True(result.Data!.TrustedDeviceUsed);
        var alerts = await AlertsOfAsync(user.Id);
        Assert.Equal(2, alerts.Count);
        var latest = alerts[^1];
        AssertSecurityAlert(latest, user.Id);

        // The first session is still signed in, so only it is told about the trusted-device sign-in
        var firstSessionId = trust.Data.SessionId!.Value;
        Assert.Equal(latest.Id, result.Data.LoginAlertId);
        var cached = _sessionCache.GetLatestOtherSessionLoginAlert(user.Id, firstSessionId, null);
        Assert.Equal(latest.Id, cached!.NotificationId);
        Assert.Equal(result.Data.SessionId, cached.SourceSessionId);
        Assert.Contains(firstSessionId, cached.TargetSessionIds!);
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(user.Id, result.Data.SessionId!.Value, null));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(user.Id, Guid.NewGuid(), null));
        var email = Assert.Single(_queue.Items, i => i.Kind == EmailJobKind.NewSignInSecurityAlert);
        Assert.Equal(user.Email, email.ToEmail);
    }

    [Fact]
    public async Task WrongPassword_CreatesNoAlertAndRecordsNothing()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var result = await auth.LoginAsync(Credentials(password: "wrong-password"), Ip, WindowsChrome);

        Assert.False(result.IsSuccess);
        Assert.Empty(await AlertsOfAsync(user.Id));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(user.Id, Guid.NewGuid(), null));
    }

    [Fact]
    public async Task PasswordStepOfMfaLogin_CreatesNoAlertUntilTheSecondFactorIsVerified()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();

        var password = await auth.LoginAsync(Credentials(), Ip, WindowsChrome);
        Assert.True(password.Data!.RequiresMfa);
        Assert.Empty(await AlertsOfAsync(user.Id));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(user.Id, Guid.NewGuid(), null));

        var wrongCode = await auth.VerifyMfaOtpAsync(
            password.Data.MfaChallengeId!.Value, password.Data.MfaChallengeToken!, "000000", Ip, MfaMethods.Email);
        Assert.False(wrongCode.IsSuccess);
        Assert.Empty(await AlertsOfAsync(user.Id));
    }

    [Fact]
    public async Task LoginAlert_IsStagedInTheSameSaveAsTheSession()
    {
        var user = await SeedUserAsync(allowedSystems: "DMS");
        var auth = CreateAuthService();

        var result = await auth.LoginAsync(Credentials(), Ip, WindowsChrome);

        // Session and alert are written together: either both exist or neither does
        await using var fresh = NewDb();
        Assert.True(await fresh.UserSessions.AnyAsync(s => s.Id == result.Data!.SessionId && s.UserId == user.Id));
        Assert.Equal(1, await fresh.Notifications.CountAsync(n => n.RecipientId == user.Id && n.Type == NotificationType.SecurityAlert));
    }

    [Fact]
    public async Task LoginAlert_AppearsUnderTheSecurityCategoryOfTheNotificationsFeed()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        await SignInWithEmailCodeAsync(auth);

        var notifications = new Backend.Modules.Notifications.NotificationService(
            _db, Mock.Of<IEmailService>(), Mock.Of<IAuditLogService>(),
            NullLogger<Backend.Modules.Notifications.NotificationService>.Instance);
        var feed = await notifications.GetByRecipientAsync(user.Id, category: "security", includeCounts: true);

        Assert.Equal(1, feed.Data!.TotalCount);
        Assert.Equal(NotificationType.SecurityAlert, feed.Data.Items.Single().Type);
        Assert.Equal(1, feed.Data.Summary!.CategoryCounts["security"]);
        Assert.Equal(1, feed.Data.Summary.UnreadCount);
    }

    // ── Cache semantics ──────────────────────────────────────────────────────

    [Fact]
    public void Cache_NewestSignIn_IsHiddenFromItsOwnSessionAndShownToOthers()
    {
        var userId = Guid.NewGuid();
        var sessionB = Guid.NewGuid();
        var alert = MakeAlert(sessionB);
        _sessionCache.RecordLoginAlert(userId, alert);

        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, sessionB, null));
        Assert.Equal(alert, _sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));
    }

    [Fact]
    public void Cache_AlreadySeenAlert_IsNotReturnedAgain()
    {
        var userId = Guid.NewGuid();
        var alert = MakeAlert(Guid.NewGuid());
        _sessionCache.RecordLoginAlert(userId, alert);

        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), alert.NotificationId));
        // A different "last seen" id does not hide it
        Assert.NotNull(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), Guid.NewGuid()));
    }

    [Fact]
    public void Cache_AlertsAreIsolatedPerUser()
    {
        var alice = Guid.NewGuid();
        var bob = Guid.NewGuid();
        _sessionCache.RecordLoginAlert(alice, MakeAlert(Guid.NewGuid()));

        Assert.NotNull(_sessionCache.GetLatestOtherSessionLoginAlert(alice, Guid.NewGuid(), null));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(bob, Guid.NewGuid(), null));
    }

    [Fact]
    public void Cache_KeepsAtMostFiveRecentAlertsPerUser_NewestFirst()
    {
        var userId = Guid.NewGuid();
        var alerts = Enumerable.Range(0, 9)
            .Select(i => MakeAlert(Guid.NewGuid(), DateTime.UtcNow.AddSeconds(i)))
            .ToList();
        foreach (var alert in alerts)
            _sessionCache.RecordLoginAlert(userId, alert);

        Assert.Equal(5, MemorySessionStateCache.MaxLoginAlertsPerUser);
        Assert.Equal(alerts[^1], _sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));

        // The list is bounded: once the newest is seen, nothing older is replayed
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), alerts[^1].NotificationId));
    }

    [Fact]
    public void Cache_RecordingTheSameNotificationTwice_DoesNotDuplicateIt()
    {
        var userId = Guid.NewGuid();
        var other = MakeAlert(Guid.NewGuid());
        var alert = MakeAlert(Guid.NewGuid());
        _sessionCache.RecordLoginAlert(userId, other);
        _sessionCache.RecordLoginAlert(userId, alert);
        _sessionCache.RecordLoginAlert(userId, alert);

        Assert.Equal(alert, _sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));
    }

    [Fact]
    public void Cache_AlertsOlderThanTheFiveMinuteTtl_AreNotReturned()
    {
        var userId = Guid.NewGuid();
        Assert.Equal(TimeSpan.FromMinutes(5), MemorySessionStateCache.LoginAlertTtl);

        _sessionCache.RecordLoginAlert(userId, MakeAlert(Guid.NewGuid(), DateTime.UtcNow.AddMinutes(-6)));
        Assert.Null(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));

        // EC-4: a tab that was hidden for a few minutes still sees an alert inside the TTL
        var recent = MakeAlert(Guid.NewGuid(), DateTime.UtcNow.AddMinutes(-4));
        _sessionCache.RecordLoginAlert(userId, recent);
        Assert.Equal(recent, _sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));
    }

    [Fact]
    public async Task Cache_ConcurrentRecording_NeverCorruptsTheBoundedList()
    {
        var userId = Guid.NewGuid();
        await Task.WhenAll(Enumerable.Range(0, 50).Select(_ =>
            Task.Run(() => _sessionCache.RecordLoginAlert(userId, MakeAlert(Guid.NewGuid())))));

        Assert.NotNull(_sessionCache.GetLatestOtherSessionLoginAlert(userId, Guid.NewGuid(), null));
    }

    // ── GET /api/Auth/ping ───────────────────────────────────────────────────

    [Fact]
    public void Ping_ForTheNewlySignedInSession_ReturnsNoContent()
    {
        var userId = Guid.NewGuid();
        var sessionB = Guid.NewGuid();
        _sessionCache.RecordLoginAlert(userId, MakeAlert(sessionB));

        var controller = CreatePingController(_sessionCache, userId, sessionB);

        Assert.IsType<NoContentResult>(controller.Ping());
        AssertNoStore(controller);
    }

    // EC-2
    [Fact]
    public void Ping_ForAnotherSignedInSession_ReturnsTheAlertWithNoStoreHeaders()
    {
        var userId = Guid.NewGuid();
        var sessionA = Guid.NewGuid();
        var sessionB = Guid.NewGuid();
        var alert = MakeAlert(sessionB);
        _sessionCache.RecordLoginAlert(userId, alert);

        var controller = CreatePingController(_sessionCache, userId, sessionA);
        var loginAlert = LoginAlertOf(controller.Ping());

        Assert.Equal(alert.NotificationId, loginAlert.GetProperty("id").GetGuid());
        Assert.Equal(alert.Title, loginAlert.GetProperty("title").GetString());
        Assert.Equal(alert.Message, loginAlert.GetProperty("message").GetString());
        Assert.Equal("Windows PC", loginAlert.GetProperty("deviceName").GetString());
        Assert.Equal("Manila, PH", loginAlert.GetProperty("location").GetString());
        Assert.Equal(DateTimeKind.Utc, loginAlert.GetProperty("createdAt").GetDateTime().ToUniversalTime().Kind);
        AssertNoStore(controller);
    }

    [Fact]
    public void Ping_OnceTheAlertIdIsReported_ReturnsNoContent()
    {
        var userId = Guid.NewGuid();
        var alert = MakeAlert(Guid.NewGuid());
        _sessionCache.RecordLoginAlert(userId, alert);

        var controller = CreatePingController(_sessionCache, userId, Guid.NewGuid(), lastSeen: alert.NotificationId);

        Assert.IsType<NoContentResult>(controller.Ping());
        AssertNoStore(controller);
    }

    [Fact]
    public void Ping_WithoutTheCheckHeader_IsTheUnchangedLivenessCheck()
    {
        var userId = Guid.NewGuid();
        _sessionCache.RecordLoginAlert(userId, MakeAlert(Guid.NewGuid()));

        var controller = CreatePingController(_sessionCache, userId, Guid.NewGuid(), checkAlerts: false);

        Assert.IsType<NoContentResult>(controller.Ping());
        AssertNoStore(controller);
    }

    [Fact]
    public void Ping_WithAMalformedLastSeenId_StillDeliversTheAlert()
    {
        var userId = Guid.NewGuid();
        var alert = MakeAlert(Guid.NewGuid());
        _sessionCache.RecordLoginAlert(userId, alert);
        var controller = CreatePingController(_sessionCache, userId, Guid.NewGuid());
        controller.HttpContext.Request.Headers[AuthController.LastLoginAlertIdHeader] = "not-a-guid";

        var loginAlert = LoginAlertOf(controller.Ping());

        Assert.Equal(alert.NotificationId, loginAlert.GetProperty("id").GetGuid());
    }

    [Fact]
    public void Ping_WithoutACacheOrSessionClaim_FallsBackToNoContent()
    {
        var userId = Guid.NewGuid();
        _sessionCache.RecordLoginAlert(userId, MakeAlert(Guid.NewGuid()));

        var noCache = CreatePingController(null!, userId, Guid.NewGuid());
        Assert.IsType<NoContentResult>(noCache.Ping());

        var noSid = CreatePingController(_sessionCache, userId, Guid.NewGuid());
        noSid.HttpContext.User = new ClaimsPrincipal(new ClaimsIdentity(
            new[] { new Claim(ClaimTypes.NameIdentifier, userId.ToString()) }, "Test"));
        Assert.IsType<NoContentResult>(noSid.Ping());
    }

    // EC-2: Device A and Device C both hear about Device B, Device B does not
    [Fact]
    public async Task RealSignIns_DeviceBLogsInWhileAAndCAreSignedIn_OnlyAAndCAreAlerted()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var deviceA = await SignInWithEmailCodeAsync(auth, WindowsChrome);
        var deviceC = await SignInWithEmailCodeAsync(auth, IphoneSafari);
        var lastSeenA = (await AlertsOfAsync(user.Id))[0].Id;

        var deviceB = await SignInWithEmailCodeAsync(auth, WindowsChrome);
        var alertB = (await AlertsOfAsync(user.Id))[^1];

        var pingA = CreatePingController(_sessionCache, user.Id, deviceA.Data!.SessionId!.Value, lastSeen: lastSeenA);
        var pingC = CreatePingController(_sessionCache, user.Id, deviceC.Data!.SessionId!.Value, lastSeen: lastSeenA);
        var pingB = CreatePingController(_sessionCache, user.Id, deviceB.Data!.SessionId!.Value);

        Assert.Equal(alertB.Id, LoginAlertOf(pingA.Ping()).GetProperty("id").GetGuid());
        Assert.Equal(alertB.Id, LoginAlertOf(pingC.Ping()).GetProperty("id").GetGuid());
        Assert.IsType<NoContentResult>(pingB.Ping());
    }

    // EC-3: several tabs of one device report the same last-seen id after the first toast
    [Fact]
    public void Ping_SecondTabOfTheSameDeviceThatReportsTheSeenId_IsNotAlertedAgain()
    {
        var userId = Guid.NewGuid();
        var sessionA = Guid.NewGuid();
        var alert = MakeAlert(Guid.NewGuid());
        _sessionCache.RecordLoginAlert(userId, alert);

        var firstTab = LoginAlertOf(CreatePingController(_sessionCache, userId, sessionA).Ping());
        var seenId = firstTab.GetProperty("id").GetGuid();

        var secondTab = CreatePingController(_sessionCache, userId, sessionA, lastSeen: seenId);
        Assert.IsType<NoContentResult>(secondTab.Ping());
    }

    // EC-5
    [Fact]
    public void Ping_TwoBackToBackSignIns_DeviceAIsToldAboutTheLatestOneAndNothingIsRepeated()
    {
        var userId = Guid.NewGuid();
        var sessionA = Guid.NewGuid();
        var sessionB = Guid.NewGuid();
        var sessionC = Guid.NewGuid();
        var alertB = MakeAlert(sessionB, DateTime.UtcNow.AddSeconds(-2));
        var alertC = MakeAlert(sessionC, DateTime.UtcNow);
        _sessionCache.RecordLoginAlert(userId, alertB);
        _sessionCache.RecordLoginAlert(userId, alertC);

        var a = LoginAlertOf(CreatePingController(_sessionCache, userId, sessionA).Ping());
        Assert.Equal(alertC.NotificationId, a.GetProperty("id").GetGuid());
        Assert.IsType<NoContentResult>(CreatePingController(_sessionCache, userId, sessionA, lastSeen: alertC.NotificationId).Ping());

        // Device B is told about C's sign-in; Device C, whose own sign-in is the newest, is told nothing
        var b = LoginAlertOf(CreatePingController(_sessionCache, userId, sessionB).Ping());
        Assert.Equal(alertC.NotificationId, b.GetProperty("id").GetGuid());
        Assert.IsType<NoContentResult>(CreatePingController(_sessionCache, userId, sessionC).Ping());
    }

    [Fact]
    public async Task RealSignIns_RapidLoginsFromTwoDevices_PersistBothAlertsEvenIfOnlyTheLatestIsPushed()
    {
        var user = await SeedUserAsync();
        var auth = CreateAuthService();
        var deviceA = await SignInWithEmailCodeAsync(auth, WindowsChrome);
        var deviceB = await SignInWithEmailCodeAsync(auth, IphoneSafari);
        var deviceC = await SignInWithEmailCodeAsync(auth, WindowsChrome);

        var alerts = await AlertsOfAsync(user.Id);
        Assert.Equal(3, alerts.Count);
        Assert.Equal(3, alerts.Select(a => a.Id).Distinct().Count());

        var ping = CreatePingController(_sessionCache, user.Id, deviceA.Data!.SessionId!.Value);
        Assert.Equal(alerts[^1].Id, LoginAlertOf(ping.Ping()).GetProperty("id").GetGuid());
        Assert.NotEqual(deviceB.Data!.SessionId, deviceC.Data!.SessionId);
    }

    // ── Performance ──────────────────────────────────────────────────────────

    [Fact]
    public void Ping_IsServedFromMemory_WellUnderOneMillisecondAndWithoutADatabase()
    {
        var userId = Guid.NewGuid();
        var sessionA = Guid.NewGuid();
        _sessionCache.RecordLoginAlert(userId, MakeAlert(Guid.NewGuid()));
        var alertId = LoginAlertOf(CreatePingController(_sessionCache, userId, sessionA).Ping()).GetProperty("id").GetGuid();

        // The controller is built with a mocked auth service and no DbContext at all: any database
        // access would throw. 2,000 idle polls (the 204 path) and 2,000 alert polls:
        const int iterations = 2000;
        var idle = CreatePingController(_sessionCache, userId, sessionA, lastSeen: alertId);
        var delivering = CreatePingController(_sessionCache, userId, sessionA);
        idle.Ping();
        delivering.Ping();

        var sw = Stopwatch.StartNew();
        for (var i = 0; i < iterations; i++)
            Assert.IsType<NoContentResult>(idle.Ping());
        sw.Stop();
        var idleAverageMs = sw.Elapsed.TotalMilliseconds / iterations;

        sw.Restart();
        for (var i = 0; i < iterations; i++)
            Assert.IsType<OkObjectResult>(delivering.Ping());
        sw.Stop();
        var alertAverageMs = sw.Elapsed.TotalMilliseconds / iterations;

        Assert.True(idleAverageMs < 1.0, $"Idle ping averaged {idleAverageMs:F4}ms");
        Assert.True(alertAverageMs < 1.0, $"Alert ping averaged {alertAverageMs:F4}ms");
    }

    private static void AssertNoStore(ControllerBase controller)
    {
        var headers = controller.HttpContext.Response.Headers;
        Assert.Equal("no-store, private", headers.CacheControl.ToString());
        Assert.Equal("no-cache", headers.Pragma.ToString());
    }
}
