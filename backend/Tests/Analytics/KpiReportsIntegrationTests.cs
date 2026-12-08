using System.Security.Claims;
using Backend.Controllers;
using Backend.Data;
using Backend.Middleware;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Analytics;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.TaskManagement;
using FluentAssertions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using BackendTask = Backend.Models.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.Analytics;

/// <summary>
/// KPI Reports integration (plan EC-01..EC-08): configured / custom KPI templates flow through every
/// Reports scope, the read-only template catalog is Coordinator-accessible and cached, and exports carry
/// configured metrics.
/// </summary>
public class KpiReportsIntegrationTests
{
    private static AppDbContext CreateDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase("KpiReportsIntegration_" + Guid.NewGuid())
            .Options);

    private static KpiItem Item(string code, string name, double weight, string? formula = null, string unit = "%") => new()
    {
        MetricCode = code, Name = name, Weight = weight, Unit = unit, TargetValue = 90,
        GreenThreshold = 90, AmberThreshold = 70, RedThreshold = 50, Order = 1,
        IsCustomFormula = formula != null, CustomFormula = formula
    };

    private static KpiConfiguration Config(string title, string? role, IEnumerable<KpiItem> items,
        DateTime? start = null, int version = 1, Guid? parent = null, bool active = true) => new()
    {
        Title = title, TargetRole = role, VersionNumber = version, IsActive = active, ParentConfigurationId = parent,
        EffectiveStartDate = start ?? DateTime.UtcNow.AddYears(-1),
        Items = items.ToList()
    };

    private sealed record Seed(Department Dept, List<User> Users);

    /// <summary>One department with the given employee roles; each employee has one task completed at <paramref name="completedAt"/>.</summary>
    private static async System.Threading.Tasks.Task<Seed> SeedEmployeesAsync(
        AppDbContext db, DateTime completedAt, params UserRole[] roles)
    {
        var dept = new Department { Id = Guid.NewGuid(), Name = "Reports Dept", IsActive = true };
        db.Departments.Add(dept);
        var users = new List<User>();
        var i = 0;
        foreach (var role in roles)
        {
            var user = new User
            {
                Id = Guid.NewGuid(), FirstName = $"E{i}", LastName = role.ToString(), Email = $"e{i}-{Guid.NewGuid():N}@r.local",
                PasswordHash = "x", Role = role, DepartmentId = dept.Id, IsActive = true, HireDate = DateTime.UtcNow.AddYears(-2)
            };
            users.Add(user);
            db.Users.Add(user);
            var task = new BackendTask
            {
                Id = Guid.NewGuid(), Title = $"T{i}", Description = "d", Status = TaskStatus.Completed,
                AssignedDepartmentId = dept.Id, CreatedById = user.Id,
                CreatedAt = completedAt.AddDays(-2), UpdatedAt = completedAt, Deadline = completedAt.AddDays(1)
            };
            db.Tasks.Add(task);
            db.TaskAssignments.Add(new TaskAssignment { Id = Guid.NewGuid(), TaskId = task.Id, AssignedUserId = user.Id, AssignedAt = completedAt.AddDays(-2) });
            i++;
        }
        await db.SaveChangesAsync();
        return new Seed(dept, users);
    }

    private static KpiController CreateController(AppDbContext db, UserRole role, IMemoryCache? cache = null, IKpiCalculationEngine? engine = null)
    {
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, Guid.NewGuid().ToString()),
            new(ClaimTypes.Role, role.ToString())
        };
        return new KpiController(
            engine ?? new Mock<IKpiCalculationEngine>().Object, db, NullLogger<KpiController>.Instance, memoryCache: cache)
        {
            ControllerContext = new ControllerContext
            {
                HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(new ClaimsIdentity(claims, "TestAuth")) }
            }
        };
    }

    // ------------------------------------------------------------------------------------------
    // EC-01: custom-formula configuration selected at Company scope
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task EC01_CompanyScope_AppliesSelectedCustomFormulaConfigToCompanyAndDepartmentRows()
    {
        await using var db = CreateDb();
        var seed = await SeedEmployeesAsync(db, DateTime.UtcNow.AddDays(-1), UserRole.Courier, UserRole.Courier, UserRole.Courier);
        var custom = Config("Custom Ops KPI", null,
            new[] { Item("CUSTOM_DONE", "Custom Done Share", 100, "completed_tasks / total_assigned_tasks * 100") }, version: 3);
        // A competing role-specific config that would win auto-resolution for couriers.
        var competing = Config("Courier Auto KPI", "Courier", new[] { Item("AUTO", "Auto", 100) });
        db.KpiConfigurations.AddRange(custom, competing);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        var withSelection = await engine.CalculateHierarchicalScopeAsync(
            null, null, DateTime.UtcNow.AddDays(-30), DateTime.UtcNow.Date, configurationId: custom.Id);

        withSelection.ScopeLevel.Should().Be("Company");
        withSelection.ConfigurationId.Should().Be(custom.Id);
        withSelection.ConfigurationTitle.Should().Be("Custom Ops KPI");
        withSelection.ConfigurationVersion.Should().Be(3);
        var metric = withSelection.Metrics.Should().ContainSingle().Subject;
        metric.MetricCode.Should().Be("CUSTOM_DONE");
        metric.IsCustomFormula.Should().BeTrue();
        metric.ActualValue.Should().Be(100);
        withSelection.Employees.Should().OnlyContain(e => e.ConfigurationId == custom.Id);
    }

    [Fact]
    public async System.Threading.Tasks.Task EC01_DepartmentScope_AppliesSelectedConfigToDepartmentMetrics()
    {
        await using var db = CreateDb();
        var seed = await SeedEmployeesAsync(db, DateTime.UtcNow.AddDays(-1), UserRole.Courier, UserRole.Courier);
        var custom = Config("Dept Custom KPI", null, new[] { Item("DONE_X2", "Done x2", 100, "completed_tasks * 2", "tasks") }, version: 2);
        db.KpiConfigurations.Add(custom);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        var result = await engine.CalculateHierarchicalScopeAsync(
            seed.Dept.Id, null, DateTime.UtcNow.AddDays(-30), DateTime.UtcNow.Date, configurationId: custom.Id);

        result.ScopeLevel.Should().Be("Department");
        result.ConfigurationId.Should().Be(custom.Id);
        result.ConfigurationVersion.Should().Be(2);
        result.Metrics.Should().ContainSingle(m => m.MetricCode == "DONE_X2" && m.ActualValue == 4);
    }

    // ------------------------------------------------------------------------------------------
    // EC-02: role-scoped config with no role filter auto-scopes employees to TargetRole (FR-058)
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task EC02_RoleScopedConfigWithoutRoleFilter_ScopesEmployeesToTargetRole()
    {
        await using var db = CreateDb();
        await SeedEmployeesAsync(db, DateTime.UtcNow.AddDays(-1),
            UserRole.Courier, UserRole.Courier, UserRole.Encoder, UserRole.Dispatcher);
        var courier = Config("Courier Only KPI", "Courier", new[] { Item("COURIER_DONE", "Courier Done", 100, "completed_tasks", "tasks") });
        db.KpiConfigurations.Add(courier);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        var result = await engine.CalculateHierarchicalScopeAsync(
            null, null, DateTime.UtcNow.AddDays(-30), DateTime.UtcNow.Date, roleFilter: null, configurationId: courier.Id);

        result.TotalEmployees.Should().Be(2);
        result.Employees.Should().OnlyContain(e => e.Role == "Courier");
        result.RoleFilter.Should().Be("Courier");
        result.Metrics.Should().ContainSingle(m => m.MetricCode == "COURIER_DONE" && m.ActualValue == 2);
    }

    // ------------------------------------------------------------------------------------------
    // EC-03: same-day config + same-day task with a date-only endDate
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task EC03_SameDayConfigAndTask_AreIncludedWithDateOnlyEndDate()
    {
        await using var db = CreateDb();
        var today = DateTime.UtcNow.Date;
        // Same-day, non-zero time: after the (midnight) date-only endDate before normalization.
        var completedAt = today.AddHours(10);
        var seed = await SeedEmployeesAsync(db, completedAt, UserRole.Courier);
        var config = Config("Created Today KPI", "Courier",
            new[] { Item("TODAY_DONE", "Done Today", 100, "completed_tasks", "tasks") }, start: today.AddMinutes(5));
        db.KpiConfigurations.Add(config);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        var result = await engine.CalculateHierarchicalScopeAsync(
            null, null, today.AddDays(-7), today, configurationId: config.Id);

        result.ConfigurationId.Should().Be(config.Id);
        result.CompletedTasksCount.Should().Be(1);
        result.PeriodEnd.Should().Be(today.AddDays(1).AddTicks(-1));
    }

    [Fact]
    public void EC03_NormalizeDateRange_ExtendsDateOnlyEndAndIsIdempotent()
    {
        var day = new DateTime(2026, 12, 8, 0, 0, 0, DateTimeKind.Utc);

        var (s1, e1) = KpiCalculationEngine.NormalizeDateRange(day.AddDays(-7), day);
        e1.Should().Be(day.AddDays(1).AddTicks(-1));
        s1.Should().Be(day.AddDays(-7));

        // Idempotent and non-zero time-of-day end values are left untouched.
        KpiCalculationEngine.NormalizeDateRange(s1, e1).End.Should().Be(e1);
        var noon = day.AddHours(12);
        KpiCalculationEngine.NormalizeDateRange(day.AddDays(-1), noon).End.Should().Be(noon);

        // Reversed ranges are swapped.
        var (s2, e2) = KpiCalculationEngine.NormalizeDateRange(day, day.AddDays(-3));
        s2.Should().Be(day.AddDays(-3));
        e2.Should().Be(day.AddDays(1).AddTicks(-1));
    }

    // ------------------------------------------------------------------------------------------
    // EC-04: GET /api/kpi/templates — Coordinator & Manager, latest active versions only, no 403 audit
    // ------------------------------------------------------------------------------------------
    [Fact]
    public void EC04_TemplatesEndpoint_IsCoordinatorAndAbove_AndConfigurationsStaysManagerOnly()
    {
        var templates = typeof(KpiController).GetMethod("GetReportTemplates")!
            .GetCustomAttributes(typeof(AuthorizeAttribute), true).Cast<AuthorizeAttribute>().ToList();
        templates.Should().Contain(a => a.Policy == AuthorizationPolicies.CoordinatorAndAbove);
        templates.Should().NotContain(a => a.Policy == AuthorizationPolicies.ManagerOnly);

        var configs = typeof(KpiController).GetMethod("GetAllConfigurations")!
            .GetCustomAttributes(typeof(AuthorizeAttribute), true).Cast<AuthorizeAttribute>().ToList();
        configs.Should().Contain(a => a.Policy == AuthorizationPolicies.ManagerOnly);
    }

    [Theory]
    [InlineData(UserRole.Coordinator)]
    [InlineData(UserRole.Manager)]
    public async System.Threading.Tasks.Task EC04_TemplatesEndpoint_ReturnsOnlyActiveLatestVersions(UserRole caller)
    {
        await using var db = CreateDb();
        var v1 = Config("Courier KPI", "Courier", new[] { Item("A", "A", 100) }, version: 1);
        db.KpiConfigurations.Add(v1);
        await db.SaveChangesAsync();
        var v2 = Config("Courier KPI", "Courier", new[] { Item("B", "B", 100, "completed_tasks") }, version: 2, parent: v1.Id);
        var inactive = Config("Retired KPI", "Encoder", new[] { Item("C", "C", 100) }, active: false);
        db.KpiConfigurations.AddRange(v2, inactive);
        await db.SaveChangesAsync();

        var controller = CreateController(db, caller, new MemoryCache(new MemoryCacheOptions()));
        var result = await controller.GetReportTemplates();

        var payload = result.Should().BeOfType<OkObjectResult>().Subject.Value
            .Should().BeOfType<ApiResponseDTO<List<KpiReportTemplateOptionDTO>>>().Subject;
        payload.IsSuccess.Should().BeTrue();
        payload.Data!.Select(t => t.Id).Should().Contain(v2.Id)
            .And.NotContain(v1.Id)       // superseded parent version excluded
            .And.NotContain(inactive.Id); // inactive excluded
        var latest = payload.Data!.Single(t => t.Id == v2.Id);
        latest.VersionNumber.Should().Be(2);
        latest.Metrics.Should().ContainSingle(m => m.MetricCode == "B" && m.IsCustomFormula && m.CustomFormula == "completed_tasks");
    }

    [Fact]
    public async System.Threading.Tasks.Task EC04_TemplatesEndpoint_Success_IsNotLoggedAsAccessDenied()
    {
        var audit = new Mock<IAuditLogService>();
        var middleware = new AuditLogAccessMiddleware(ctx => { ctx.Response.StatusCode = 200; return System.Threading.Tasks.Task.CompletedTask; });
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = "/api/kpi/templates";
        ctx.Request.Method = "GET";
        await middleware.InvokeAsync(ctx, audit.Object);

        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), It.IsAny<string>()), Times.Never);

        // Even a hypothetical 403 on the catalog path is not a KpiConfiguration denial (it is not a config-management path).
        var denied = new DefaultHttpContext();
        denied.Request.Path = "/api/kpi/templates";
        denied.Request.Method = "GET";
        var deniedMw = new AuditLogAccessMiddleware(c => { c.Response.StatusCode = 403; return System.Threading.Tasks.Task.CompletedTask; });
        await deniedMw.InvokeAsync(denied, audit.Object);
        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), "KpiConfiguration"), Times.Never);
    }

    // ------------------------------------------------------------------------------------------
    // EC-05: configurations stays 403 + audited for non-managers (FR-063)
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task EC05_ConfigurationsForbidden_StillLogsAccessDenied()
    {
        var audit = new Mock<IAuditLogService>();
        var middleware = new AuditLogAccessMiddleware(ctx => { ctx.Response.StatusCode = 403; return System.Threading.Tasks.Task.CompletedTask; });
        var ctx = new DefaultHttpContext();
        ctx.Request.Path = "/api/kpi/configurations";
        ctx.Request.Method = "GET";
        await middleware.InvokeAsync(ctx, audit.Object);

        audit.Verify(a => a.LogAccessDeniedAsync(It.IsAny<Guid?>(), It.IsAny<string?>(), "KpiConfiguration"), Times.Once);
    }

    // ------------------------------------------------------------------------------------------
    // EC-06: division by zero in a custom formula is safe
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task EC06_CustomFormulaWithZeroTasks_EvaluatesToZeroWithoutNaNOrInfinity()
    {
        await using var db = CreateDb();
        var dept = new Department { Id = Guid.NewGuid(), Name = "Empty Tasks", IsActive = true };
        var user = new User
        {
            Id = Guid.NewGuid(), FirstName = "No", LastName = "Tasks", Email = "n@t.local", PasswordHash = "x",
            Role = UserRole.Courier, DepartmentId = dept.Id, IsActive = true, HireDate = DateTime.UtcNow.AddYears(-2)
        };
        var config = Config("Ratio KPI", null, new[] { Item("RATIO", "Ratio", 100, "completed_tasks / total_assigned_tasks * 100") });
        db.Departments.Add(dept);
        db.Users.Add(user);
        db.KpiConfigurations.Add(config);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        var result = await engine.CalculateHierarchicalScopeAsync(
            null, null, DateTime.UtcNow.AddDays(-7), DateTime.UtcNow.Date, configurationId: config.Id);

        var metric = result.Metrics.Should().ContainSingle().Subject;
        metric.ActualValue.Should().Be(0.0);
        double.IsNaN(metric.ActualValue).Should().BeFalse();
        double.IsInfinity(metric.ActualValue).Should().BeFalse();
        double.IsNaN(result.OverallScore).Should().BeFalse();

        SafeFormulaParser.EvaluateFormula("5 / 0").Should().Be(0.0);
    }

    // ------------------------------------------------------------------------------------------
    // EC-07: scope exports include configured / custom KPI metrics
    // ------------------------------------------------------------------------------------------
    private static KpiHierarchyScopeResultDTO CustomScope() => new()
    {
        ScopeLevel = "Company", ScopeName = "All Departments",
        PeriodStart = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc),
        PeriodEnd = new DateTime(2026, 12, 8, 0, 0, 0, DateTimeKind.Utc),
        ConfigurationId = Guid.NewGuid(), ConfigurationTitle = "Custom Ops KPI", ConfigurationVersion = 3,
        OverallScore = 88.5, OverallRating = "Green",
        Metrics = new List<KpiMetricValueDTO>
        {
            new()
            {
                MetricCode = "CUSTOM_DONE", Name = "Custom Done Share", ActualValue = 92.5, TargetValue = 90, Unit = "%", Weight = 100,
                GreenThreshold = 90, AmberThreshold = 70, RedThreshold = 50, Rating = "Green", WeightedScore = 92.5,
                IsCustomFormula = true, CustomFormula = "completed_tasks / total_assigned_tasks * 100"
            }
        }
    };

    [Fact]
    public void EC07_ScopeExcel_ContainsKpiMetricsWorksheetWithCustomFormula()
    {
        var bytes = new KpiExportService().ExportHierarchyScopeExcel(CustomScope());

        using var wb = new ClosedXML.Excel.XLWorkbook(new MemoryStream(bytes));
        wb.Worksheets.Select(w => w.Name).Should().Contain("KPI Metrics");
        var sheet = wb.Worksheet("KPI Metrics");
        sheet.CellsUsed().Select(c => c.GetString()).Should()
            .Contain("CUSTOM_DONE")
            .And.Contain("completed_tasks / total_assigned_tasks * 100")
            .And.Contain(s => s.Contains("Custom Ops KPI") && s.Contains("v3"));
    }

    [Fact]
    public void EC07_ScopePdf_WithCustomMetricsAndNoMetrics_RendersWithoutThrowing()
    {
        var service = new KpiExportService();

        var pdf = service.ExportHierarchyScopePdf(CustomScope());
        System.Text.Encoding.ASCII.GetString(pdf, 0, 5).Should().Be("%PDF-");

        var noMetrics = CustomScope();
        noMetrics.Metrics.Clear();
        noMetrics.ConfigurationVersion = null;
        service.ExportHierarchyScopePdf(noMetrics).Length.Should().BeGreaterThan(500);
        service.ExportHierarchyScopeExcel(noMetrics).Length.Should().BeGreaterThan(500);
    }

    // ------------------------------------------------------------------------------------------
    // EC-08: cache invalidation
    // ------------------------------------------------------------------------------------------
    [Fact]
    public void EC08_Invalidate_RemovesBothActiveConfigurationsAndReportTemplatesKeys()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        cache.Set(KpiConfigurationCache.ActiveConfigurationsKey, new object());
        cache.Set(KpiConfigurationCache.ReportTemplatesKey, new object());

        KpiConfigurationCache.Invalidate(cache);

        cache.TryGetValue(KpiConfigurationCache.ActiveConfigurationsKey, out _).Should().BeFalse();
        cache.TryGetValue(KpiConfigurationCache.ReportTemplatesKey, out _).Should().BeFalse();
        KpiConfigurationCache.Invalidate(null); // null-safe
    }

    [Fact]
    public async System.Threading.Tasks.Task EC08_DeleteConfiguration_InvalidatesTemplateCatalog()
    {
        await using var db = CreateDb();
        var config = Config("Deletable KPI", "Courier", new[] { Item("D", "D", 100) });
        db.KpiConfigurations.Add(config);
        await db.SaveChangesAsync();

        using var cache = new MemoryCache(new MemoryCacheOptions());
        var controller = CreateController(db, UserRole.Manager, cache);

        await controller.GetReportTemplates();
        cache.TryGetValue(KpiConfigurationCache.ReportTemplatesKey, out List<KpiReportTemplateOptionDTO>? before).Should().BeTrue();
        before!.Should().Contain(t => t.Id == config.Id);
        cache.Set(KpiConfigurationCache.ActiveConfigurationsKey, new object());

        var delete = await controller.DeleteConfiguration(config.Id);
        delete.Should().BeOfType<OkObjectResult>();

        cache.TryGetValue(KpiConfigurationCache.ReportTemplatesKey, out _).Should().BeFalse();
        cache.TryGetValue(KpiConfigurationCache.ActiveConfigurationsKey, out _).Should().BeFalse();

        await controller.GetReportTemplates();
        cache.TryGetValue(KpiConfigurationCache.ReportTemplatesKey, out List<KpiReportTemplateOptionDTO>? after).Should().BeTrue();
        after!.Should().NotContain(t => t.Id == config.Id);
    }

    // ------------------------------------------------------------------------------------------
    // Performance: template catalog cache hit + AST memoization
    // ------------------------------------------------------------------------------------------
    [Fact]
    public async System.Threading.Tasks.Task Perf_TemplatesEndpoint_RepeatCallIsServedFromCache()
    {
        await using var db = CreateDb();
        var config = Config("Cached KPI", "Courier", new[] { Item("E", "E", 100) });
        db.KpiConfigurations.Add(config);
        await db.SaveChangesAsync();

        using var cache = new MemoryCache(new MemoryCacheOptions());
        var controller = CreateController(db, UserRole.Coordinator, cache);
        await controller.GetReportTemplates();

        // Mutate the DB behind the cache: a cache hit must not see it (i.e. performs 0 DB queries).
        db.KpiConfigurations.Add(Config("Added After Cache", "Encoder", new[] { Item("F", "F", 100) }));
        await db.SaveChangesAsync();

        var second = await controller.GetReportTemplates();
        var data = second.Should().BeOfType<OkObjectResult>().Subject.Value
            .Should().BeOfType<ApiResponseDTO<List<KpiReportTemplateOptionDTO>>>().Subject.Data!;
        data.Should().NotContain(t => t.Title == "Added After Cache");
    }

    [Fact]
    public void Perf_SafeFormulaParser_1000CustomFormulaEvaluations_AreMemoizedAndFast()
    {
        const string formula = "(completed_tasks / total_assigned_tasks * 100) + (otif_tasks - rework_tasks) / 2";
        var vars = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase)
        {
            ["completed_tasks"] = 8, ["total_assigned_tasks"] = 10, ["otif_tasks"] = 7, ["rework_tasks"] = 1
        };

        SafeFormulaParser.EvaluateFormula(formula, vars); // warm-up (JIT + AST parse)
        var cachedBefore = SafeFormulaParser.CachedAstCount;

        var sw = System.Diagnostics.Stopwatch.StartNew();
        double last = 0;
        for (var i = 0; i < 1000; i++) last = SafeFormulaParser.EvaluateFormula(formula, vars);
        sw.Stop();

        last.Should().BeApproximately(83.0, 0.0001);
        SafeFormulaParser.CachedAstCount.Should().Be(cachedBefore, "repeat evaluations reuse the memoized AST");
        sw.ElapsedMilliseconds.Should().BeLessThan(50);
    }

    [Fact]
    public void Perf_SafeFormulaParser_AstCacheIsBounded()
    {
        for (var i = 0; i < SafeFormulaParser.MaxCachedAsts + 100; i++)
            SafeFormulaParser.EvaluateFormula($"{i} + 1");

        SafeFormulaParser.CachedAstCount.Should().BeLessThanOrEqualTo(SafeFormulaParser.MaxCachedAsts);
        SafeFormulaParser.EvaluateFormula("2 + 3").Should().Be(5.0); // still evaluates correctly once full
    }
}
