using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Analytics;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using BackendTask = Backend.Models.Task;

namespace Backend.Tests.Analytics;

public class KpiPerformanceOptimizationTests
{
    private static AppDbContext CreateInMemoryDb()
    {
        var options = new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase("KpiPerfOpt_" + Guid.NewGuid())
            .Options;

        return new AppDbContext(options);
    }

    [Fact]
    public async System.Threading.Tasks.Task CalculateHierarchicalScopeAsync_CompanyLevel_MatchesSingleEmployeeCalculations()
    {
        await using var db = CreateInMemoryDb();

        var now = DateTime.UtcNow;
        var periodStart = now.AddDays(-30);
        var periodEnd = now.AddDays(1);

        var departments = new List<Department>();
        var users = new List<User>();
        var teams = new List<Team>();

        // 4 departments x 8 employees = 32 employees
        for (int d = 0; d < 4; d++)
        {
            var dept = new Department
            {
                Id = Guid.NewGuid(),
                Name = $"Department {d + 1}",
                IsActive = true
            };
            departments.Add(dept);

            var team = new Team
            {
                Id = Guid.NewGuid(),
                Name = $"Team {d + 1}",
                DepartmentId = dept.Id,
                IsActive = true
            };
            teams.Add(team);

            for (int e = 0; e < 8; e++)
            {
                var user = new User
                {
                    Id = Guid.NewGuid(),
                    FirstName = $"Emp{d}_{e}",
                    LastName = "Tester",
                    Email = $"emp{d}_{e}@stars.local",
                    PasswordHash = "hash",
                    Role = e == 0 ? UserRole.Coordinator : UserRole.Courier,
                    DepartmentId = dept.Id,
                    IsActive = true
                };
                users.Add(user);

                db.TeamMembers.Add(new TeamMember
                {
                    Id = Guid.NewGuid(),
                    TeamId = team.Id,
                    UserId = user.Id
                });

                var task = new BackendTask
                {
                    Id = Guid.NewGuid(),
                    Title = $"Task {d}-{e}",
                    Description = "Test",
                    Status = Backend.Models.Enums.TaskStatus.Completed,
                    AssignedDepartmentId = dept.Id,
                    CreatedById = user.Id,
                    CreatedAt = now.AddDays(-5),
                    UpdatedAt = now.AddDays(-1),
                    Deadline = now.AddDays(2)
                };
                db.Tasks.Add(task);

                db.TaskAssignments.Add(new TaskAssignment
                {
                    Id = Guid.NewGuid(),
                    TaskId = task.Id,
                    AssignedUserId = user.Id,
                    AssignedAt = now.AddDays(-5)
                });

                if (e % 2 == 0)
                {
                    db.TaskAttachments.Add(new TaskAttachment
                    {
                        Id = Guid.NewGuid(),
                        TaskId = task.Id,
                        FileName = "proof.pdf",
                        FilePath = "/uploads/proof.pdf",
                        UploadedById = user.Id
                    });
                }

                if (e % 3 == 0)
                {
                    db.AuditLogs.Add(new AuditLog
                    {
                        Id = Guid.NewGuid(),
                        UserId = user.Id,
                        ActionType = AuditActionType.StatusChange,
                        TargetEntity = "Task",
                        TargetEntityId = task.Id,
                        OldValue = "DonePendingReview",
                        NewValue = "InProgress",
                        Timestamp = now.AddDays(-2)
                    });
                }
            }
        }

        db.Departments.AddRange(departments);
        db.Teams.AddRange(teams);
        db.Users.AddRange(users);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);

        var scopeResult = await engine.CalculateHierarchicalScopeAsync(
            departmentId: null,
            teamId: null,
            startDate: periodStart,
            endDate: periodEnd);

        Assert.Equal("Company", scopeResult.ScopeLevel);
        Assert.Equal(4, scopeResult.TotalDepartments);
        Assert.Equal(4, scopeResult.TotalTeams);
        Assert.Equal(32, scopeResult.TotalEmployees);
        Assert.Equal(32, scopeResult.TotalAssignedTasks);
        Assert.Equal(32, scopeResult.CompletedTasksCount);

        // Verify exact numerical parity against single-employee calculation
        var sampleUser = users[0];
        var singleResult = await engine.CalculateEmployeeKpiAsync(sampleUser.Id, periodStart, periodEnd);
        var batchEmployee = scopeResult.Employees.Single(e => e.EmployeeId == sampleUser.Id);

        Assert.Equal(singleResult.OverallScore, batchEmployee.OverallScore);
        Assert.Equal(singleResult.OverallRating, batchEmployee.OverallRating);
        Assert.Equal(singleResult.CompletedTasksCount, batchEmployee.CompletedTasksCount);
        Assert.Equal(singleResult.OnTimeTasksCount, batchEmployee.OnTimeTasksCount);
        Assert.Equal(singleResult.InFullTasksCount, batchEmployee.InFullTasksCount);
        Assert.Equal(singleResult.ReworkTasksCount, batchEmployee.ReworkTasksCount);
    }

    [Fact]
    public async System.Threading.Tasks.Task CalculateHierarchicalScopeAsync_RoleFilterAndEmptyScope_WorksCorrectly()
    {
        await using var db = CreateInMemoryDb();

        var dept = new Department { Id = Guid.NewGuid(), Name = "Ops", IsActive = true };
        db.Departments.Add(dept);
        await db.SaveChangesAsync();

        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);

        var emptyResult = await engine.CalculateHierarchicalScopeAsync(
            departmentId: dept.Id,
            teamId: null,
            startDate: DateTime.UtcNow.AddDays(-7),
            endDate: DateTime.UtcNow,
            roleFilter: UserRole.Courier);

        Assert.Equal("Department", emptyResult.ScopeLevel);
        Assert.Equal(0, emptyResult.TotalEmployees);
        Assert.Equal(0, emptyResult.TotalAssignedTasks);
        Assert.True(emptyResult.OverallScore >= 0.0);
    }

    [Fact]
    public void StartupDdlSql_ContainsAllReportingCompositeIndexes_AndPassesValidation()
    {
        var ddl = DatabaseStartupDdl.StartupDdlSql;
        var errors = DatabaseStartupDdl.ValidateKpiDdl(ddl);
        Assert.Empty(errors);

        Assert.Contains("IX_Tasks_UpdatedAt", ddl);
        Assert.Contains("IX_Tasks_Status_UpdatedAt", ddl);
        Assert.Contains("IX_DmsDeliveryPerformances_CompletedAt", ddl);
        Assert.Contains("IX_DmsDeliveryPerformances_DriverId_CompletedAt", ddl);
        Assert.Contains("IX_TaskDeliveryDetails_Waybill_Status", ddl);
    }

    // ---------------------------------------------------------------------------------------------
    // Phase 5.2 — batch evaluation scale, query-shape stability and config cache behaviour
    // ---------------------------------------------------------------------------------------------

    private sealed class QueryCompileCounter : ILoggerProvider, ILogger
    {
        public int Count;
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (eventId.Id == Microsoft.EntityFrameworkCore.Diagnostics.CoreEventId.QueryCompilationStarting.Id) Interlocked.Increment(ref Count);
        }
    }

    private static readonly UserRole[] FiveRoles = { UserRole.Manager, UserRole.Coordinator, UserRole.Dispatcher, UserRole.Encoder, UserRole.Courier };

    /// <summary>Seeds one department with <paramref name="employees"/> users spread over the 5 KPI roles, each with a task + status history.</summary>
    private static async System.Threading.Tasks.Task<(AppDbContext Db, QueryCompileCounter Counter, DateTime Start, DateTime End)> SeedAsync(
        int employees, string kpiTitleSuffix = "")
    {
        var counter = new QueryCompileCounter();
        var loggerFactory = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Debug).AddProvider(counter));
        var provider = new ServiceCollection().AddEntityFrameworkInMemoryDatabase().AddSingleton<ILoggerFactory>(loggerFactory).BuildServiceProvider();
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase("KpiPerfScale_" + Guid.NewGuid())
            .UseInternalServiceProvider(provider)
            .Options);

        var now = DateTime.UtcNow;
        var dept = new Department { Id = Guid.NewGuid(), Name = "Scale Dept", IsActive = true };
        db.Departments.Add(dept);

        foreach (var role in FiveRoles)
        {
            db.KpiConfigurations.Add(new KpiConfiguration
            {
                Title = $"{role} set{kpiTitleSuffix}", TargetRole = role.ToString(), VersionNumber = 1, IsActive = true,
                EffectiveStartDate = now.AddYears(-1),
                Items = new List<KpiItem>
                {
                    new() { MetricCode = "COMPLETION_RATE", Name = "Completion", Weight = 60, Unit = "%", TargetValue = 95, GreenThreshold = 95, AmberThreshold = 80, RedThreshold = 60, Order = 1 },
                    new() { MetricCode = "AHT", Name = "AHT", Weight = 40, Unit = "hours", TargetValue = 8, GreenThreshold = 8, AmberThreshold = 12, RedThreshold = 16, IsLowerBetter = true, Order = 2 }
                }
            });
        }

        for (int i = 0; i < employees; i++)
        {
            var user = new User
            {
                Id = Guid.NewGuid(), FirstName = $"E{i}", LastName = "Scale", Email = $"e{i}@scale.local", PasswordHash = "x",
                Role = FiveRoles[i % FiveRoles.Length], DepartmentId = dept.Id, IsActive = true, HireDate = now.AddYears(-2)
            };
            db.Users.Add(user);
            var task = new BackendTask
            {
                Id = Guid.NewGuid(), Title = $"T{i}", Description = "d", Status = Backend.Models.Enums.TaskStatus.Completed,
                AssignedDepartmentId = dept.Id, CreatedById = user.Id, CreatedAt = now.AddDays(-5), UpdatedAt = now.AddDays(-1), Deadline = now.AddDays(2)
            };
            db.Tasks.Add(task);
            db.TaskAssignments.Add(new TaskAssignment { Id = Guid.NewGuid(), TaskId = task.Id, AssignedUserId = user.Id, AssignedAt = now.AddDays(-5) });
            db.TaskAttachments.Add(new TaskAttachment { Id = Guid.NewGuid(), TaskId = task.Id, FileName = "p.pdf", FilePath = "/p.pdf", UploadedById = user.Id });
            foreach (var (o, n, h) in new[] { ("InProgress", "OnHold", 24.0), ("OnHold", "InProgress", 30.0) })
            {
                db.AuditLogs.Add(new AuditLog
                {
                    Id = Guid.NewGuid(), UserId = user.Id, ActionType = AuditActionType.StatusChange, TargetEntity = "Task", TargetEntityId = task.Id,
                    OldValue = o, NewValue = n, Description = "status", Module = "Tasks", Timestamp = task.CreatedAt.AddHours(h)
                });
            }
        }

        await db.SaveChangesAsync();
        return (db, counter, now.AddDays(-30), now.AddDays(1));
    }

    [Fact]
    public async System.Threading.Tasks.Task BatchEvaluation_QueryShapeCount_DoesNotGrowWithEmployeeCount()
    {
        // 25 vs 150 employees (5 roles). Per-employee data access would add query work as data grows;
        // a set-based batch keeps the number of distinct query plans constant and small.
        var small = await SeedAsync(25);
        var smallBefore = small.Counter.Count;
        var smallResult = await new KpiCalculationEngine(small.Db, NullLogger<KpiCalculationEngine>.Instance)
            .CalculateHierarchicalScopeAsync(null, null, small.Start, small.End);
        var smallQueries = small.Counter.Count - smallBefore;

        var large = await SeedAsync(150);
        var largeBefore = large.Counter.Count;
        var largeResult = await new KpiCalculationEngine(large.Db, NullLogger<KpiCalculationEngine>.Instance)
            .CalculateHierarchicalScopeAsync(null, null, large.Start, large.End);
        var largeQueries = large.Counter.Count - largeBefore;

        Assert.Equal(25, smallResult.TotalEmployees);
        Assert.Equal(150, largeResult.TotalEmployees);
        Assert.Equal(smallQueries, largeQueries);
        Assert.True(largeQueries <= 25, $"Expected a small constant number of query plans, got {largeQueries}.");

        await small.Db.DisposeAsync();
        await large.Db.DisposeAsync();
    }

    [Fact]
    public async System.Threading.Tasks.Task BatchEvaluation_150EmployeesAcrossFiveRoles_AppliesRoleSpecificConfigsWithinLatencyBudget()
    {
        var (db, _, start, end) = await SeedAsync(150);
        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance);
        await engine.CalculateHierarchicalScopeAsync(null, null, start, end); // warm-up (JIT / query compile)

        var sw = System.Diagnostics.Stopwatch.StartNew();
        var result = await engine.CalculateHierarchicalScopeAsync(null, null, start, end);
        sw.Stop();

        Assert.Equal(150, result.TotalEmployees);
        foreach (var e in result.Employees)
            Assert.Equal($"{e.Role} set", e.ConfigurationTitle); // role isolation holds at scale
        Assert.True(sw.ElapsedMilliseconds < 5000, $"150-employee batch took {sw.ElapsedMilliseconds} ms (budget 5000 ms).");

        await db.DisposeAsync();
    }

    [Fact]
    public async System.Threading.Tasks.Task BatchEvaluation_UsesCachedConfigurations_UntilInvalidatedByWrite()
    {
        using var cache = new MemoryCache(new MemoryCacheOptions());
        var (db, _, start, end) = await SeedAsync(10, kpiTitleSuffix: " v1");
        var engine = new KpiCalculationEngine(db, NullLogger<KpiCalculationEngine>.Instance, cache: cache);

        var first = await engine.CalculateHierarchicalScopeAsync(null, null, start, end);
        Assert.All(first.Employees, e => Assert.EndsWith(" v1", e.ConfigurationTitle));
        Assert.True(cache.TryGetValue(KpiConfigurationCache.ActiveConfigurationsKey, out _));

        foreach (var cfg in await db.KpiConfigurations.ToListAsync()) cfg.Title = cfg.Title.Replace(" v1", " v2");
        await db.SaveChangesAsync();

        var cached = await engine.CalculateHierarchicalScopeAsync(null, null, start, end);
        Assert.All(cached.Employees, e => Assert.EndsWith(" v1", e.ConfigurationTitle)); // cache hit

        KpiConfigurationCache.Invalidate(cache);
        Assert.False(cache.TryGetValue(KpiConfigurationCache.ActiveConfigurationsKey, out _));
        var fresh = await engine.CalculateHierarchicalScopeAsync(null, null, start, end);
        Assert.All(fresh.Employees, e => Assert.EndsWith(" v2", e.ConfigurationTitle));

        await db.DisposeAsync();
    }
}
