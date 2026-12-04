using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Analytics;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using BackendTask = Backend.Models.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.Analytics;

/// <summary>Phase 3: role isolation, prospective versions, FR-061 parameters, FR-060 scoring, caching.</summary>
public class KpiRoleBasedEngineTests
{
    private static readonly DateTime Now = new(2027, 3, 15, 12, 0, 0, DateTimeKind.Utc);

    private static AppDbContext NewDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options);

    private static KpiConfiguration Config(string? role, int version = 1, DateTime? start = null, DateTime? end = null,
        string metric = "COMPLETION_RATE", string unit = "%", double target = 100, bool lower = false, string? title = null) => new()
    {
        Title = title ?? $"{role ?? "Any"} v{version}",
        TargetRole = role,
        VersionNumber = version,
        EffectiveStartDate = start ?? Now.AddYears(-1),
        EffectiveEndDate = end,
        IsActive = true,
        Items = new List<KpiItem>
        {
            new() { MetricCode = metric, Name = metric, Weight = 100, Unit = unit, TargetValue = target,
                    GreenThreshold = target, AmberThreshold = target * 0.8, RedThreshold = target * 0.6, IsLowerBetter = lower, Order = 1 }
        }
    };

    private static User Employee(UserRole role = UserRole.Courier, DateTime? hire = null) => new()
    {
        Id = Guid.NewGuid(), EmployeeNumber = "E-" + Guid.NewGuid().ToString("N")[..6], FirstName = "Test", LastName = role.ToString(),
        Email = $"{Guid.NewGuid():N}@x.com", Role = role, HireDate = hire ?? Now.AddYears(-3)
    };

    private static BackendTask Task(User u, TaskStatus status, double handlingHours = 2, double deadlineHoursFromStart = 10,
        string? cancelReason = null, bool attachment = true)
    {
        var start = Now.AddDays(-2);
        return new BackendTask
        {
            Id = Guid.NewGuid(), Title = "t", Status = status, Deadline = start.AddHours(deadlineHoursFromStart),
            CreatedAt = start, UpdatedAt = start.AddHours(handlingHours), CancellationReason = cancelReason,
            Assignments = new List<TaskAssignment> { new() { AssignedUserId = u.Id, AssignedAt = start } },
            Attachments = attachment ? new List<TaskAttachment> { new() { FileName = "a.pdf", FilePath = "/a.pdf" } } : new List<TaskAttachment>()
        };
    }

    private static KpiCalculationEngine Engine(AppDbContext db, IMemoryCache? cache = null) =>
        new(db, NullLogger<KpiCalculationEngine>.Instance, cache: cache);

    private static System.Threading.Tasks.Task<Backend.Models.DTOs.EmployeeKpiEvaluationResultDTO> Eval(KpiCalculationEngine e, User u) =>
        e.CalculateEmployeeKpiAsync(u.Id, Now.AddDays(-5), Now);

    [Fact]
    public async System.Threading.Tasks.Task RoleIsolation_ConfigForOneRoleIsNeverAppliedToAnother()
    {
        using var db = NewDb();
        var courierCfg = Config("Courier", title: "Courier set");
        var encoderCfg = Config("Encoder", title: "Encoder set");
        var encoder = Employee(UserRole.Encoder);
        db.KpiConfigurations.AddRange(courierCfg, encoderCfg);
        db.Users.Add(encoder);
        await db.SaveChangesAsync();

        var r = await Eval(Engine(db), encoder);
        Assert.Equal("Encoder set", r.ConfigurationTitle);

        // explicitly requesting the Courier config for an Encoder must not apply it
        var forced = await Engine(db).CalculateEmployeeKpiAsync(encoder.Id, Now.AddDays(-5), Now, courierCfg.Id);
        Assert.NotEqual("Courier set", forced.ConfigurationTitle);
    }

    [Fact]
    public async System.Threading.Tasks.Task ProspectiveVersioning_PastPeriodUsesV1_FuturePeriodUsesV2()
    {
        using var db = NewDb();
        var cutover = Now.AddDays(10);
        db.KpiConfigurations.AddRange(
            Config("Courier", 1, Now.AddYears(-1), cutover.AddSeconds(-1), title: "v1"),
            Config("Courier", 2, cutover, null, title: "v2"));
        var u = Employee();
        db.Users.Add(u);
        await db.SaveChangesAsync();
        var engine = Engine(db);

        var past = await engine.CalculateEmployeeKpiAsync(u.Id, Now.AddDays(-5), Now);
        Assert.Equal("v1", past.ConfigurationTitle);
        Assert.Equal(1, past.ConfigurationVersion);

        var future = await engine.CalculateEmployeeKpiAsync(u.Id, cutover.AddDays(1), cutover.AddDays(5));
        Assert.Equal("v2", future.ConfigurationTitle);
        Assert.Equal(2, future.ConfigurationVersion);
    }

    [Fact]
    public async System.Threading.Tasks.Task GraceWindow_CountsLateCompletionWithinMinutesAsOnTime()
    {
        using var db = NewDb();
        var u = Employee();
        // completes 2h after start, deadline at 1.5h -> 30 min late
        db.Tasks.Add(Task(u, TaskStatus.Completed, handlingHours: 2, deadlineHoursFromStart: 1.5));
        var strict = Config("Courier", metric: "OTIF", title: "strict");
        db.KpiConfigurations.Add(strict);
        db.Users.Add(u);
        await db.SaveChangesAsync();
        Assert.Equal(0, (await Eval(Engine(db), u)).OnTimeTasksCount);

        strict.OnTimeGraceWindowMinutes = 45;
        await db.SaveChangesAsync();
        Assert.Equal(1, (await Eval(Engine(db), u)).OnTimeTasksCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task OnHoldTime_IsDeductedFromHandlingTimeAndSla()
    {
        using var db = NewDb();
        var u = Employee();
        var t = Task(u, TaskStatus.Completed, handlingHours: 6, deadlineHoursFromStart: 4);
        var start = t.CreatedAt;
        db.Tasks.Add(t);
        db.Users.Add(u);
        db.KpiConfigurations.Add(Config("Courier", metric: "AHT", unit: "hours", target: 4, lower: true));
        foreach (var (o, n, h) in new[] { ("InProgress", "OnHold", 1.0), ("OnHold", "InProgress", 3.0) })
            db.AuditLogs.Add(new AuditLog { ActionType = AuditActionType.StatusChange, TargetEntity = "Task", TargetEntityId = t.Id,
                OldValue = o, NewValue = n, Description = "status", Module = "Tasks", Timestamp = start.AddHours(h) });
        await db.SaveChangesAsync();

        var r = await Eval(Engine(db), u);
        Assert.Equal(4.0, r.TotalHandlingHours);   // 6h - 2h held
        Assert.Equal(1, r.OnTimeTasksCount);       // 6h > 4h deadline, but 2h hold pauses SLA -> 4h+2h

        var cfg = await db.KpiConfigurations.FirstAsync();
        cfg.ExcludeOnHoldTime = false;
        await db.SaveChangesAsync();
        var r2 = await Eval(Engine(db), u);
        Assert.Equal(6.0, r2.TotalHandlingHours);
        Assert.Equal(0, r2.OnTimeTasksCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task CancelledAndCustomerCausedTasks_AreExcludedPerConfig()
    {
        using var db = NewDb();
        var u = Employee();
        db.Tasks.AddRange(
            Task(u, TaskStatus.Completed),
            Task(u, TaskStatus.Cancelled, cancelReason: "Customer refused delivery"),
            Task(u, TaskStatus.Cancelled, cancelReason: "Internal error"));
        var cfg = Config("Courier");
        db.KpiConfigurations.Add(cfg);
        db.Users.Add(u);
        await db.SaveChangesAsync();
        Assert.Equal(1, (await Eval(Engine(db), u)).TotalAssignedTasks);

        cfg.ExcludeCancelledTasks = false; // customer-caused still excluded
        await db.SaveChangesAsync();
        Assert.Equal(2, (await Eval(Engine(db), u)).TotalAssignedTasks);

        cfg.ExcludeCustomerCausedFailures = false;
        await db.SaveChangesAsync();
        Assert.Equal(3, (await Eval(Engine(db), u)).TotalAssignedTasks);
    }

    [Fact]
    public async System.Threading.Tasks.Task MinimumTaskCount_BelowThreshold_IsInsufficientData()
    {
        using var db = NewDb();
        var u = Employee();
        db.Tasks.Add(Task(u, TaskStatus.Completed));
        var cfg = Config("Courier");
        cfg.MinimumTaskCount = 3;
        db.KpiConfigurations.Add(cfg);
        db.Users.Add(u);
        await db.SaveChangesAsync();

        var r = await Eval(Engine(db), u);
        Assert.Equal("InsufficientData", r.ScoringStatus);
        Assert.Equal(0.0, r.OverallScore);
        Assert.False(string.IsNullOrEmpty(r.ScoringStatusReason));

        cfg.MinimumTaskCount = 1;
        await db.SaveChangesAsync();
        Assert.Equal("Scored", (await Eval(Engine(db), u)).ScoringStatus);
    }

    [Fact]
    public async System.Threading.Tasks.Task NewHireGrace_RecentHire_IsUnscored_ButFallsBackToCreatedAt()
    {
        using var db = NewDb();
        var hired = Employee(hire: Now.AddDays(-10));
        var veteran = Employee(hire: Now.AddDays(-400));
        var cfg = Config("Courier");
        cfg.NewHireGraceDays = 30;
        db.KpiConfigurations.Add(cfg);
        db.Users.AddRange(hired, veteran);
        db.Tasks.Add(Task(hired, TaskStatus.Completed));
        db.Tasks.Add(Task(veteran, TaskStatus.Completed));
        await db.SaveChangesAsync();

        var engine = Engine(db);
        var h = await Eval(engine, hired);
        Assert.Equal("NewHireGrace", h.ScoringStatus);
        Assert.Equal(0.0, h.OverallScore);
        Assert.Equal("Scored", (await Eval(engine, veteran)).ScoringStatus);
    }

    [Fact]
    public async System.Threading.Tasks.Task ZeroCompletedTasks_AhtScoresZero_NotFullWeight()
    {
        using var db = NewDb();
        var u = Employee();
        db.Tasks.Add(Task(u, TaskStatus.InProgress));
        db.KpiConfigurations.Add(Config("Courier", metric: "AHT", unit: "hours", target: 4, lower: true));
        db.Users.Add(u);
        await db.SaveChangesAsync();
        Assert.Equal(0.0, (await Eval(Engine(db), u)).OverallScore);
    }

    [Theory]
    [InlineData(80.0, 80.0)]   // percentage uses value directly (target 95 ignored)
    [InlineData(100.0, 100.0)]
    public void PercentageKpi_UsesValueDirectly(double actualPct, double expectedScore)
    {
        var engine = Engine(NewDb());
        var cfg = Config("Courier", metric: "COMPLETION_RATE", target: 95);
        int completed = (int)actualPct;
        var (_, score, _) = engine.EvaluateMetrics(cfg, 100, completed, 0, 0, 0, 0, completed, 0);
        Assert.Equal(expectedScore, score);
    }

    [Theory]
    [InlineData(2.0, 100.0)]  // at/under target -> full
    [InlineData(8.0, 50.0)]   // target / actual
    public void TimeBasedKpi_UsesTargetOverActual_CappedAt100(double ahtHours, double expectedScore)
    {
        var engine = Engine(NewDb());
        var cfg = Config("Courier", metric: "AHT", unit: "hours", target: 4, lower: true);
        var (_, score, _) = engine.EvaluateMetrics(cfg, 1, 1, 1, 1, 1, 0, 1, ahtHours);
        Assert.Equal(expectedScore, score);
    }

    [Fact]
    public async System.Threading.Tasks.Task ActiveConfigurations_AreCached_UntilInvalidated()
    {
        using var db = NewDb();
        var u = Employee();
        db.Users.Add(u);
        db.KpiConfigurations.Add(Config("Courier", title: "first"));
        await db.SaveChangesAsync();
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var engine = Engine(db, cache);

        Assert.Equal("first", (await Eval(engine, u)).ConfigurationTitle);

        var cfg = await db.KpiConfigurations.FirstAsync();
        cfg.Title = "second";
        await db.SaveChangesAsync();
        Assert.Equal("first", (await Eval(engine, u)).ConfigurationTitle); // served from cache

        KpiConfigurationCache.Invalidate(cache);
        Assert.Equal("second", (await Eval(engine, u)).ConfigurationTitle);
    }
}
