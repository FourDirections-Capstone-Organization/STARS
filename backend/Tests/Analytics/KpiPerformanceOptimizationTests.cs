using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Analytics;
using Microsoft.EntityFrameworkCore;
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
}
