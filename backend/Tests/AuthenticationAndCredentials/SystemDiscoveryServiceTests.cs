using System.Diagnostics;
using System.Text.Json;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.AuthenticationAndCredentials.Jwt;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.AuthenticationAndCredentials;

/// <summary>
/// Identifier-first system discovery (POST /api/Auth/discover-systems): which systems hold an account for an
/// identifier, which system checks the password (authProvider), degraded handling, no PII, and the 30 s cache.
/// </summary>
public class SystemDiscoveryServiceTests
{
    private const string StarsName = "Speedex Tasks Allocation and Review System";
    private const string DmsName = "Delivery Management System";
    private const string FomsName = "Financial Operations Management System";

    private sealed class Context
    {
        public required AppDbContext Db { get; init; }
        public required AuthService Service { get; init; }
        public required Mock<IDmsIntegrationService> Dms { get; init; }
        public required Mock<IFomsIntegrationService> Foms { get; init; }
        public required MemorySystemDiscoveryCache Cache { get; init; }
    }

    /// <param name="dmsIds">Employee IDs that exist natively in DMS.</param>
    /// <param name="fomsIds">Employee IDs or emails that exist natively in FOMS.</param>
    private static Context CreateContext(IEnumerable<string>? dmsIds = null, IEnumerable<string>? fomsIds = null)
    {
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"stars_discovery_{Guid.NewGuid()}")
            .Options);

        var dmsSet = new HashSet<string>(dmsIds ?? Array.Empty<string>(), StringComparer.OrdinalIgnoreCase);
        var fomsSet = new HashSet<string>(fomsIds ?? Array.Empty<string>(), StringComparer.OrdinalIgnoreCase);

        var dms = new Mock<IDmsIntegrationService>();
        dms.SetupGet(d => d.IsConfigured).Returns(true);
        dms.Setup(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()))
            .ReturnsAsync((string id) => dmsSet.Contains(id)
                ? ApiResponseDTO<bool>.Success(true, "Employee ID already exists in DMS.")
                : ApiResponseDTO<bool>.Success(false, "Available"));

        var foms = new Mock<IFomsIntegrationService>();
        foms.SetupGet(f => f.IsConfigured).Returns(true);
        foms.Setup(f => f.CheckUserExistsInFomsAsync(It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync((string? email, string? id) =>
                (email is not null && fomsSet.Contains(email)) || (id is not null && fomsSet.Contains(id))
                    ? ApiResponseDTO<bool>.Success(true, "Account already exists in FOMS.")
                    : ApiResponseDTO<bool>.Success(false, "Available"));

        var cache = new MemorySystemDiscoveryCache(new MemoryCache(new MemoryCacheOptions()));
        var service = new AuthService(
            db,
            Options.Create(new JwtSettings
            {
                SecretKey = "super-secret-test-key-for-unit-tests-only-1234567890",
                Issuer = "STARS",
                Audience = "STARS",
                ExpirationInMinutes = 60,
                RefreshTokenExpirationInDays = 7,
                PasswordResetTokenExpirationInHours = 1
            }),
            Mock.Of<IEmailService>(),
            Mock.Of<IAuditLogService>(),
            NullLogger<AuthService>.Instance,
            dmsService: dms.Object,
            fomsService: foms.Object,
            systemDiscoveryCache: cache);

        return new Context { Db = db, Service = service, Dms = dms, Foms = foms, Cache = cache };
    }

    private static async Task SeedStarsUserAsync(
        AppDbContext db, string employeeNumber, string allowedSystems, string? email = null, bool archived = false)
    {
        db.Users.Add(new User
        {
            Id = Guid.NewGuid(),
            EmployeeNumber = employeeNumber,
            Email = email ?? $"{employeeNumber.ToLowerInvariant()}@speedex.test",
            FirstName = "Juan",
            LastName = "Dela Cruz",
            Role = UserRole.Coordinator,
            AllowedSystems = allowedSystems,
            IsArchived = archived,
            PasswordHash = "x"
        });
        await db.SaveChangesAsync();
    }

    private static async Task<DiscoverSystemsResponseDTO> DiscoverAsync(Context ctx, string identifier)
    {
        var result = await ctx.Service.DiscoverSystemsAsync(identifier);
        Assert.True(result.IsSuccess, result.Message);
        return result.Data!;
    }

    private static (string Key, string AuthProvider)[] Pairs(DiscoverSystemsResponseDTO response) =>
        response.Systems.Select(s => (s.Key, s.AuthProvider)).ToArray();

    // ── Collision scenarios (plan §3.2) ─────────────────────────────────

    [Fact]
    public async Task Emp001_InAllThreeSystems_StarsOnlyAccount_ReturnsEachNativeProvider()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-001" }, fomsIds: new[] { "EMP-001" });
        await SeedStarsUserAsync(ctx.Db, "EMP-001", "STARS");

        var response = await DiscoverAsync(ctx, "EMP-001");

        Assert.Equal(
            new[] { ("STARS", "STARS"), ("DMS", "DMS"), ("FOMS", "FOMS") },
            Pairs(response));
        Assert.Equal(new[] { StarsName, DmsName, FomsName }, response.Systems.Select(s => s.FullName));
        Assert.True(response.HasCentralAccount);
        Assert.False(response.Degraded);
    }

    [Fact]
    public async Task Emp002_InDmsAndFomsOnly_ReturnsOnlyThoseTwo()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-002" }, fomsIds: new[] { "EMP-002" });

        var response = await DiscoverAsync(ctx, "EMP-002");

        Assert.Equal(new[] { ("DMS", "DMS"), ("FOMS", "FOMS") }, Pairs(response));
        Assert.Equal(new[] { DmsName, FomsName }, response.Systems.Select(s => s.FullName));
        Assert.False(response.HasCentralAccount);
    }

    [Fact]
    public async Task Mgr001_ProvisionedForStarsAndDms_BothAuthenticateThroughStars()
    {
        // Provisioning also created the DMS account, so DMS reports it; STARS still owns authentication.
        var ctx = CreateContext(dmsIds: new[] { "MGR-001" });
        await SeedStarsUserAsync(ctx.Db, "MGR-001", "STARS,DMS");

        var response = await DiscoverAsync(ctx, "MGR-001");

        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "STARS") }, Pairs(response));
    }

    [Fact]
    public async Task MultiSystemAccount_AllThreeAuthenticateThroughStars()
    {
        var ctx = CreateContext(dmsIds: new[] { "MGR-002" }, fomsIds: new[] { "MGR-002" });
        await SeedStarsUserAsync(ctx.Db, "MGR-002", "STARS,DMS,FOMS");

        var response = await DiscoverAsync(ctx, "MGR-002");

        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "STARS"), ("FOMS", "STARS") }, Pairs(response));
    }

    [Fact]
    public async Task Crd001_StarsOnly_ReturnsSingleSystem()
    {
        var ctx = CreateContext();
        await SeedStarsUserAsync(ctx.Db, "CRD-001", "STARS");

        var response = await DiscoverAsync(ctx, "CRD-001");

        var system = Assert.Single(response.Systems);
        Assert.Equal(("STARS", StarsName, "STARS"), (system.Key, system.FullName, system.AuthProvider));
    }

    [Fact]
    public async Task LegacySuperadmin0000_ReturnsAllThreeThroughStars()
    {
        var ctx = CreateContext();
        await SeedStarsUserAsync(ctx.Db, "0000", "STARS");

        var response = await DiscoverAsync(ctx, "0000");

        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "STARS"), ("FOMS", "STARS") }, Pairs(response));
    }

    [Fact]
    public async Task Legacy4DigitUser_ReturnsItsAllowedSystems()
    {
        var ctx = CreateContext();
        await SeedStarsUserAsync(ctx.Db, "0001", "STARS,FOMS");

        var response = await DiscoverAsync(ctx, "0001");

        Assert.Equal(new[] { ("STARS", "STARS"), ("FOMS", "STARS") }, Pairs(response));
    }

    [Fact]
    public async Task ArchivedStarsAccount_IsNotOffered()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-010" });
        await SeedStarsUserAsync(ctx.Db, "EMP-010", "STARS", archived: true);

        var response = await DiscoverAsync(ctx, "EMP-010");

        Assert.Equal(new[] { ("DMS", "DMS") }, Pairs(response));
        Assert.False(response.HasCentralAccount);
    }

    // ── Unknown, normalization, PII ─────────────────────────────────────

    [Fact]
    public async Task UnknownId_ReturnsEmptyAndNotDegraded()
    {
        var ctx = CreateContext();

        var response = await DiscoverAsync(ctx, "ZZZ-999");

        Assert.Empty(response.Systems);
        Assert.False(response.Degraded);
        Assert.False(response.HasCentralAccount);
    }

    [Fact]
    public async Task Response_CarriesNoPii()
    {
        var ctx = CreateContext(fomsIds: new[] { "EMP-001" });
        await SeedStarsUserAsync(ctx.Db, "EMP-001", "STARS", email: "juan.delacruz@speedex.test");

        var response = await DiscoverAsync(ctx, "EMP-001");
        var json = JsonSerializer.Serialize(response);

        Assert.DoesNotContain("Juan", json);
        Assert.DoesNotContain("Dela Cruz", json);
        Assert.DoesNotContain("juan.delacruz", json);
        Assert.DoesNotContain("Coordinator", json);
        var systemProps = typeof(DiscoveredSystemDTO).GetProperties().Select(p => p.Name).OrderBy(n => n);
        Assert.Equal(new[] { "AuthProvider", "FullName", "Key" }, systemProps);
    }

    [Fact]
    public async Task LowercaseId_IsNormalizedToUppercase()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-001" });
        await SeedStarsUserAsync(ctx.Db, "EMP-001", "STARS");

        var response = await DiscoverAsync(ctx, "  emp-001 ");

        Assert.Equal("EMP-001", response.NormalizedIdentifier);
        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "DMS") }, Pairs(response));
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync("EMP-001"), Times.Once);
    }

    [Fact]
    public async Task BlankIdentifier_IsRejected()
    {
        var ctx = CreateContext();

        var result = await ctx.Service.DiscoverSystemsAsync("   ");

        Assert.False(result.IsSuccess);
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()), Times.Never);
    }

    // ── Email identifiers ───────────────────────────────────────────────

    [Fact]
    public async Task UnknownEmail_SkipsDmsProbe()
    {
        var ctx = CreateContext(fomsIds: new[] { "juan@speedex.test" });

        var response = await DiscoverAsync(ctx, "Juan@Speedex.test");

        Assert.Equal("juan@speedex.test", response.NormalizedIdentifier);
        Assert.Equal(new[] { ("FOMS", "FOMS") }, Pairs(response));
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()), Times.Never);
        ctx.Foms.Verify(f => f.CheckUserExistsInFomsAsync("juan@speedex.test", null), Times.Once);
    }

    [Fact]
    public async Task StarsEmail_ProbesDmsWithResolvedEmployeeId()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-020" });
        await SeedStarsUserAsync(ctx.Db, "EMP-020", "STARS", email: "maria@speedex.test");

        var response = await DiscoverAsync(ctx, "maria@speedex.test");

        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "DMS") }, Pairs(response));
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync("EMP-020"), Times.Once);
    }

    // ── Degraded companions ─────────────────────────────────────────────

    [Fact]
    public async Task DmsTimeout_ReturnsDegradedWithinBound_AndKeepsAvailableSystems()
    {
        var ctx = CreateContext(fomsIds: new[] { "EMP-030" });
        ctx.Service.DiscoveryProbeTimeout = TimeSpan.FromMilliseconds(200);
        ctx.Dms.Setup(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()))
            .Returns(new TaskCompletionSource<ApiResponseDTO<bool>>().Task); // never completes
        await SeedStarsUserAsync(ctx.Db, "EMP-030", "STARS");

        var stopwatch = Stopwatch.StartNew();
        var response = await DiscoverAsync(ctx, "EMP-030");
        stopwatch.Stop();

        Assert.True(response.Degraded);
        Assert.Equal(new[] { ("STARS", "STARS"), ("FOMS", "FOMS") }, Pairs(response));
        Assert.True(stopwatch.ElapsedMilliseconds < 3000, $"Discovery took {stopwatch.ElapsedMilliseconds} ms");
        Assert.False(ctx.Cache.TryGet("EMP-030", out _)); // degraded results are not cached
    }

    [Theory]
    [InlineData("FOMS check error: connection refused")]
    [InlineData("FOMS check skipped")]
    public async Task FomsErrorMessage_CountsAsDegraded(string message)
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-031" });
        ctx.Foms.Setup(f => f.CheckUserExistsInFomsAsync(It.IsAny<string?>(), It.IsAny<string?>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(false, message));

        var response = await DiscoverAsync(ctx, "EMP-031");

        Assert.True(response.Degraded);
        Assert.Equal(new[] { ("DMS", "DMS") }, Pairs(response));
    }

    [Fact]
    public async Task ThrowingProbe_DoesNotThrow_AndIsDegraded()
    {
        var ctx = CreateContext();
        ctx.Dms.Setup(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()))
            .ThrowsAsync(new HttpRequestException("boom"));

        var response = await DiscoverAsync(ctx, "EMP-032");

        Assert.True(response.Degraded);
        Assert.Empty(response.Systems);
    }

    [Fact]
    public async Task FailedProbe_ForSystemAlreadyCoveredByStars_IsNotDegraded()
    {
        var ctx = CreateContext();
        ctx.Dms.Setup(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()))
            .ReturnsAsync(ApiResponseDTO<bool>.Success(false, "DMS check skipped"));
        await SeedStarsUserAsync(ctx.Db, "MGR-003", "STARS,DMS");

        var response = await DiscoverAsync(ctx, "MGR-003");

        Assert.False(response.Degraded);
        Assert.Equal(new[] { ("STARS", "STARS"), ("DMS", "STARS") }, Pairs(response));
    }

    [Fact]
    public async Task UnconfiguredIntegration_IsNotFound_NotDegraded()
    {
        var ctx = CreateContext();
        ctx.Dms.SetupGet(d => d.IsConfigured).Returns(false);
        await SeedStarsUserAsync(ctx.Db, "CRD-002", "STARS");

        var response = await DiscoverAsync(ctx, "CRD-002");

        Assert.False(response.Degraded);
        Assert.Equal(new[] { ("STARS", "STARS") }, Pairs(response));
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()), Times.Never);
    }

    // ── Cache ───────────────────────────────────────────────────────────

    [Fact]
    public async Task SecondCall_IsServedFromCache_WithNoDbOrM2MCalls()
    {
        var ctx = CreateContext(dmsIds: new[] { "EMP-040" }, fomsIds: new[] { "EMP-040" });
        await SeedStarsUserAsync(ctx.Db, "EMP-040", "STARS");

        var first = await DiscoverAsync(ctx, "EMP-040");

        // Remove the STARS row: a cache hit must not touch the database
        ctx.Db.Users.RemoveRange(ctx.Db.Users);
        await ctx.Db.SaveChangesAsync();
        ctx.Dms.Invocations.Clear();
        ctx.Foms.Invocations.Clear();

        var stopwatch = Stopwatch.StartNew();
        var second = await DiscoverAsync(ctx, "emp-040");
        stopwatch.Stop();

        Assert.Same(first, second);
        Assert.Equal(3, second.Systems.Count);
        ctx.Dms.Verify(d => d.CheckEmployeeExistsInDmsAsync(It.IsAny<string>()), Times.Never);
        ctx.Foms.Verify(f => f.CheckUserExistsInFomsAsync(It.IsAny<string?>(), It.IsAny<string?>()), Times.Never);
        Assert.True(stopwatch.Elapsed.TotalMilliseconds < 2, $"Cache hit took {stopwatch.Elapsed.TotalMilliseconds:F3} ms");
    }

    [Fact]
    public async Task RegisterAsync_InvalidatesCachedDiscovery()
    {
        var ctx = CreateContext();
        var before = await DiscoverAsync(ctx, "MGR-050");
        Assert.Empty(before.Systems);
        Assert.True(ctx.Cache.TryGet("MGR-050", out _));

        var email = new Mock<IEmailService>();
        email.SetupGet(e => e.IsConfigured).Returns(true);
        var userService = new Backend.Modules.UserAccountManagement.UserService(
            ctx.Db,
            email.Object,
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            ctx.Dms.Object,
            ctx.Foms.Object,
            new ConfigurationBuilder().Build(),
            NullLogger<Backend.Modules.UserAccountManagement.UserService>.Instance,
            systemDiscoveryCache: ctx.Cache);

        var registered = await userService.RegisterAsync(new RegisterUserDTO
        {
            EmployeeNumber = "mgr-050",
            Email = "mgr050@speedex.test",
            FirstName = "New",
            LastName = "Manager",
            Role = UserRole.Manager
        });
        Assert.True(registered.IsSuccess, registered.Message);

        Assert.False(ctx.Cache.TryGet("MGR-050", out _));
        var after = await DiscoverAsync(ctx, "MGR-050");
        Assert.Equal(new[] { ("STARS", "STARS") }, Pairs(after));
    }

    [Fact]
    public void CacheNormalize_UppercasesIdsAndLowercasesEmails()
    {
        Assert.Equal("EMP-001", ISystemDiscoveryCache.Normalize(" emp-001 "));
        Assert.Equal("juan@speedex.test", ISystemDiscoveryCache.Normalize(" Juan@Speedex.TEST "));
        Assert.Equal(string.Empty, ISystemDiscoveryCache.Normalize(null));
    }

    // ── Controller ──────────────────────────────────────────────────────

    [Fact]
    public async Task Controller_DiscoverSystems_ReturnsOkWithNoStore()
    {
        var ctx = CreateContext();
        await SeedStarsUserAsync(ctx.Db, "CRD-001", "STARS");
        var config = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { ["AppSettings:FrontendUrl"] = "https://stars.test" })
            .Build();
        var controller = new AuthController(ctx.Service, config)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() }
        };

        var result = await controller.DiscoverSystems(new DiscoverSystemsRequestDTO { Identifier = "crd-001" }, CancellationToken.None);

        var ok = Assert.IsType<OkObjectResult>(result);
        var body = Assert.IsType<ApiResponseDTO<DiscoverSystemsResponseDTO>>(ok.Value);
        Assert.Single(body.Data!.Systems);
        Assert.Contains("no-store", controller.Response.Headers.CacheControl.ToString());
    }
}
