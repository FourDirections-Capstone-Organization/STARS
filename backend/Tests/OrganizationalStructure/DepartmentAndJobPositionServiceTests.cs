using System.Diagnostics;
using System.Security.Claims;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Moq;
using Backend.Controllers;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.OrganizationalStructure;
using Backend.Modules.TaskManagement;
using Xunit;
using Xunit.Abstractions;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.OrganizationalStructure;

/// <summary>
/// Covers the includeInactive list filter, the deactivate (DeleteAsync) and reactivate
/// (ActivateAsync) lifecycle, the projection-based GetByIdAsync counts and the activate
/// endpoints' status codes. The seeded latency benchmark is in <see cref="OrgStructureQueryBenchmarkTests"/>.
/// </summary>
public class DepartmentAndJobPositionServiceTests
{
    private static AppDbContext CreateDbContext() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(databaseName: Guid.NewGuid().ToString())
            .Options);

    internal static User NewUser(UserRole role, Guid? departmentId = null, Guid? jobPositionId = null,
        bool isActive = true, bool isDeactivated = false)
    {
        var id = Guid.NewGuid();
        return new User
        {
            Id = id,
            EmployeeNumber = $"EMP-{id.ToString()[..8]}",
            Email = $"{id:N}@test.local",
            PasswordHash = "hash",
            FirstName = "Test",
            LastName = role.ToString(),
            Role = role,
            DepartmentId = departmentId,
            JobPositionId = jobPositionId,
            IsActive = isActive,
            IsDeactivated = isDeactivated
        };
    }

    internal static Department NewDepartment(string name, bool isActive = true) =>
        new() { Id = Guid.NewGuid(), Name = name, IsActive = isActive, CreatedAt = DateTime.UtcNow };

    internal static JobPosition NewPosition(string name, Guid departmentId, bool isActive = true) =>
        new() { Id = Guid.NewGuid(), Name = name, DepartmentId = departmentId, IsActive = isActive, CreatedAt = DateTime.UtcNow };

    internal sealed class Fixture
    {
        public required AppDbContext Db { get; init; }
        public required Mock<IAuditLogService> Audit { get; init; }
        public required DepartmentService Departments { get; init; }
        public required JobPositionService Positions { get; init; }
        public required User Manager { get; init; }
    }

    internal static async Task<Fixture> CreateFixtureAsync()
    {
        var db = CreateDbContext();
        var audit = new Mock<IAuditLogService>();
        var manager = NewUser(UserRole.Manager);
        db.Users.Add(manager);
        await db.SaveChangesAsync();
        return new Fixture
        {
            Db = db,
            Audit = audit,
            Departments = new DepartmentService(db, audit.Object),
            Positions = new JobPositionService(db),
            Manager = manager
        };
    }

    private static ControllerContext ControllerContextFor(Guid userId) => new()
    {
        HttpContext = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity(new[]
            {
                new Claim(ClaimTypes.NameIdentifier, userId.ToString()),
                new Claim(ClaimTypes.Role, "Manager")
            }, "TestAuth"))
        }
    };

    // ─── GetAllAsync / GetByDepartmentAsync: includeInactive ──────────────────

    [Fact]
    public async Task DepartmentGetAll_Default_ExcludesInactiveDepartments()
    {
        var f = await CreateFixtureAsync();
        f.Db.Departments.AddRange(NewDepartment("Dispatch Team"), NewDepartment("Archive Team", isActive: false));
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.GetAllAsync(1, 100);

        Assert.True(result.IsSuccess);
        Assert.Equal(1, result.Data!.TotalCount);
        Assert.All(result.Data.Items, d => Assert.True(d.IsActive));
        Assert.DoesNotContain(result.Data.Items, d => d.Name == "Archive Team");
    }

    [Fact]
    public async Task DepartmentGetAll_IncludeInactive_ReturnsActiveFirstThenByName()
    {
        var f = await CreateFixtureAsync();
        f.Db.Departments.AddRange(
            NewDepartment("Zulu Team"),
            NewDepartment("Alpha Archive", isActive: false),
            NewDepartment("Bravo Team"));
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.GetAllAsync(1, 100, includeInactive: true);

        Assert.True(result.IsSuccess);
        Assert.Equal(3, result.Data!.TotalCount);
        Assert.Equal(new[] { "Bravo Team", "Zulu Team", "Alpha Archive" }, result.Data.Items.Select(d => d.Name));
        Assert.False(result.Data.Items.Last().IsActive);
    }

    [Fact]
    public async Task PositionGetAll_DefaultExcludesInactive_IncludeInactiveReturnsBoth()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.AddRange(NewPosition("Courier", dept.Id), NewPosition("Legacy Clerk", dept.Id, isActive: false));
        await f.Db.SaveChangesAsync();

        var activeOnly = await f.Positions.GetAllAsync(1, 100);
        var all = await f.Positions.GetAllAsync(1, 100, includeInactive: true);

        Assert.Equal(new[] { "Courier" }, activeOnly.Data!.Items.Select(p => p.Name));
        Assert.Equal(2, all.Data!.TotalCount);
        Assert.Contains(all.Data.Items, p => p.Name == "Legacy Clerk" && !p.IsActive && p.DepartmentName == "Dispatch Team");
    }

    [Fact]
    public async Task PositionGetByDepartment_IncludeInactive_ScopesToDepartment()
    {
        var f = await CreateFixtureAsync();
        var dispatch = NewDepartment("Dispatch Team");
        var forwarding = NewDepartment("Forwarding Team");
        f.Db.Departments.AddRange(dispatch, forwarding);
        f.Db.JobPositions.AddRange(
            NewPosition("Courier", dispatch.Id),
            NewPosition("Old Courier", dispatch.Id, isActive: false),
            NewPosition("Forwarder", forwarding.Id),
            NewPosition("Old Forwarder", forwarding.Id, isActive: false));
        await f.Db.SaveChangesAsync();

        var activeOnly = await f.Positions.GetByDepartmentAsync(dispatch.Id, 1, 100);
        var all = await f.Positions.GetByDepartmentAsync(dispatch.Id, 1, 100, includeInactive: true);

        Assert.Equal(new[] { "Courier" }, activeOnly.Data!.Items.Select(p => p.Name));
        Assert.Equal(new[] { "Courier", "Old Courier" }, all.Data!.Items.Select(p => p.Name));
    }

    // ─── GetByIdAsync: projected counts ───────────────────────────────────────

    [Fact]
    public async Task DepartmentGetById_ProjectsActiveUserAndPositionCounts()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        var courier = NewPosition("Courier", dept.Id);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.AddRange(courier, NewPosition("Dispatcher", dept.Id), NewPosition("Retired Role", dept.Id, isActive: false));
        f.Db.Users.AddRange(
            NewUser(UserRole.Dispatcher, dept.Id, courier.Id),
            NewUser(UserRole.Dispatcher, dept.Id, courier.Id),
            NewUser(UserRole.Dispatcher, dept.Id, courier.Id, isActive: true, isDeactivated: true),
            NewUser(UserRole.Dispatcher, dept.Id, courier.Id, isActive: false));
        await f.Db.SaveChangesAsync();

        var deptResult = await f.Departments.GetByIdAsync(dept.Id);
        var posResult = await f.Positions.GetByIdAsync(courier.Id);

        Assert.True(deptResult.IsSuccess);
        Assert.Equal(2, deptResult.Data!.UserCount);
        Assert.Equal(2, deptResult.Data.PositionCount);
        Assert.True(posResult.IsSuccess);
        Assert.Equal(2, posResult.Data!.UserCount);
        Assert.Equal("Dispatch Team", posResult.Data.DepartmentName);
    }

    [Fact]
    public async Task GetById_InactiveRecords_ReturnNotFound()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Archive Team", isActive: false);
        var pos = NewPosition("Archived Role", dept.Id, isActive: false);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.Add(pos);
        await f.Db.SaveChangesAsync();

        Assert.False((await f.Departments.GetByIdAsync(dept.Id)).IsSuccess);
        Assert.False((await f.Positions.GetByIdAsync(pos.Id)).IsSuccess);
    }

    // ─── DeleteAsync (deactivate) ─────────────────────────────────────────────

    [Fact]
    public async Task DepartmentDelete_WithActiveUser_IsBlocked()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        f.Db.Departments.Add(dept);
        f.Db.Users.Add(NewUser(UserRole.Dispatcher, dept.Id));
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.DeleteAsync(dept.Id, f.Manager.Id);

        Assert.False(result.IsSuccess);
        Assert.Contains("active users", result.Message);
        Assert.True((await f.Db.Departments.AsNoTracking().SingleAsync(d => d.Id == dept.Id)).IsActive);
    }

    [Fact]
    public async Task DepartmentDelete_WithOnlyDeactivatedUsers_Succeeds_AndAppearsUnderIncludeInactive()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        f.Db.Departments.Add(dept);
        f.Db.Users.AddRange(
            NewUser(UserRole.Dispatcher, dept.Id, isActive: true, isDeactivated: true),
            NewUser(UserRole.Dispatcher, dept.Id, isActive: false));
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.DeleteAsync(dept.Id, f.Manager.Id);
        var activeOnly = await f.Departments.GetAllAsync(1, 100);
        var all = await f.Departments.GetAllAsync(1, 100, includeInactive: true);

        Assert.True(result.IsSuccess);
        Assert.DoesNotContain(activeOnly.Data!.Items, d => d.Id == dept.Id);
        Assert.Contains(all.Data!.Items, d => d.Id == dept.Id && !d.IsActive);
        f.Audit.Verify(a => a.LogAsync(f.Manager.Id, AuditActionType.Delete, "Department", dept.Id,
            It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task DepartmentDelete_AlreadyInactive_IsRejected()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Archive Team", isActive: false);
        f.Db.Departments.Add(dept);
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.DeleteAsync(dept.Id, f.Manager.Id);

        Assert.False(result.IsSuccess);
        Assert.Equal("Department is already inactive", result.Message);
    }

    [Fact]
    public async Task PositionDelete_BlocksActiveUsers_AllowsDeactivatedUsers_RejectsAlreadyInactive()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        var staffed = NewPosition("Courier", dept.Id);
        var vacant = NewPosition("Night Courier", dept.Id);
        var inactive = NewPosition("Legacy Clerk", dept.Id, isActive: false);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.AddRange(staffed, vacant, inactive);
        f.Db.Users.AddRange(
            NewUser(UserRole.Courier, dept.Id, staffed.Id),
            NewUser(UserRole.Courier, dept.Id, vacant.Id, isActive: true, isDeactivated: true));
        await f.Db.SaveChangesAsync();

        var blocked = await f.Positions.DeleteAsync(staffed.Id);
        var allowed = await f.Positions.DeleteAsync(vacant.Id);
        var rejected = await f.Positions.DeleteAsync(inactive.Id);

        Assert.False(blocked.IsSuccess);
        Assert.Contains("active users", blocked.Message);
        Assert.True(allowed.IsSuccess);
        Assert.False((await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == vacant.Id)).IsActive);
        Assert.False(rejected.IsSuccess);
        Assert.Equal("Job position is already inactive", rejected.Message);
    }

    // ─── ActivateAsync (reactivate) ───────────────────────────────────────────

    [Fact]
    public async Task DepartmentActivate_RestoresInactiveDepartment_AndWritesAuditLog()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Archive Team", isActive: false);
        f.Db.Departments.Add(dept);
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.ActivateAsync(dept.Id, f.Manager.Id);

        Assert.True(result.IsSuccess);
        Assert.True(result.Data!.IsActive);
        var stored = await f.Db.Departments.AsNoTracking().SingleAsync(d => d.Id == dept.Id);
        Assert.True(stored.IsActive);
        Assert.NotNull(stored.UpdatedAt);
        f.Audit.Verify(a => a.LogAsync(f.Manager.Id, AuditActionType.Update, "Department", dept.Id,
            It.IsAny<string?>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string?>(), It.IsAny<string?>()), Times.Once);
    }

    [Fact]
    public async Task DepartmentActivate_RejectsAlreadyActive_MissingAndNonManager()
    {
        var f = await CreateFixtureAsync();
        var active = NewDepartment("Dispatch Team");
        var inactive = NewDepartment("Archive Team", isActive: false);
        var staff = NewUser(UserRole.Dispatcher);
        f.Db.Departments.AddRange(active, inactive);
        f.Db.Users.Add(staff);
        await f.Db.SaveChangesAsync();

        Assert.Equal("Department is already active", (await f.Departments.ActivateAsync(active.Id, f.Manager.Id)).Message);
        Assert.Equal("Department not found", (await f.Departments.ActivateAsync(Guid.NewGuid(), f.Manager.Id)).Message);
        var nonManager = await f.Departments.ActivateAsync(inactive.Id, staff.Id);
        Assert.False(nonManager.IsSuccess);
        Assert.Contains("Only Managers", nonManager.Message);
        Assert.False((await f.Db.Departments.AsNoTracking().SingleAsync(d => d.Id == inactive.Id)).IsActive);
    }

    [Fact]
    public async Task DepartmentActivate_ActiveNameConflict_CaseInsensitive_IsBlocked()
    {
        var f = await CreateFixtureAsync();
        var old = NewDepartment("Dispatch Team", isActive: false);
        f.Db.Departments.AddRange(old, NewDepartment("DISPATCH team"));
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.ActivateAsync(old.Id, f.Manager.Id);

        Assert.False(result.IsSuccess);
        Assert.Contains("active department with this name already exists", result.Message);
        Assert.False((await f.Db.Departments.AsNoTracking().SingleAsync(d => d.Id == old.Id)).IsActive);
    }

    [Fact]
    public async Task PositionActivate_RestoresInactivePosition()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        var pos = NewPosition("Legacy Clerk", dept.Id, isActive: false);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.Add(pos);
        await f.Db.SaveChangesAsync();

        var result = await f.Positions.ActivateAsync(pos.Id);

        Assert.True(result.IsSuccess);
        Assert.True(result.Data!.IsActive);
        Assert.Equal("Dispatch Team", result.Data.DepartmentName);
        Assert.True((await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == pos.Id)).IsActive);
    }

    [Fact]
    public async Task PositionActivate_InactiveParentDepartment_IsBlocked()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Archive Team", isActive: false);
        var pos = NewPosition("Archivist", dept.Id, isActive: false);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.Add(pos);
        await f.Db.SaveChangesAsync();

        var result = await f.Positions.ActivateAsync(pos.Id);

        Assert.False(result.IsSuccess);
        Assert.Equal("Cannot activate job position because its parent department is inactive. Activate the department first.", result.Message);
        Assert.False((await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == pos.Id)).IsActive);
    }

    [Fact]
    public async Task PositionActivate_ActiveNameConflictInSameDepartment_IsBlocked_ButOtherDepartmentIsFine()
    {
        var f = await CreateFixtureAsync();
        var dispatch = NewDepartment("Dispatch Team");
        var forwarding = NewDepartment("Forwarding Team");
        var conflicted = NewPosition("Courier", dispatch.Id, isActive: false);
        var free = NewPosition("Courier", forwarding.Id, isActive: false);
        f.Db.Departments.AddRange(dispatch, forwarding);
        f.Db.JobPositions.AddRange(conflicted, free, NewPosition("COURIER", dispatch.Id));
        await f.Db.SaveChangesAsync();

        var blocked = await f.Positions.ActivateAsync(conflicted.Id);
        var allowed = await f.Positions.ActivateAsync(free.Id);

        Assert.False(blocked.IsSuccess);
        Assert.Contains("active position with this name already exists", blocked.Message);
        Assert.True(allowed.IsSuccess);
    }

    [Fact]
    public async Task PositionActivate_AlreadyActiveOrMissing_IsRejected()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Dispatch Team");
        var pos = NewPosition("Courier", dept.Id);
        f.Db.Departments.Add(dept);
        f.Db.JobPositions.Add(pos);
        await f.Db.SaveChangesAsync();

        Assert.Equal("Job position is already active", (await f.Positions.ActivateAsync(pos.Id)).Message);
        Assert.Equal("Job position not found", (await f.Positions.ActivateAsync(Guid.NewGuid())).Message);
    }

    // ─── PATCH /{id}/activate status codes ────────────────────────────────────

    [Fact]
    public async Task DepartmentController_Activate_Returns200_400_404()
    {
        var f = await CreateFixtureAsync();
        var inactive = NewDepartment("Archive Team", isActive: false);
        var active = NewDepartment("Dispatch Team");
        f.Db.Departments.AddRange(inactive, active);
        await f.Db.SaveChangesAsync();
        var controller = new DepartmentController(f.Departments) { ControllerContext = ControllerContextFor(f.Manager.Id) };

        Assert.IsType<OkObjectResult>(await controller.Activate(inactive.Id));
        Assert.IsType<BadRequestObjectResult>(await controller.Activate(active.Id));
        Assert.IsType<NotFoundObjectResult>(await controller.Activate(Guid.NewGuid()));
    }

    [Fact]
    public async Task JobPositionController_Activate_Returns200_400_404()
    {
        var f = await CreateFixtureAsync();
        var activeDept = NewDepartment("Dispatch Team");
        var inactiveDept = NewDepartment("Archive Team", isActive: false);
        var restorable = NewPosition("Courier", activeDept.Id, isActive: false);
        var orphaned = NewPosition("Archivist", inactiveDept.Id, isActive: false);
        f.Db.Departments.AddRange(activeDept, inactiveDept);
        f.Db.JobPositions.AddRange(restorable, orphaned);
        await f.Db.SaveChangesAsync();
        var controller = new JobPositionController(f.Positions) { ControllerContext = ControllerContextFor(f.Manager.Id) };

        Assert.IsType<OkObjectResult>(await controller.Activate(restorable.Id));
        Assert.IsType<BadRequestObjectResult>(await controller.Activate(orphaned.Id));
        Assert.IsType<NotFoundObjectResult>(await controller.Activate(Guid.NewGuid()));
    }

    [Fact]
    public async Task DepartmentDelete_NonManager_IsRejected_AndDepartmentStaysActive()
    {
        var f = await CreateFixtureAsync();
        var dept = NewDepartment("Night Ops Team");
        var staff = NewUser(UserRole.Coordinator);
        f.Db.Departments.Add(dept);
        f.Db.Users.Add(staff);
        await f.Db.SaveChangesAsync();

        var result = await f.Departments.DeleteAsync(dept.Id, staff.Id);

        Assert.False(result.IsSuccess);
        Assert.Equal("Only Managers are allowed to modify department groupings", result.Message);
        Assert.False((await f.Departments.DeleteAsync(dept.Id, Guid.NewGuid())).IsSuccess);
        Assert.True((await f.Db.Departments.AsNoTracking().SingleAsync(d => d.Id == dept.Id)).IsActive);
    }
}

/// <summary>
/// Startup seeding (SeedDefaultDepartmentsAsync / SeedDefaultPositionsAsync) runs on every
/// backend restart. Calling the seeders again simulates a restart or idle recycle; it must not
/// undo Manager activations or deactivations, or move people out of active departments.
/// </summary>
public class DepartmentStartupSeedingTests
{
    private const string Coord = "Coordinator & Customer Service Team";
    private const string Dispatch = "Dispatch Team";
    private const string Forwarding = "Forwarding Team";

    private static Department NewDepartment(string name, bool isActive = true) =>
        DepartmentAndJobPositionServiceTests.NewDepartment(name, isActive);

    private static JobPosition NewPosition(string name, Guid departmentId, bool isActive = true) =>
        DepartmentAndJobPositionServiceTests.NewPosition(name, departmentId, isActive);

    private static User NewUser(UserRole role, Guid? departmentId = null, Guid? jobPositionId = null,
        bool isActive = true, bool isDeactivated = false) =>
        DepartmentAndJobPositionServiceTests.NewUser(role, departmentId, jobPositionId, isActive, isDeactivated);

    private static async Task RestartAsync(DepartmentService service)
    {
        await service.SeedDefaultDepartmentsAsync();
        await service.SeedDefaultPositionsAsync();
    }

    private static async Task<Department> StoredAsync(AppDbContext db, Guid id) =>
        await db.Departments.AsNoTracking().SingleAsync(d => d.Id == id);

    private static async Task<Guid?> DepartmentOfAsync(AppDbContext db, Guid userId) =>
        (await db.Users.AsNoTracking().SingleAsync(u => u.Id == userId)).DepartmentId;

    private static async Task<Guid> ActiveIdAsync(AppDbContext db, string name) =>
        (await db.Departments.AsNoTracking().SingleAsync(d => d.Name == name && d.IsActive)).Id;

    /// <summary>Counts SaveChanges calls so a test can assert that an already-seeded restart writes nothing.</summary>
    private sealed class SaveCounter : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
    {
        public int Saves { get; private set; }

        public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
            Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
            Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
            CancellationToken cancellationToken = default)
        {
            Saves++;
            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    // ─── EC-1 / EC-3: reactivation survives restarts ──────────────────────────

    [Fact]
    public async Task Restart_AfterReactivation_LegacyAndCustomDepartmentsStayActive_WithUsersAndPositions()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        await RestartAsync(f.Departments);

        var accounting = NewDepartment("Accounting Team", isActive: false);
        var forwardingLegacy = NewDepartment("Forwarding and Delivery Team", isActive: false);
        var custom = NewDepartment("Night Ops Team", isActive: false);
        f.Db.Departments.AddRange(accounting, forwardingLegacy, custom);
        await f.Db.SaveChangesAsync();

        foreach (var dept in new[] { accounting, forwardingLegacy, custom })
            Assert.True((await f.Departments.ActivateAsync(dept.Id, f.Manager.Id)).IsSuccess);

        var accountant = NewPosition("Accountant", accounting.Id);
        var nightLead = NewPosition("Night Lead", custom.Id);
        var accountUser = NewUser(UserRole.Coordinator, accounting.Id, accountant.Id);
        var nightUser = NewUser(UserRole.Dispatcher, custom.Id, nightLead.Id);
        var deliveryUser = NewUser(UserRole.Courier, forwardingLegacy.Id);
        f.Db.JobPositions.AddRange(accountant, nightLead);
        f.Db.Users.AddRange(accountUser, nightUser, deliveryUser);
        await f.Db.SaveChangesAsync();

        // Several restarts / idle recycles in a row.
        for (var i = 0; i < 3; i++)
            await RestartAsync(f.Departments);

        Assert.True((await StoredAsync(f.Db, accounting.Id)).IsActive);
        Assert.True((await StoredAsync(f.Db, forwardingLegacy.Id)).IsActive);
        Assert.True((await StoredAsync(f.Db, custom.Id)).IsActive);
        Assert.Equal(accounting.Id, await DepartmentOfAsync(f.Db, accountUser.Id));
        Assert.Equal(custom.Id, await DepartmentOfAsync(f.Db, nightUser.Id));
        Assert.Equal(forwardingLegacy.Id, await DepartmentOfAsync(f.Db, deliveryUser.Id));
        Assert.Equal(accounting.Id, (await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == accountant.Id)).DepartmentId);
        Assert.Equal(custom.Id, (await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == nightLead.Id)).DepartmentId);

        var listed = await f.Departments.GetAllAsync(1, 100);
        Assert.Contains(listed.Data!.Items, d => d.Id == custom.Id && d.IsActive && d.UserCount == 1 && d.PositionCount == 1);
    }

    // ─── EC-2: newly created custom department ────────────────────────────────

    [Fact]
    public async Task Restart_NewCustomDepartment_StaysActive_AndKeepsUsersAndPositions()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        await RestartAsync(f.Departments);

        var created = await f.Departments.CreateAsync(new CreateDepartmentDTO { Name = "Warehouse Team" }, f.Manager.Id);
        Assert.True(created.IsSuccess);
        var deptId = created.Data!.Id;
        var picker = NewPosition("Picker", deptId);
        var users = new[] { NewUser(UserRole.Courier, deptId, picker.Id), NewUser(UserRole.Encoder, deptId, picker.Id) };
        f.Db.JobPositions.Add(picker);
        f.Db.Users.AddRange(users);
        await f.Db.SaveChangesAsync();

        await RestartAsync(f.Departments);

        Assert.True((await StoredAsync(f.Db, deptId)).IsActive);
        foreach (var u in users)
            Assert.Equal(deptId, await DepartmentOfAsync(f.Db, u.Id));
        Assert.Equal(deptId, (await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == picker.Id)).DepartmentId);
    }

    // ─── EC-4: Manager deactivation of a default department is respected ─────

    [Fact]
    public async Task Restart_DeactivatedDefaultDepartment_StaysInactive_AndGetsNoNewPositions()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        f.Db.Departments.Add(NewDepartment(Dispatch));
        await f.Db.SaveChangesAsync();
        await f.Departments.SeedDefaultDepartmentsAsync();
        var dispatchId = await ActiveIdAsync(f.Db, Dispatch);

        Assert.True((await f.Departments.DeleteAsync(dispatchId, f.Manager.Id)).IsSuccess);
        await RestartAsync(f.Departments);
        await RestartAsync(f.Departments);

        Assert.False((await StoredAsync(f.Db, dispatchId)).IsActive);
        Assert.Equal(1, await f.Db.Departments.CountAsync(d => d.Name == Dispatch));
        Assert.False(await f.Db.JobPositions.AnyAsync(p => p.DepartmentId == dispatchId));
        // The remaining defaults still get their positions (2 + 4 + 2 + 1).
        Assert.Equal(9, await f.Db.JobPositions.CountAsync());
    }

    // ─── EC-5: fresh database ─────────────────────────────────────────────────

    [Fact]
    public async Task Restart_FreshDatabase_SeedsThreeDefaultDepartmentsAndNinePositions()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();

        await RestartAsync(f.Departments);

        var depts = await f.Db.Departments.AsNoTracking().ToListAsync();
        Assert.Equal(new[] { "Coordinating Department", Coord, Dispatch, "Encoding Department", Forwarding }, depts.Select(d => d.Name).OrderBy(n => n));
        Assert.All(depts, d => Assert.True(d.IsActive));
        Assert.All(depts, d => Assert.False(string.IsNullOrEmpty(d.Description)));
        Assert.Equal(12, await f.Db.JobPositions.CountAsync(p => p.IsActive));
        // The fixture Manager had no department: assigned to the coordinator department.
        Assert.Equal(await ActiveIdAsync(f.Db, Coord), await DepartmentOfAsync(f.Db, f.Manager.Id));
    }

    // ─── EC-6: duplicate default names ────────────────────────────────────────

    [Fact]
    public async Task Restart_DuplicateDefaultNames_DoesNotThrow_AndUsesTheActiveRow()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        var oldDispatch = NewDepartment(Dispatch, isActive: false);
        var dispatch = NewDepartment(Dispatch);
        var dispatcher = NewUser(UserRole.Dispatcher);
        f.Db.Departments.AddRange(oldDispatch, dispatch);
        f.Db.Users.Add(dispatcher);
        await f.Db.SaveChangesAsync();

        var ex = await Record.ExceptionAsync(() => RestartAsync(f.Departments));

        Assert.Null(ex);
        Assert.Equal(2, await f.Db.Departments.CountAsync(d => d.Name == Dispatch));
        Assert.False((await StoredAsync(f.Db, oldDispatch.Id)).IsActive);
        Assert.Equal(dispatch.Id, await DepartmentOfAsync(f.Db, dispatcher.Id));
        Assert.Equal(3, await f.Db.JobPositions.CountAsync(p => p.DepartmentId == dispatch.Id));
        Assert.False(await f.Db.JobPositions.AnyAsync(p => p.DepartmentId == oldDispatch.Id));
    }

    [Fact]
    public async Task Restart_DefaultNameWithDifferentCasing_IsNotDuplicated()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        var lower = NewDepartment("dispatch team");
        f.Db.Departments.Add(lower);
        await f.Db.SaveChangesAsync();

        await RestartAsync(f.Departments);

        Assert.Equal(1, await f.Db.Departments.CountAsync(d => d.Name.ToLower() == "dispatch team"));
        Assert.Equal(3, await f.Db.JobPositions.CountAsync(p => p.DepartmentId == lower.Id));
    }

    // ─── EC-7 / EC-8: orphaned users only ─────────────────────────────────────

    [Fact]
    public async Task Restart_AssignsOnlyOrphanedActiveUsers_ByRole()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        var legacy = NewDepartment("Legacy Team", isActive: false);
        var custom = NewDepartment("Custom Team");
        f.Db.Departments.AddRange(legacy, custom);
        var unassignedDispatcher = NewUser(UserRole.Dispatcher);
        var courierInInactiveDept = NewUser(UserRole.Courier, legacy.Id);
        var encoderUnassigned = NewUser(UserRole.Encoder);
        var coordinatorInCustom = NewUser(UserRole.Coordinator, custom.Id);
        var courierInCustom = NewUser(UserRole.Courier, custom.Id);
        var deactivatedUnassigned = NewUser(UserRole.Dispatcher, isActive: true, isDeactivated: true);
        var inactiveInLegacy = NewUser(UserRole.Courier, legacy.Id, isActive: false);
        f.Db.Users.AddRange(unassignedDispatcher, courierInInactiveDept, encoderUnassigned,
            coordinatorInCustom, courierInCustom, deactivatedUnassigned, inactiveInLegacy);
        await f.Db.SaveChangesAsync();

        await RestartAsync(f.Departments);

        var coordId = await ActiveIdAsync(f.Db, Coord);
        var dispatchId = await ActiveIdAsync(f.Db, Dispatch);
        var forwardingId = await ActiveIdAsync(f.Db, Forwarding);
        Assert.Equal(coordId, await DepartmentOfAsync(f.Db, f.Manager.Id));
        Assert.Equal(dispatchId, await DepartmentOfAsync(f.Db, unassignedDispatcher.Id));
        Assert.Equal(forwardingId, await DepartmentOfAsync(f.Db, courierInInactiveDept.Id));
        Assert.Equal(forwardingId, await DepartmentOfAsync(f.Db, encoderUnassigned.Id));
        Assert.Equal(custom.Id, await DepartmentOfAsync(f.Db, coordinatorInCustom.Id));
        Assert.Equal(custom.Id, await DepartmentOfAsync(f.Db, courierInCustom.Id));
        Assert.Null(await DepartmentOfAsync(f.Db, deactivatedUnassigned.Id));
        Assert.Equal(legacy.Id, await DepartmentOfAsync(f.Db, inactiveInLegacy.Id));
        Assert.True((await StoredAsync(f.Db, custom.Id)).IsActive);
        Assert.False((await StoredAsync(f.Db, legacy.Id)).IsActive);
    }

    [Fact]
    public async Task Restart_RoleDepartmentInactive_FallsBackToAnotherActiveDefault()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        var coord = NewDepartment(Coord);
        f.Db.Departments.AddRange(
            coord,
            NewDepartment(Dispatch, isActive: false),
            NewDepartment(Forwarding, isActive: false),
            NewDepartment("Coordinating Department", isActive: false),
            NewDepartment("Encoding Department", isActive: false));
        var dispatcher = NewUser(UserRole.Dispatcher);
        var courier = NewUser(UserRole.Courier);
        f.Db.Users.AddRange(dispatcher, courier);
        await f.Db.SaveChangesAsync();

        await RestartAsync(f.Departments);

        Assert.Equal(coord.Id, await DepartmentOfAsync(f.Db, dispatcher.Id));
        Assert.Equal(coord.Id, await DepartmentOfAsync(f.Db, courier.Id));
        Assert.Equal(5, await f.Db.Departments.CountAsync());
    }

    [Fact]
    public async Task Restart_AllDefaultDepartmentsInactive_DoesNotThrow_AndLeavesUsersUnassigned()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        f.Db.Departments.AddRange(
            NewDepartment(Coord, isActive: false),
            NewDepartment(Dispatch, isActive: false),
            NewDepartment(Forwarding, isActive: false),
            NewDepartment("Coordinating Department", isActive: false),
            NewDepartment("Encoding Department", isActive: false));
        var dispatcher = NewUser(UserRole.Dispatcher);
        f.Db.Users.Add(dispatcher);
        await f.Db.SaveChangesAsync();

        var ex = await Record.ExceptionAsync(() => RestartAsync(f.Departments));

        Assert.Null(ex);
        Assert.Null(await DepartmentOfAsync(f.Db, dispatcher.Id));
        Assert.False(await f.Db.Departments.AnyAsync(d => d.IsActive));
        Assert.Equal(0, await f.Db.JobPositions.CountAsync());
    }

    // ─── Idempotency ──────────────────────────────────────────────────────────

    [Fact]
    public async Task SeedDefaultPositions_RunTwice_InsertsNineOnce_AndKeepsDeactivatedDefaults()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        await f.Departments.SeedDefaultDepartmentsAsync();

        await f.Departments.SeedDefaultPositionsAsync();
        Assert.Equal(12, await f.Db.JobPositions.CountAsync());

        // A Manager deactivates one default position; a restart must not recreate or reactivate it.
        var encoder = await f.Db.JobPositions.SingleAsync(p => p.Name == "Encoder");
        Assert.True((await f.Positions.DeleteAsync(encoder.Id)).IsSuccess);

        await f.Departments.SeedDefaultPositionsAsync();
        await f.Departments.SeedDefaultPositionsAsync();

        Assert.Equal(12, await f.Db.JobPositions.CountAsync());
        Assert.False((await f.Db.JobPositions.AsNoTracking().SingleAsync(p => p.Id == encoder.Id)).IsActive);
        // "Operational Admin" exists once in each of Dispatch and Forwarding.
        Assert.Equal(2, await f.Db.JobPositions.CountAsync(p => p.Name == "Operational Admin"));
    }

    [Fact]
    public async Task Restart_AlreadySeeded_WritesNothing()
    {
        var counter = new SaveCounter();
        var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .AddInterceptors(counter)
            .Options);
        var service = new DepartmentService(db, new Mock<IAuditLogService>().Object);
        db.Users.Add(NewUser(UserRole.Coordinator));
        db.Departments.Add(NewDepartment("Custom Team"));
        await db.SaveChangesAsync();

        await RestartAsync(service);
        var savesAfterFirstStart = counter.Saves;

        await RestartAsync(service);
        await RestartAsync(service);

        Assert.Equal(savesAfterFirstStart, counter.Saves);
        Assert.False(db.ChangeTracker.HasChanges());
    }

    [Fact]
    public async Task Restart_EmptyDefaultDescription_IsBackfilled_WithoutChangingIsActive()
    {
        var f = await DepartmentAndJobPositionServiceTests.CreateFixtureAsync();
        var forwarding = NewDepartment(Forwarding, isActive: false);
        f.Db.Departments.Add(forwarding);
        await f.Db.SaveChangesAsync();

        await f.Departments.SeedDefaultDepartmentsAsync();

        var stored = await StoredAsync(f.Db, forwarding.Id);
        Assert.False(stored.IsActive);
        Assert.False(string.IsNullOrEmpty(stored.Description));
    }
}

/// <summary>
/// Latency tests must not share the CPU with the rest of the suite, so this collection
/// runs on its own after the parallel test collections finish.
/// </summary>
[CollectionDefinition(Name, DisableParallelization = true)]
public sealed class OrgStructureBenchmarkCollection
{
    public const string Name = "Org structure query benchmark";
}

[Collection(OrgStructureBenchmarkCollection.Name)]
public class OrgStructureQueryBenchmarkTests
{
    private readonly ITestOutputHelper _output;

    public OrgStructureQueryBenchmarkTests(ITestOutputHelper output) => _output = output;

    private static Task<DepartmentAndJobPositionServiceTests.Fixture> CreateFixtureAsync() =>
        DepartmentAndJobPositionServiceTests.CreateFixtureAsync();

    private static Department NewDepartment(string name, bool isActive = true) =>
        DepartmentAndJobPositionServiceTests.NewDepartment(name, isActive);

    private static JobPosition NewPosition(string name, Guid departmentId, bool isActive = true) =>
        DepartmentAndJobPositionServiceTests.NewPosition(name, departmentId, isActive);

    private static User NewUser(UserRole role, Guid? departmentId, Guid? jobPositionId) =>
        DepartmentAndJobPositionServiceTests.NewUser(role, departmentId, jobPositionId);

    private const int BenchmarkDepartments = 500;
    private const int BenchmarkPositions = 1000;
    private const int BenchmarkUsers = 2000;
    private const double LatencyThresholdMs = 100;

    /// <summary>Best of three runs, after a warm-up, so JIT and model building are not measured.</summary>
    private static async Task<double> BestOfThreeMsAsync(Func<Task> query)
    {
        await query();
        var best = double.MaxValue;
        for (var i = 0; i < 3; i++)
        {
            var sw = Stopwatch.StartNew();
            await query();
            sw.Stop();
            best = Math.Min(best, sw.Elapsed.TotalMilliseconds);
        }
        return best;
    }

    [Fact]
    public async Task Benchmark_SeededOrgStructure_ListAndExistenceQueriesStayUnderThreshold()
    {
        var f = await CreateFixtureAsync();

        // Every 5th department and every 4th position is inactive.
        var departments = Enumerable.Range(0, BenchmarkDepartments)
            .Select(i => NewDepartment($"Department {i:D3}", isActive: i % 5 != 0))
            .ToList();
        var positions = Enumerable.Range(0, BenchmarkPositions)
            .Select(i => NewPosition($"Position {i:D4}", departments[i % BenchmarkDepartments].Id, isActive: i % 4 != 0))
            .ToList();
        var users = Enumerable.Range(0, BenchmarkUsers)
            .Select(i =>
            {
                var pos = positions[i % BenchmarkPositions];
                return NewUser(UserRole.Courier, pos.DepartmentId, pos.Id);
            })
            .ToList();
        f.Db.Departments.AddRange(departments);
        f.Db.JobPositions.AddRange(positions);
        f.Db.Users.AddRange(users);
        await f.Db.SaveChangesAsync();

        var expectedActiveDepartments = departments.Count(d => d.IsActive);
        var expectedActivePositions = positions.Count(p => p.IsActive);

        // Exact counts.
        var deptPage = await f.Departments.GetAllAsync(1, 100, includeInactive: true);
        var deptActive = await f.Departments.GetAllAsync(1, 100);
        var posPage = await f.Positions.GetAllAsync(1, 100, includeInactive: true);
        var posActive = await f.Positions.GetAllAsync(1, 100);
        Assert.Equal(BenchmarkDepartments, deptPage.Data!.TotalCount);
        Assert.Equal(expectedActiveDepartments, deptActive.Data!.TotalCount);
        Assert.Equal(100, deptPage.Data.Items.Count);
        Assert.Equal(BenchmarkPositions, posPage.Data!.TotalCount);
        Assert.Equal(expectedActivePositions, posActive.Data!.TotalCount);
        // Each department holds 2 positions and each position 2 active users.
        var sampleDept = deptPage.Data.Items.First();
        Assert.Equal(4, sampleDept.UserCount);
        Assert.Equal(positions.Count(p => p.DepartmentId == sampleDept.Id && p.IsActive), sampleDept.PositionCount);

        // Latency.
        var staffedDept = departments[1];
        var staffedPos = positions[1];
        var deptListMs = await BestOfThreeMsAsync(() => f.Departments.GetAllAsync(1, 100, includeInactive: true));
        var posListMs = await BestOfThreeMsAsync(() => f.Positions.GetAllAsync(1, 100, includeInactive: true));
        var deptExistsMs = await BestOfThreeMsAsync(async () =>
        {
            var blocked = await f.Departments.DeleteAsync(staffedDept.Id, f.Manager.Id);
            Assert.False(blocked.IsSuccess);
        });
        var posExistsMs = await BestOfThreeMsAsync(async () =>
        {
            var blocked = await f.Positions.DeleteAsync(staffedPos.Id);
            Assert.False(blocked.IsSuccess);
        });

        _output.WriteLine($"Benchmark ({BenchmarkDepartments} depts / {BenchmarkPositions} positions / {BenchmarkUsers} users, best of 3): " +
            $"Department GetAllAsync {deptListMs:F2} ms; JobPosition GetAllAsync {posListMs:F2} ms; " +
            $"Department DeleteAsync EXISTS {deptExistsMs:F2} ms; JobPosition DeleteAsync EXISTS {posExistsMs:F2} ms");

        Assert.True(deptListMs < LatencyThresholdMs, $"Department GetAllAsync took {deptListMs:F1} ms");
        Assert.True(posListMs < LatencyThresholdMs, $"JobPosition GetAllAsync took {posListMs:F1} ms");
        Assert.True(deptExistsMs < LatencyThresholdMs, $"Department DeleteAsync (EXISTS check) took {deptExistsMs:F1} ms");
        Assert.True(posExistsMs < LatencyThresholdMs, $"JobPosition DeleteAsync (EXISTS check) took {posExistsMs:F1} ms");
    }

    private const int SeedBenchmarkDepartments = 200;
    private const int SeedBenchmarkPositions = 500;
    private const int SeedBenchmarkUsers = 1000;
    private const int SeedBenchmarkOrphans = 100;

    private sealed record SeedBenchmarkData(
        DepartmentAndJobPositionServiceTests.Fixture Fixture,
        List<Department> Departments,
        List<JobPosition> Positions,
        List<User> Users);

    private static async Task<SeedBenchmarkData> CreateSeedBenchmarkDataAsync()
    {
        var f = await CreateFixtureAsync();
        // Every 4th custom department is inactive; the rest are active (custom or reactivated).
        var departments = Enumerable.Range(0, SeedBenchmarkDepartments)
            .Select(i => NewDepartment($"Custom Department {i:D3}", isActive: i % 4 != 0))
            .ToList();
        var activeDepartments = departments.Where(d => d.IsActive).ToList();
        var positions = Enumerable.Range(0, SeedBenchmarkPositions)
            .Select(i => NewPosition($"Custom Position {i:D3}", departments[i % SeedBenchmarkDepartments].Id))
            .ToList();
        var users = Enumerable.Range(0, SeedBenchmarkUsers)
            .Select(i => NewUser(UserRole.Courier, i < SeedBenchmarkOrphans ? null : activeDepartments[i % activeDepartments.Count].Id, null))
            .ToList();
        f.Db.Departments.AddRange(departments);
        f.Db.JobPositions.AddRange(positions);
        f.Db.Users.AddRange(users);
        await f.Db.SaveChangesAsync();
        // Program.cs seeds from a fresh DI scope, so the change tracker starts empty.
        f.Db.ChangeTracker.Clear();
        return new SeedBenchmarkData(f, departments, positions, users);
    }

    private static async Task<double> TimeSeedingMsAsync(DepartmentService service)
    {
        var sw = Stopwatch.StartNew();
        await service.SeedDefaultDepartmentsAsync();
        await service.SeedDefaultPositionsAsync();
        sw.Stop();
        return sw.Elapsed.TotalMilliseconds;
    }

    [Fact]
    public async Task Benchmark_StartupSeeding_WithManyCustomDepartments_StaysUnderThreshold_AndChangesNothingCustom()
    {
        // Warm-up first start (not measured) so JIT and EF model building are excluded.
        await TimeSeedingMsAsync((await CreateSeedBenchmarkDataAsync()).Fixture.Departments);

        // First start, best of three fresh databases: inserts the 5 default departments and
        // 12 positions and assigns the unassigned users.
        SeedBenchmarkData data = null!;
        var firstStartMs = double.MaxValue;
        for (var i = 0; i < 3; i++)
        {
            data = await CreateSeedBenchmarkDataAsync();
            firstStartMs = Math.Min(firstStartMs, await TimeSeedingMsAsync(data.Fixture.Departments));
        }
        var (f, departments, positions, users) = (data.Fixture, data.Departments, data.Positions, data.Users);

        // Later restarts: nothing left to do.
        var restartMs = await BestOfThreeMsAsync(async () =>
        {
            await f.Departments.SeedDefaultDepartmentsAsync();
            await f.Departments.SeedDefaultPositionsAsync();
        });

        _output.WriteLine($"Startup seeding benchmark ({SeedBenchmarkDepartments} custom depts / {SeedBenchmarkPositions} positions / " +
            $"{SeedBenchmarkUsers} users, {SeedBenchmarkOrphans} unassigned): first start {firstStartMs:F2} ms; " +
            $"already-seeded restart (best of 3) {restartMs:F2} ms");

        // Correctness: custom departments keep their state, members and positions.
        var stored = await f.Db.Departments.AsNoTracking().ToDictionaryAsync(d => d.Id);
        Assert.Equal(SeedBenchmarkDepartments + 5, stored.Count);
        Assert.All(departments, d => Assert.Equal(d.IsActive, stored[d.Id].IsActive));
        var forwardingId = stored.Values.Single(d => d.Name == "Forwarding Team").Id;
        var userDepts = await f.Db.Users.AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.DepartmentId);
        Assert.All(users.Skip(SeedBenchmarkOrphans), u => Assert.Equal(u.DepartmentId, userDepts[u.Id]));
        Assert.All(users.Take(SeedBenchmarkOrphans), u => Assert.Equal(forwardingId, userDepts[u.Id]));
        var positionDepts = await f.Db.JobPositions.AsNoTracking().ToDictionaryAsync(p => p.Id, p => p.DepartmentId);
        Assert.Equal(SeedBenchmarkPositions + 12, positionDepts.Count);
        Assert.All(positions, p => Assert.Equal(p.DepartmentId, positionDepts[p.Id]));

        Assert.True(firstStartMs < LatencyThresholdMs, $"First-start seeding took {firstStartMs:F1} ms");
        Assert.True(restartMs < LatencyThresholdMs, $"Already-seeded restart seeding took {restartMs:F1} ms");
    }
}
