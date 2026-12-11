using System.Diagnostics;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.AuthenticationAndCredentials;
using Backend.Modules.DmsIntegration;
using Backend.Modules.Email;
using Backend.Modules.FomsIntegration;
using Backend.Modules.TaskManagement;
using Backend.Modules.UserAccountManagement;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.UserAccountManagement;

/// <summary>
/// STARS Employee ID standard (AAA-NNN): per-prefix, 1-based, monotonic generation that never reuses retired IDs,
/// uppercase canonicalization on registration, rejection of malformed IDs, and coexistence with legacy 4-digit IDs.
/// </summary>
public class EmployeeNumberGenerationTests
{
    private static AppDbContext CreateDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase($"stars_empnum_{Guid.NewGuid()}")
            .Options;
        return new AppDbContext(options);
    }

    private static UserService CreateService(AppDbContext db, ISystemDiscoveryCache? discoveryCache = null)
    {
        var email = new Mock<IEmailService>();
        email.SetupGet(e => e.IsConfigured).Returns(true);

        return new UserService(
            db,
            email.Object,
            Mock.Of<IEmailVerificationService>(),
            Mock.Of<IAuditLogService>(),
            Mock.Of<IDmsIntegrationService>(),
            Mock.Of<IFomsIntegrationService>(),
            new ConfigurationBuilder().Build(),
            NullLogger<UserService>.Instance,
            systemDiscoveryCache: discoveryCache);
    }

    private static User NewUser(string employeeNumber, bool archived = false, bool deactivated = false) => new()
    {
        Id = Guid.NewGuid(),
        EmployeeNumber = employeeNumber,
        Email = $"{Guid.NewGuid():N}@example.com",
        FirstName = "Test",
        LastName = "User",
        Role = UserRole.Coordinator,
        AllowedSystems = "STARS",
        IsArchived = archived,
        IsDeactivated = deactivated,
        PasswordHash = "x"
    };

    private static async Task SeedAsync(AppDbContext db, params User[] users)
    {
        db.Users.AddRange(users);
        await db.SaveChangesAsync();
    }

    private static RegisterUserDTO NewRegistration(string employeeNumber, string? email = null) => new()
    {
        EmployeeNumber = employeeNumber,
        Email = email ?? $"{Guid.NewGuid():N}@example.com",
        FirstName = "New",
        LastName = "Employee",
        Role = UserRole.Coordinator
    };

    // ── Helper ──────────────────────────────────────────────────────────

    [Theory]
    [InlineData("EMP-001", true)]
    [InlineData("MGR-012", true)]
    [InlineData("CRD-1000", true)]
    [InlineData("EMP-000", false)]
    [InlineData("EMP-0000", false)]
    [InlineData("emp-001", false)]
    [InlineData("EMP-01", false)]
    [InlineData("EMP001", false)]
    [InlineData("EM-001", false)]
    [InlineData("EMPL-001", false)]
    [InlineData("E1P-001", false)]
    [InlineData("0001", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void IsValidNewEmployeeNumber_AcceptsOnlyStructuredPositiveIds(string? value, bool expected)
    {
        Assert.Equal(expected, EmployeeNumberHelper.IsValidNewEmployeeNumber(value));
    }

    [Theory]
    [InlineData(null, "EMP")]
    [InlineData("", "EMP")]
    [InlineData("  ", "EMP")]
    [InlineData("mgr", "MGR")]
    [InlineData(" Crd ", "CRD")]
    public void TryNormalizePrefix_UppercasesAndDefaultsToEmp(string? raw, string expected)
    {
        Assert.True(EmployeeNumberHelper.TryNormalizePrefix(raw, out var prefix));
        Assert.Equal(expected, prefix);
    }

    [Fact]
    public void NormalizeEmployeeNumber_TrimsAndUppercases()
    {
        Assert.Equal("MGR-001", EmployeeNumberHelper.NormalizeEmployeeNumber("  mgr-001 "));
        Assert.Equal(string.Empty, EmployeeNumberHelper.NormalizeEmployeeNumber(null));
    }

    // ── GenerateEmployeeNumberAsync ─────────────────────────────────────

    [Fact]
    public async Task Generate_FirstIdForNewPrefix_StartsAt001()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("EMP-004"));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("MGR");

        Assert.True(result.IsSuccess);
        Assert.Equal("MGR-001", result.Data);
    }

    [Fact]
    public async Task Generate_EmptyDatabase_DefaultPrefixIsEmp001()
    {
        using var db = CreateDb();

        var result = await CreateService(db).GenerateEmployeeNumberAsync();

        Assert.Equal("EMP-001", result.Data);
    }

    [Fact]
    public async Task Generate_IncrementsExistingPrefix()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("CRD-001"));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("CRD");

        Assert.Equal("CRD-002", result.Data);
    }

    [Fact]
    public async Task Generate_IsMonotonic_AndNeverFillsGaps()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("CRD-001"), NewUser("CRD-005"));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("CRD");

        Assert.Equal("CRD-006", result.Data);
    }

    [Fact]
    public async Task Generate_CountsArchivedAndDeactivatedUsers_SoRetiredIdsAreNeverReused()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("CRD-001", archived: true), NewUser("CRD-002", deactivated: true));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("CRD");

        Assert.Equal("CRD-003", result.Data);
    }

    [Fact]
    public async Task Generate_LowercasePrefix_IsNormalized()
    {
        using var db = CreateDb();

        var result = await CreateService(db).GenerateEmployeeNumberAsync("mgr");

        Assert.Equal("MGR-001", result.Data);
    }

    [Fact]
    public async Task Generate_CountsLowercaseRowsStoredBeforeCanonicalization()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("mgr-007"));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("MGR");

        Assert.Equal("MGR-008", result.Data);
    }

    [Fact]
    public async Task Generate_ExpandsPast999()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("EMP-999"));

        var result = await CreateService(db).GenerateEmployeeNumberAsync("EMP");

        Assert.Equal("EMP-1000", result.Data);
    }

    [Theory]
    [InlineData("AB")]
    [InlineData("ABCD")]
    [InlineData("12A")]
    [InlineData("M-R")]
    [InlineData("MÜR")]
    public async Task Generate_RejectsInvalidPrefix(string prefix)
    {
        using var db = CreateDb();

        var result = await CreateService(db).GenerateEmployeeNumberAsync(prefix);

        Assert.False(result.IsSuccess);
        Assert.Null(result.Data);
    }

    [Fact]
    public async Task Generate_CoexistsWithLegacyAndUnhyphenatedIds()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("0000"), NewUser("0001"), NewUser("MGR001"), NewUser("EMP-002"));

        var service = CreateService(db);

        Assert.Equal("EMP-003", (await service.GenerateEmployeeNumberAsync("EMP")).Data);
        Assert.Equal("MGR-001", (await service.GenerateEmployeeNumberAsync("MGR")).Data);
    }

    [Fact]
    public async Task Generate_Performance_2000Users_UnderFiftyMilliseconds()
    {
        using var db = CreateDb();
        var prefixes = new[] { "EMP", "MGR", "CRD", "DSP", "ENC" };
        var users = Enumerable.Range(1, 2000)
            .Select(i => NewUser(EmployeeNumberHelper.Format(prefixes[i % prefixes.Length], i)))
            .ToArray();
        await SeedAsync(db, users);

        var service = CreateService(db);
        await service.GenerateEmployeeNumberAsync("MGR"); // warm up EF query compilation

        var stopwatch = Stopwatch.StartNew();
        var result = await service.GenerateEmployeeNumberAsync("MGR");
        stopwatch.Stop();

        Assert.Equal("MGR-1997", result.Data);
        Assert.True(stopwatch.ElapsedMilliseconds < 50, $"GenerateEmployeeNumberAsync took {stopwatch.ElapsedMilliseconds} ms");
    }

    // ── RegisterAsync ───────────────────────────────────────────────────

    [Fact]
    public async Task Register_LowercaseEmployeeNumber_IsStoredUppercase()
    {
        using var db = CreateDb();

        var result = await CreateService(db).RegisterAsync(NewRegistration("  crd-002 "));

        Assert.True(result.IsSuccess, result.Message);
        Assert.Equal("CRD-002", (await db.Users.SingleAsync()).EmployeeNumber);
    }

    [Theory]
    [InlineData("EMP-000")]
    [InlineData("0002")]
    [InlineData("EMP002")]
    [InlineData("EMP-01")]
    [InlineData("EM-001")]
    [InlineData("EMP-00A")]
    public async Task Register_RejectsNonStructuredOrZeroIds(string employeeNumber)
    {
        using var db = CreateDb();

        var result = await CreateService(db).RegisterAsync(NewRegistration(employeeNumber));

        Assert.False(result.IsSuccess);
        Assert.Contains("AAA-001", result.Message);
        Assert.Empty(db.Users);
    }

    [Fact]
    public async Task Register_DuplicateIsCaseInsensitive()
    {
        using var db = CreateDb();
        await SeedAsync(db, NewUser("mgr-001"));

        var result = await CreateService(db).RegisterAsync(NewRegistration("MGR-001"));

        Assert.False(result.IsSuccess);
        Assert.Equal("Employee number already exists", result.Message);
    }

    [Fact]
    public async Task Register_InvalidatesSystemDiscoveryCache()
    {
        using var db = CreateDb();
        var cache = new MemorySystemDiscoveryCache(new MemoryCache(new MemoryCacheOptions()));
        cache.Set("MGR-001", new DiscoverSystemsResponseDTO { NormalizedIdentifier = "MGR-001" });
        cache.Set("new.manager@example.com", new DiscoverSystemsResponseDTO { NormalizedIdentifier = "new.manager@example.com" });

        var result = await CreateService(db, cache).RegisterAsync(NewRegistration("mgr-001", "new.manager@example.com"));

        Assert.True(result.IsSuccess, result.Message);
        Assert.False(cache.TryGet("MGR-001", out _));
        Assert.False(cache.TryGet("new.manager@example.com", out _));
    }

    // ── Controller ──────────────────────────────────────────────────────

    [Fact]
    public async Task Controller_NextEmployeeNumber_InvalidPrefixReturnsBadRequest()
    {
        using var db = CreateDb();
        var controller = new UserController(CreateService(db), Mock.Of<IAuthService>());

        Assert.IsType<BadRequestObjectResult>(await controller.GetNextEmployeeNumber("AB"));

        var ok = Assert.IsType<OkObjectResult>(await controller.GetNextEmployeeNumber("dsp"));
        var body = Assert.IsType<ApiResponseDTO<string>>(ok.Value);
        Assert.Equal("DSP-001", body.Data);
    }
}
