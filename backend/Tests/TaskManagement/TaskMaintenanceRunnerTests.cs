using System.Diagnostics;
using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Utilities;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging.Abstractions;
using StarsTaskDataTool;
using Task = System.Threading.Tasks.Task;
using StarsTask = Backend.Models.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace Backend.Tests.TaskManagement;

/// <summary>
/// Tests for the one-time "Test" task cleanup and production task seeding tool
/// (scripts/StarsTaskDataTool/TaskMaintenanceRunner). Runs against EF InMemory and a temp upload folder,
/// so nothing touches the real database or backend/uploads.
/// </summary>
public sealed class TaskMaintenanceRunnerTests : IDisposable
{
    // Fixed clock: December 5 of 2026, so "November of the current year" is November 2026.
    private static readonly DateTime Now = new(2026, 12, 5, 10, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime NovStart = new(2026, 11, 1, 0, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime NovEnd = new(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);

    private static readonly UserRole[] EmployeeRoles = { UserRole.Dispatcher, UserRole.Encoder, UserRole.Courier, UserRole.Accountant };
    private static readonly UserRole[] CreatorRoles = { UserRole.Manager, UserRole.Coordinator };
    private static readonly string[] AllowedExtensions = { ".pdf", ".docx", ".xlsx", ".jpg", ".png" };

    private readonly string _uploadRoot;
    // Shared across test instances (database names are unique per test) so EF reuses one internal service provider.
    private static readonly InMemoryDatabaseRoot _dbRoot = new();
    private readonly string _dbName = Guid.NewGuid().ToString();

    public TaskMaintenanceRunnerTests()
    {
        _uploadRoot = Path.Combine(Path.GetTempPath(), "stars-task-tool-tests", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(_uploadRoot);
    }

    public void Dispose()
    {
        try { if (Directory.Exists(_uploadRoot)) Directory.Delete(_uploadRoot, recursive: true); }
        catch { /* temp folder; best effort */ }
    }

    // =========================================================================================
    // Test data
    // =========================================================================================

    private AppDbContext NewContext() => new(new DbContextOptionsBuilder<AppDbContext>()
        .UseInMemoryDatabase(_dbName, _dbRoot)
        .Options);

    private TaskMaintenanceRunner NewRunner(AppDbContext db) => new(db, _uploadRoot, NullLogger.Instance);

    private static TaskMaintenanceOptions Options(int seed = 4242, int count = 300) =>
        new() { Count = count, Seed = seed, Now = Now };

    /// <summary>Existing organisation: canonical departments, active and inactive accounts, one active and one inactive team.</summary>
    private sealed class Org
    {
        public Department Ccs = null!, Dispatch = null!, Forwarding = null!;
        public List<User> Active { get; } = new();
        public List<User> Inactive { get; } = new();
        public Team Team = null!;
        public List<Guid> TeamActiveMemberIds { get; } = new();
        public User Manager => Active.First(u => u.Role == UserRole.Manager);
        public User Coordinator => Active.First(u => u.Role == UserRole.Coordinator);
        public User Dispatcher => Active.First(u => u.Role == UserRole.Dispatcher);
        public User Courier => Active.First(u => u.Role == UserRole.Courier);
    }

    private async Task<Org> SeedOrgAsync(AppDbContext db)
    {
        var org = new Org
        {
            Ccs = new Department { Name = "Coordinator & Customer Service Team" },
            Dispatch = new Department { Name = "Dispatch Team" },
            Forwarding = new Department { Name = "Forwarding Team" }
        };
        db.Departments.AddRange(org.Ccs, org.Dispatch, org.Forwarding,
            new Department { Name = "Retired Unit", IsActive = false });

        var n = 0;
        User Add(UserRole role, Department dept, string first, bool active = true, bool deactivated = false, bool archived = false)
        {
            n++;
            var u = new User
            {
                EmployeeNumber = $"EMP-{n:000}",
                Email = $"user{n}@stars.example",
                PasswordHash = "hash",
                FirstName = first,
                LastName = $"Santos{n}",
                Role = role,
                DepartmentId = dept.Id,
                IsActive = active,
                IsDeactivated = deactivated,
                IsArchived = archived
            };
            db.Users.Add(u);
            (active && !deactivated && !archived ? org.Active : org.Inactive).Add(u);
            return u;
        }

        Add(UserRole.Manager, org.Ccs, "Maria");
        Add(UserRole.Manager, org.Ccs, "Ramon");
        Add(UserRole.Coordinator, org.Ccs, "Liza");
        Add(UserRole.Coordinator, org.Ccs, "Paolo");
        Add(UserRole.Coordinator, org.Ccs, "Grace");
        Add(UserRole.Accountant, org.Ccs, "Joy");
        Add(UserRole.Accountant, org.Ccs, "Carlo");
        var d1 = Add(UserRole.Dispatcher, org.Dispatch, "Jun");
        var d2 = Add(UserRole.Dispatcher, org.Dispatch, "Ben");
        var d3 = Add(UserRole.Dispatcher, org.Dispatch, "Rico");
        Add(UserRole.Dispatcher, org.Dispatch, "Nestor");
        Add(UserRole.Encoder, org.Forwarding, "Ana");
        Add(UserRole.Encoder, org.Forwarding, "Bea");
        Add(UserRole.Encoder, org.Forwarding, "Celia");
        Add(UserRole.Courier, org.Forwarding, "Dante");
        Add(UserRole.Courier, org.Forwarding, "Eli");
        Add(UserRole.Courier, org.Forwarding, "Fred");

        // Accounts that must never be used by the seeder.
        var inactiveDispatcher = Add(UserRole.Dispatcher, org.Dispatch, "Inactive", active: false);
        Add(UserRole.Courier, org.Forwarding, "Deactivated", deactivated: true);
        Add(UserRole.Coordinator, org.Ccs, "Archived", archived: true);
        Add(UserRole.Encoder, org.Forwarding, "Archived", archived: true);

        org.Team = new Team { Name = "Metro Manila Dispatch Squad", DepartmentId = org.Dispatch.Id, CreatedById = org.Active[0].Id };
        var inactiveTeam = new Team { Name = "Disbanded Squad", DepartmentId = org.Dispatch.Id, IsActive = false, CreatedById = org.Active[0].Id };
        db.Teams.AddRange(org.Team, inactiveTeam);
        foreach (var u in new[] { d1, d2, d3 })
        {
            db.TeamMembers.Add(new TeamMember { TeamId = org.Team.Id, UserId = u.Id });
            org.TeamActiveMemberIds.Add(u.Id);
        }
        db.TeamMembers.Add(new TeamMember { TeamId = org.Team.Id, UserId = inactiveDispatcher.Id });
        db.TeamMembers.Add(new TeamMember { TeamId = inactiveTeam.Id, UserId = d1.Id });

        await db.SaveChangesAsync();
        return org;
    }

    /// <summary>Paths of everything a task references, so tests can check DB rows and files independently.</summary>
    private sealed class TaskGraph
    {
        public StarsTask Task = null!;
        public Guid AttachmentId, CommentId, CommentAttachmentId, RecommendationId, NotificationId, DmsId;
        public List<string> Files { get; } = new();
        public List<string> Directories { get; } = new();
    }

    /// <summary>A task with one row in every dependent table, three upload files on disk and audit logs for each child.</summary>
    private async Task<TaskGraph> AddTaskWithFullGraphAsync(AppDbContext db, Org org, string title, User creator, User assignee)
    {
        var task = new StarsTask
        {
            Title = title,
            TaskNumber = TaskNumberGenerator.Generate(8),
            Description = "Existing task created through the STARS UI.",
            PriorityLevel = PriorityLevel.Medium,
            AssignmentScope = AssignmentScope.SingleEmployee,
            Deadline = Now.AddDays(3),
            CreatedById = creator.Id,
            AssignedDepartmentId = assignee.DepartmentId,
            CreatedAt = Now.AddDays(-10)
        };
        var g = new TaskGraph { Task = task };
        db.Tasks.Add(task);
        db.TaskAssignments.Add(new TaskAssignment { TaskId = task.Id, AssignedUserId = assignee.Id });

        var taskDir = Path.Combine(_uploadRoot, task.Id.ToString());
        var commentDir = Path.Combine(_uploadRoot, "comments", task.Id.ToString());
        Directory.CreateDirectory(taskDir);
        Directory.CreateDirectory(commentDir);
        g.Directories.Add(taskDir);
        g.Directories.Add(commentDir);

        string WriteFile(string dir, string ext)
        {
            var path = Path.Combine(dir, $"{Guid.NewGuid()}{ext}");
            File.WriteAllBytes(path, new byte[] { 0x25, 0x50, 0x44, 0x46, 0x2D, 0x31 });
            g.Files.Add(path);
            return path;
        }

        var attachment = new TaskAttachment
        {
            TaskId = task.Id, FileName = "waybill.pdf", FileType = ".pdf", UploadedById = creator.Id,
            FilePath = WriteFile(taskDir, ".pdf"), FileSize = 6
        };
        var comment = new TaskComment
        {
            TaskId = task.Id, AuthorId = assignee.Id, Content = "Picked up the batch.",
            AttachmentFilePath = WriteFile(commentDir, ".pdf"), AttachmentFileName = "legacy.pdf"
        };
        var commentAttachment = new TaskCommentAttachment
        {
            CommentId = comment.Id, FileName = "pod.pdf", FileType = ".pdf",
            FilePath = WriteFile(commentDir, ".pdf"), FileSize = 6
        };
        var recommendation = new Recommendation
        {
            TaskId = task.Id, AssigneeId = assignee.Id, CoordinatorId = creator.Id,
            Category = RecommendationCategory.Timeliness, Notes = "Beat the cut-off."
        };
        var notification = new Notification
        {
            RecipientId = assignee.Id, Type = default, Title = "Task assigned", Message = $"You were assigned '{title}'.",
            RelatedTaskId = task.Id
        };
        var dms = new DmsDeliveryPerformance
        {
            WaybillNo = $"WB-{Guid.NewGuid():N}"[..20], StarsTaskId = task.Id, CompletedAt = Now, SlaTargetAt = Now, IsOnTime = true
        };
        db.AddRange(attachment, comment, commentAttachment, recommendation, notification, dms);
        db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            TaskId = task.Id, RecipientName = "Juan Dela Cruz", RecipientContact = "09171234567", DeliveryAddress = "Makati City"
        });
        db.TaskFomsInvoiceDetails.Add(new TaskFomsInvoiceDetail { TaskId = task.Id, InvoiceNumber = "INV-1", ClientName = "Client A" });
        db.TaskFomsCollectionDetails.Add(new TaskFomsCollectionDetail { TaskId = task.Id, InvoiceNumber = "INV-1", ClientAccountId = "C-1", ClientName = "Client A" });
        db.TaskFomsLiquidationDetails.Add(new TaskFomsLiquidationDetail { TaskId = task.Id, RequestId = "LQ-1", Requester = "Jun", CorrectionReason = "Missing receipt" });

        void Audit(string entity, Guid id) => db.AuditLogs.Add(new AuditLog
        {
            UserId = creator.Id, ActionType = AuditActionType.Create, TargetEntity = entity, TargetEntityId = id,
            Description = $"{entity} event", Module = "TaskManagement"
        });
        Audit("Task", task.Id);
        Audit("TaskAttachment", attachment.Id);
        Audit("TaskComment", comment.Id);
        Audit("TaskCommentAttachment", commentAttachment.Id);
        Audit("Recommendation", recommendation.Id);

        await db.SaveChangesAsync();
        g.AttachmentId = attachment.Id;
        g.CommentId = comment.Id;
        g.CommentAttachmentId = commentAttachment.Id;
        g.RecommendationId = recommendation.Id;
        g.NotificationId = notification.Id;
        g.DmsId = dms.Id;
        return g;
    }

    private static readonly string[] TestTitles = { "Test", "test", "TESTING", "My Test Task" };

    private async Task<(Org Org, List<TaskGraph> TestTasks, TaskGraph Keep, TaskGraph SubstringOnly)> SeedCleanupScenarioAsync(AppDbContext db)
    {
        var org = await SeedOrgAsync(db);
        // "Test" tasks spread across several creator accounts and assignees.
        var tests = new List<TaskGraph>
        {
            await AddTaskWithFullGraphAsync(db, org, TestTitles[0], org.Manager, org.Dispatcher),
            await AddTaskWithFullGraphAsync(db, org, TestTitles[1], org.Coordinator, org.Courier),
            await AddTaskWithFullGraphAsync(db, org, TestTitles[2], org.Active.First(u => u.FirstName == "Paolo"), org.Active.First(u => u.Role == UserRole.Encoder)),
            await AddTaskWithFullGraphAsync(db, org, TestTitles[3], org.Active.First(u => u.FirstName == "Ramon"), org.Active.First(u => u.Role == UserRole.Accountant)),
        };
        var keep = await AddTaskWithFullGraphAsync(db, org, "Manila to Clark linehaul dispatch", org.Manager, org.Dispatcher);
        var substring = await AddTaskWithFullGraphAsync(db, org, "Latest manifest reconciliation for Cebu hub", org.Coordinator, org.Courier);
        return (org, tests, keep, substring);
    }

    private static async Task AssertGraphGoneAsync(AppDbContext db, TaskGraph g)
    {
        var id = g.Task.Id;
        Assert.False(await db.Tasks.AnyAsync(t => t.Id == id));
        Assert.False(await db.TaskAssignments.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskAttachments.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskComments.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskCommentAttachments.AnyAsync(x => x.Id == g.CommentAttachmentId));
        Assert.False(await db.Recommendations.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.Notifications.AnyAsync(x => x.Id == g.NotificationId || x.RelatedTaskId == id));
        Assert.False(await db.TaskDeliveryDetails.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskFomsInvoiceDetails.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskFomsCollectionDetails.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.TaskFomsLiquidationDetails.AnyAsync(x => x.TaskId == id));
        Assert.False(await db.DmsDeliveryPerformances.AnyAsync(x => x.StarsTaskId == id));
        var childIds = new[] { id, g.AttachmentId, g.CommentId, g.CommentAttachmentId, g.RecommendationId };
        Assert.False(await db.AuditLogs.AnyAsync(a => a.TargetEntityId.HasValue && childIds.Contains(a.TargetEntityId.Value)));

        // The real delivery record survives, only unlinked from the deleted task.
        var dms = await db.DmsDeliveryPerformances.SingleAsync(x => x.Id == g.DmsId);
        Assert.Null(dms.StarsTaskId);

        Assert.All(g.Files, f => Assert.False(File.Exists(f), $"File should be deleted: {f}"));
        Assert.All(g.Directories, d => Assert.False(Directory.Exists(d), $"Folder should be deleted: {d}"));
    }

    private static async Task AssertGraphIntactAsync(AppDbContext db, TaskGraph g)
    {
        var id = g.Task.Id;
        Assert.True(await db.Tasks.AnyAsync(t => t.Id == id));
        Assert.Equal(1, await db.TaskAssignments.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.TaskAttachments.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.TaskComments.CountAsync(x => x.TaskId == id));
        Assert.True(await db.TaskCommentAttachments.AnyAsync(x => x.Id == g.CommentAttachmentId));
        Assert.Equal(1, await db.Recommendations.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.Notifications.CountAsync(x => x.RelatedTaskId == id));
        Assert.Equal(1, await db.TaskDeliveryDetails.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.TaskFomsInvoiceDetails.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.TaskFomsCollectionDetails.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.TaskFomsLiquidationDetails.CountAsync(x => x.TaskId == id));
        Assert.Equal(1, await db.DmsDeliveryPerformances.CountAsync(x => x.StarsTaskId == id));
        var childIds = new[] { id, g.AttachmentId, g.CommentId, g.CommentAttachmentId, g.RecommendationId };
        Assert.Equal(5, await db.AuditLogs.CountAsync(a => a.TargetEntityId.HasValue && childIds.Contains(a.TargetEntityId.Value)));
        Assert.All(g.Files, f => Assert.True(File.Exists(f), $"File should be kept: {f}"));
    }

    /// <summary>Orphan checks across every dependent table (what verify_task_cleanup_and_seed.sql checks in PostgreSQL).</summary>
    private static async Task AssertNoOrphansAsync(AppDbContext db)
    {
        var taskIds = (await db.Tasks.Select(t => t.Id).ToListAsync()).ToHashSet();
        var commentIds = (await db.TaskComments.Select(c => c.Id).ToListAsync()).ToHashSet();
        Assert.All(await db.TaskAssignments.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskAttachments.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskComments.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskCommentAttachments.Select(x => x.CommentId).ToListAsync(), id => Assert.Contains(id, commentIds));
        Assert.All(await db.Recommendations.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskDeliveryDetails.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskFomsInvoiceDetails.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskFomsCollectionDetails.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.TaskFomsLiquidationDetails.Select(x => x.TaskId).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.Notifications.Where(n => n.RelatedTaskId != null).Select(n => n.RelatedTaskId!.Value).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.DmsDeliveryPerformances.Where(d => d.StarsTaskId != null).Select(d => d.StarsTaskId!.Value).ToListAsync(), id => Assert.Contains(id, taskIds));
        Assert.All(await db.AuditLogs.Where(a => a.TargetEntity == "Task" && a.TargetEntityId != null).Select(a => a.TargetEntityId!.Value).ToListAsync(),
            id => Assert.Contains(id, taskIds));
    }

    // =========================================================================================
    // Title matching
    // =========================================================================================

    [Theory]
    [InlineData("Test", true)]
    [InlineData("test", true)]
    [InlineData("TESTING", true)]
    [InlineData("My Test Task", true)]
    [InlineData("test-1 waybill", true)]
    [InlineData("MyTestTask", true)]
    [InlineData("[Test] Cebu linehaul", true)]
    [InlineData("Latest manifest reconciliation", false)]
    [InlineData("Contest promo delivery", false)]
    [InlineData("Manila to Clark linehaul dispatch", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void IsTestTitle_MatchesWordTestOnly(string? title, bool expected)
    {
        Assert.Equal(expected, TaskMaintenanceRunner.IsTestTitle(title));
    }

    // =========================================================================================
    // Dry run
    // =========================================================================================

    [Fact]
    public async Task Analyze_ReportsFullFootprint_AndWritesNothing()
    {
        await using var db = NewContext();
        var (org, tests, _, substring) = await SeedCleanupScenarioAsync(db);
        var tasksBefore = await db.Tasks.CountAsync();
        var filesBefore = Directory.GetFiles(_uploadRoot, "*", SearchOption.AllDirectories).Length;

        var report = await NewRunner(db).AnalyzeAsync(Options());

        var fp = report.Cleanup;
        Assert.Equal(tests.Select(t => t.Task.Id).OrderBy(x => x), fp.Tasks.Select(t => t.Id).OrderBy(x => x));
        Assert.Equal(substring.Task.Id, Assert.Single(fp.SubstringOnlyMatches).Id);
        Assert.Equal(4, fp.TaskAssignments);
        Assert.Equal(4, fp.TaskAttachments);
        Assert.Equal(4, fp.TaskComments);
        Assert.Equal(4, fp.TaskCommentAttachments);
        Assert.Equal(4, fp.Recommendations);
        Assert.Equal(4, fp.Notifications);
        Assert.Equal(4, fp.DmsDeliveryPerformances);
        Assert.Equal(20, fp.AuditLogs);
        Assert.Equal(4, fp.TaskDeliveryDetails);
        Assert.Equal(4, fp.TaskFomsInvoiceDetails);
        Assert.Equal(4, fp.TaskFomsCollectionDetails);
        Assert.Equal(4, fp.TaskFomsLiquidationDetails);
        Assert.Equal(12, fp.FilePaths.Count);
        Assert.Equal(12, fp.FilesOnDisk);
        Assert.Equal(8, fp.TaskDirectories.Count);

        Assert.Equal(org.Active.Count(u => u.Role == UserRole.Dispatcher), report.Accounts.ActiveByRole[UserRole.Dispatcher]);
        Assert.Equal(org.Active.Count, report.Accounts.ActiveByRole.Values.Sum()); // inactive/deactivated/archived excluded
        Assert.Equal(300, report.SeedPreview.Tasks);

        // Read-only: no rows changed, no files written or removed.
        await using var verify = NewContext();
        Assert.Equal(tasksBefore, await verify.Tasks.CountAsync());
        Assert.Equal(filesBefore, Directory.GetFiles(_uploadRoot, "*", SearchOption.AllDirectories).Length);
    }

    // =========================================================================================
    // Cleanup
    // =========================================================================================

    [Fact]
    public async Task Cleanup_RemovesEveryTestTaskAcrossAccounts_AndPreservesOtherTasks()
    {
        await using var db = NewContext();
        var (_, tests, keep, substring) = await SeedCleanupScenarioAsync(db);

        var result = await NewRunner(db).CleanupTestTasksAsync(Options());

        Assert.Equal(4, result.TasksDeleted);
        await using var verify = NewContext();
        var titles = await verify.Tasks.Select(t => t.Title).ToListAsync();
        Assert.DoesNotContain(titles, TaskMaintenanceRunner.IsTestTitle);
        foreach (var t in TestTitles) Assert.DoesNotContain(t, titles);
        Assert.Contains(keep.Task.Title, titles);
        Assert.Contains(substring.Task.Title, titles); // "Latest" is kept unless explicitly included
    }

    [Fact]
    public async Task Cleanup_LeavesZeroFloatingDependencies_InDatabaseAndOnDisk()
    {
        await using var db = NewContext();
        var (_, tests, keep, substring) = await SeedCleanupScenarioAsync(db);

        var result = await NewRunner(db).CleanupTestTasksAsync(Options());

        Assert.Equal(4, result.NotificationsDeleted);
        Assert.Equal(4, result.DmsLinksCleared);
        Assert.Equal(20, result.AuditLogsDeleted);
        Assert.Equal(12, result.FilesDeleted);
        // 4 children per task x 4 tasks (comment attachment, comment, attachment, assignment) + recommendation + delivery + 3 FOMS = 9 per task
        Assert.Equal(36, result.DependentRowsDeleted);

        await using var verify = NewContext();
        foreach (var g in tests) await AssertGraphGoneAsync(verify, g);
        await AssertGraphIntactAsync(verify, keep);
        await AssertGraphIntactAsync(verify, substring);
        await AssertNoOrphansAsync(verify);
    }

    [Fact]
    public async Task Cleanup_WithIncludeSubstringMatches_AlsoRemovesLatestStyleTitles()
    {
        await using var db = NewContext();
        var (_, _, keep, substring) = await SeedCleanupScenarioAsync(db);

        var options = Options();
        options.IncludeSubstringMatches = true;
        var result = await NewRunner(db).CleanupTestTasksAsync(options);

        Assert.Equal(5, result.TasksDeleted);
        await using var verify = NewContext();
        await AssertGraphGoneAsync(verify, substring);
        await AssertGraphIntactAsync(verify, keep);
        Assert.False(await verify.Tasks.AnyAsync(t => t.Title.ToLower().Contains("test")));
    }

    [Fact]
    public async Task Cleanup_WithNoTestTasks_ChangesNothing()
    {
        await using var db = NewContext();
        var org = await SeedOrgAsync(db);
        var keep = await AddTaskWithFullGraphAsync(db, org, "Calamba warehouse cross-dock transfer", org.Manager, org.Courier);

        var result = await NewRunner(db).CleanupTestTasksAsync(Options());

        Assert.Equal(0, result.TasksDeleted);
        Assert.Equal(0, result.FilesDeleted);
        await using var verify = NewContext();
        await AssertGraphIntactAsync(verify, keep);
    }

    // =========================================================================================
    // Seeding: accounts and assignments
    // =========================================================================================

    private async Task<(Org Org, SeedResult Result)> SeedTasksAsync(int seed = 4242)
    {
        await using var db = NewContext();
        var org = await SeedOrgAsync(db);
        var result = await NewRunner(db).SeedProductionTasksAsync(Options(seed));
        return (org, result);
    }

    private sealed record Seeded(
        List<StarsTask> Tasks,
        ILookup<Guid, TaskAssignment> Assignments,
        ILookup<Guid, TaskAttachment> Attachments,
        ILookup<Guid, TaskComment> Comments,
        ILookup<Guid, TaskCommentAttachment> CommentAttachments,
        ILookup<Guid, Recommendation> Recommendations,
        ILookup<Guid, AuditLog> Audits,
        Dictionary<Guid, User> Users);

    private async Task<Seeded> LoadSeededAsync()
    {
        await using var db = NewContext();
        return new Seeded(
            await db.Tasks.AsNoTracking().ToListAsync(),
            (await db.TaskAssignments.AsNoTracking().ToListAsync()).ToLookup(a => a.TaskId),
            (await db.TaskAttachments.AsNoTracking().ToListAsync()).ToLookup(a => a.TaskId),
            (await db.TaskComments.AsNoTracking().ToListAsync()).ToLookup(c => c.TaskId),
            (await db.TaskCommentAttachments.AsNoTracking().ToListAsync()).ToLookup(c => c.CommentId),
            (await db.Recommendations.AsNoTracking().ToListAsync()).ToLookup(r => r.TaskId),
            (await db.AuditLogs.AsNoTracking().Where(a => a.TargetEntityId != null).ToListAsync()).ToLookup(a => a.TargetEntityId!.Value),
            await db.Users.AsNoTracking().ToDictionaryAsync(u => u.Id));
    }

    [Fact]
    public async Task Seed_CreatesExactly300Tasks_FromExistingAccountsOnly()
    {
        await using (var db = NewContext()) await SeedOrgAsync(db);
        int usersBefore, departmentsBefore;
        await using (var db = NewContext())
        {
            usersBefore = await db.Users.CountAsync();
            departmentsBefore = await db.Departments.CountAsync();
        }
        Org org;
        await using (var db = NewContext())
        {
            org = new Org();
            org.Active.AddRange(await db.Users.Where(u => u.IsActive && !u.IsDeactivated && !u.IsArchived).ToListAsync());
            var result = await NewRunner(db).SeedProductionTasksAsync(Options());
            Assert.Equal(300, result.Tasks);
        }

        var s = await LoadSeededAsync();
        Assert.Equal(300, s.Tasks.Count);
        await using (var db = NewContext())
        {
            Assert.Equal(usersBefore, await db.Users.CountAsync());
            Assert.Equal(departmentsBefore, await db.Departments.CountAsync());
        }

        var activeIds = org.Active.Select(u => u.Id).ToHashSet();
        foreach (var t in s.Tasks)
        {
            var creator = s.Users[t.CreatedById];
            Assert.Contains(creator.Role, CreatorRoles);
            Assert.Contains(creator.Id, activeIds);
            Assert.All(s.Assignments[t.Id], a => Assert.Contains(a.AssignedUserId, activeIds));
            Assert.NotEmpty(s.Assignments[t.Id]);
        }

        // Every active employee and every creator receives work.
        var assigned = s.Assignments.SelectMany(g => g).Select(a => a.AssignedUserId).ToHashSet();
        Assert.All(org.Active.Where(u => EmployeeRoles.Contains(u.Role)), u => Assert.Contains(u.Id, assigned));
        var creators = s.Tasks.Select(t => t.CreatedById).ToHashSet();
        Assert.All(org.Active.Where(u => CreatorRoles.Contains(u.Role)), u => Assert.Contains(u.Id, creators));
    }

    [Fact]
    public async Task Seed_AssignmentScopes_FollowTaskServiceRules()
    {
        var (org, _) = await SeedTasksAsync();
        var s = await LoadSeededAsync();

        var departmentIds = new[] { org.Ccs.Id, org.Dispatch.Id, org.Forwarding.Id }.ToHashSet();
        foreach (var t in s.Tasks)
        {
            var assignees = s.Assignments[t.Id].Select(a => a.AssignedUserId).ToList();
            Assert.Equal(assignees.Count, assignees.Distinct().Count()); // unique (TaskId, AssignedUserId)
            if (t.AssignedDepartmentId.HasValue) Assert.Contains(t.AssignedDepartmentId.Value, departmentIds);

            switch (t.AssignmentScope)
            {
                case AssignmentScope.SingleEmployee:
                    var user = s.Users[Assert.Single(assignees)];
                    Assert.Contains(user.Role, EmployeeRoles);
                    Assert.Null(t.TeamId);
                    break;
                case AssignmentScope.Team:
                    Assert.Equal(org.Team.Id, t.TeamId);
                    Assert.Equal(org.Team.DepartmentId, t.AssignedDepartmentId);
                    Assert.Equal(org.TeamActiveMemberIds.OrderBy(x => x), assignees.OrderBy(x => x));
                    break;
                case AssignmentScope.Department:
                    Assert.Null(t.TeamId);
                    Assert.NotNull(t.AssignedDepartmentId);
                    var expected = org.Active.Where(u => u.DepartmentId == t.AssignedDepartmentId && EmployeeRoles.Contains(u.Role))
                        .Select(u => u.Id).OrderBy(x => x);
                    Assert.Equal(expected, assignees.OrderBy(x => x));
                    break;
                default:
                    Assert.Fail($"Unexpected scope {t.AssignmentScope}");
                    break;
            }
        }

        Assert.Contains(s.Tasks, t => t.AssignmentScope == AssignmentScope.SingleEmployee);
        Assert.Contains(s.Tasks, t => t.AssignmentScope == AssignmentScope.Team);
        Assert.Contains(s.Tasks, t => t.AssignmentScope == AssignmentScope.Department);
        Assert.True(s.Tasks.Count(t => t.AssignmentScope == AssignmentScope.SingleEmployee) > 150);
    }

    // =========================================================================================
    // Seeding: identifiers, text, priority/SLA, confidentiality
    // =========================================================================================

    [Fact]
    public async Task Seed_IdentifiersAndText_AreUniqueAndClean()
    {
        await SeedTasksAsync();
        var s = await LoadSeededAsync();

        Assert.Equal(300, s.Tasks.Select(t => t.TaskNumber).Distinct().Count());
        Assert.All(s.Tasks, t => Assert.Matches("^[A-Z0-9]{8}$", t.TaskNumber!));
        Assert.Equal(300, s.Tasks.Select(t => t.Title.ToLowerInvariant()).Distinct().Count());

        foreach (var t in s.Tasks)
        {
            Assert.InRange(t.Title.Length, 1, 150);
            Assert.InRange(t.Description.Length, 1, 2000);
            Assert.False(t.Title.StartsWith("[Pre-Delivery]", StringComparison.OrdinalIgnoreCase));
            foreach (var text in new[] { t.Title, t.Description, t.ProgressNotes, t.ReviewRemarks, t.PushBackComment, t.HoldReason, t.CancellationReason })
            {
                if (text is null) continue;
                Assert.DoesNotContain("test", text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("dummy", text, StringComparison.OrdinalIgnoreCase);
            }
            Assert.False(t.IsConfidential);
        }
    }

    [Fact]
    public async Task Seed_PriorityAndSla_FollowTaskServiceRules()
    {
        await SeedTasksAsync();
        var s = await LoadSeededAsync();

        foreach (var t in s.Tasks)
        {
            if (t.PriorityLevel == PriorityLevel.Urgent)
            {
                Assert.True(t.IsSLALocked);
                Assert.Equal(TimeSpan.FromHours(24), t.Deadline - t.CreatedAt);
            }
            else
            {
                Assert.False(t.IsSLALocked);
                Assert.True(t.Deadline > t.CreatedAt);
            }
            Assert.True(Enum.IsDefined(t.SlaRiskLevel));
        }

        foreach (var p in Enum.GetValues<PriorityLevel>())
            Assert.Contains(s.Tasks, t => t.PriorityLevel == p);
        Assert.Contains(s.Tasks, t => t.SlaRiskLevel == SlaRiskLevel.Low);
        Assert.Contains(s.Tasks, t => t.SlaRiskLevel == SlaRiskLevel.Medium);
        Assert.Contains(s.Tasks, t => t.SlaRiskLevel == SlaRiskLevel.High);
    }

    // =========================================================================================
    // Seeding: status mix and workflow invariants
    // =========================================================================================

    private static bool IsReworkAudit(AuditLog a) =>
        a.ActionType == AuditActionType.StatusChange && a.OldValue == "DonePendingReview" && a.NewValue == "InProgress"
        && a.Description.Contains("returned for rework");

    [Fact]
    public async Task Seed_StatusMix_MatchesPlannedWeights()
    {
        var (_, result) = await SeedTasksAsync();
        var s = await LoadSeededAsync();

        int Count(Func<StarsTask, bool> f) => s.Tasks.Count(f);
        Assert.Equal(120, Count(t => t.Status == TaskStatus.Completed));                              // 40%
        Assert.Equal(54, Count(t => t.Status == TaskStatus.InProgress && t.IsApproved != false));     // 18%
        Assert.Equal(24, Count(t => t.Status == TaskStatus.InProgress && t.IsApproved == false));     // 8%
        Assert.Equal(42, Count(t => t.Status == TaskStatus.NotStarted));                              // 14%
        Assert.Equal(36, Count(t => t.Status == TaskStatus.DonePendingReview));                       // 12%
        Assert.Equal(15, Count(t => t.Status == TaskStatus.OnHold));                                  // 5%
        Assert.Equal(9, Count(t => t.Status == TaskStatus.Cancelled));                                // 3%

        Assert.Equal(120, result.ByStatus["Completed"]);
        Assert.Equal(24, result.ByStatus["InProgress (pushed back)"]);

        // Randomized, not in blocks: the first 30 tasks by creation do not all share one status.
        Assert.True(s.Tasks.OrderBy(t => t.TaskNumber).Take(30).Select(t => t.Status).Distinct().Count() >= 3);
    }

    [Fact]
    public async Task Seed_WorkflowFields_AreConsistentPerStatus()
    {
        await SeedTasksAsync();
        var s = await LoadSeededAsync();

        foreach (var t in s.Tasks)
        {
            var pct = s.Assignments[t.Id].Select(a => a.CompletionPercentage).ToList();
            var audits = s.Audits[t.Id].Where(a => a.TargetEntity == "Task").ToList();
            Assert.Single(audits, a => a.ActionType == AuditActionType.Create);

            switch (t.Status)
            {
                case TaskStatus.Completed:
                    Assert.True(t.IsApproved);
                    Assert.Null(t.PushBackComment);
                    Assert.False(string.IsNullOrWhiteSpace(t.ReviewRemarks));
                    Assert.All(pct, p => Assert.Equal(100, p));
                    Assert.True(t.UpdatedAt > t.CreatedAt);
                    Assert.Contains(audits, a => a.ActionType == AuditActionType.StatusChange && a.NewValue == "Completed");
                    break;

                case TaskStatus.InProgress when t.IsApproved == false:
                    Assert.False(string.IsNullOrWhiteSpace(t.PushBackComment));
                    Assert.False(string.IsNullOrWhiteSpace(t.ReviewRemarks));
                    Assert.All(pct, p => Assert.InRange(p, 40, 80));
                    Assert.Contains(audits, IsReworkAudit);
                    break;

                case TaskStatus.InProgress:
                    Assert.Null(t.IsApproved);
                    Assert.Null(t.PushBackComment);
                    Assert.False(string.IsNullOrWhiteSpace(t.ProgressNotes));
                    Assert.All(pct, p => Assert.InRange(p, 20, 85));
                    Assert.True(t.UpdatedAt > t.CreatedAt);
                    break;

                case TaskStatus.NotStarted:
                    Assert.Null(t.IsApproved);
                    Assert.Null(t.UpdatedAt);
                    Assert.All(pct, p => Assert.Equal(0, p));
                    break;

                case TaskStatus.DonePendingReview:
                    Assert.Null(t.IsApproved);
                    Assert.False(string.IsNullOrWhiteSpace(t.ProgressNotes));
                    Assert.All(pct, p => Assert.Equal(100, p));
                    break;

                case TaskStatus.OnHold:
                    Assert.Contains(t.PreviousStatus, new TaskStatus?[] { TaskStatus.NotStarted, TaskStatus.InProgress });
                    Assert.False(string.IsNullOrWhiteSpace(t.HoldReason));
                    Assert.NotNull(t.HeldAt);
                    Assert.All(pct, p => Assert.InRange(p, 0, 50));
                    break;

                case TaskStatus.Cancelled:
                    Assert.Contains(t.PreviousStatus, new TaskStatus?[] { TaskStatus.NotStarted, TaskStatus.InProgress });
                    Assert.False(string.IsNullOrWhiteSpace(t.CancellationReason));
                    Assert.NotNull(t.UpdatedAt);
                    break;

                default:
                    Assert.Fail($"Unexpected status {t.Status}");
                    break;
            }
        }

        // ~10% of completed tasks carry a rework round in their history (KPI rework rate).
        var completed = s.Tasks.Where(t => t.Status == TaskStatus.Completed).ToList();
        var withRework = completed.Count(t => s.Audits[t.Id].Any(IsReworkAudit));
        Assert.InRange(withRework, 3, 30);
    }

    // =========================================================================================
    // Seeding: dates
    // =========================================================================================

    private static bool InNovember(DateTime d) => d >= NovStart && d < NovEnd;

    [Fact]
    public async Task Seed_Dates_UseNovemberForClosedAndOverdueWork_AndFutureDeadlinesForUpcomingWork()
    {
        await SeedTasksAsync();
        var s = await LoadSeededAsync();

        foreach (var t in s.Tasks.Where(t => t.Status == TaskStatus.Completed))
        {
            Assert.InRange(t.CreatedAt, NovStart, new DateTime(2026, 11, 27, 0, 0, 0, DateTimeKind.Utc));
            Assert.True(InNovember(t.Deadline), $"Deadline {t.Deadline:o}");
            Assert.True(InNovember(t.UpdatedAt!.Value), $"Completed {t.UpdatedAt:o}");
            Assert.True(t.UpdatedAt > t.CreatedAt);
        }
        var completed = s.Tasks.Where(t => t.Status == TaskStatus.Completed).ToList();
        var late = completed.Count(t => t.UpdatedAt > t.Deadline);
        Assert.InRange(late / (double)completed.Count, 0.05, 0.35); // ~18% slightly late

        foreach (var t in s.Tasks.Where(t => t.Status == TaskStatus.OnHold))
        {
            Assert.True(InNovember(t.CreatedAt) && t.CreatedAt.Day >= 5);
            Assert.True(InNovember(t.HeldAt!.Value) && t.HeldAt > t.CreatedAt);
        }
        foreach (var t in s.Tasks.Where(t => t.Status == TaskStatus.Cancelled))
        {
            Assert.True(InNovember(t.CreatedAt) && t.CreatedAt.Day >= 5);
            Assert.True(InNovember(t.UpdatedAt!.Value) && t.UpdatedAt > t.CreatedAt);
        }

        var active = s.Tasks.Where(t => t.Status is TaskStatus.NotStarted or TaskStatus.InProgress or TaskStatus.DonePendingReview).ToList();
        var overdue = 0;
        foreach (var t in active)
        {
            Assert.True(t.CreatedAt < Now);
            if (t.Deadline > Now)
            {
                // Upcoming: created from late November through now, deadline ahead of the run date.
                Assert.True(t.CreatedAt >= new DateTime(2026, 11, 24, 0, 0, 0, DateTimeKind.Utc), $"Created {t.CreatedAt:o}");
                Assert.True(t.Deadline <= Now.AddDays(23));
            }
            else
            {
                // Overdue: created and due in mid-to-late November.
                overdue++;
                Assert.NotEqual(TaskStatus.NotStarted, t.Status);
                Assert.True(t.CreatedAt >= new DateTime(2026, 11, 15, 0, 0, 0, DateTimeKind.Utc) && InNovember(t.CreatedAt));
                Assert.True(InNovember(t.Deadline));
                Assert.Equal(SlaRiskLevel.High, t.SlaRiskLevel);
            }
            if (t.UpdatedAt is { } u) Assert.True(u > t.CreatedAt && u <= Now);
        }
        var inFlight = active.Count(t => t.Status != TaskStatus.NotStarted);
        Assert.InRange(overdue, 1, (int)(inFlight * 0.25)); // small realistic slice (~12%)
        Assert.All(active.Where(t => t.Status == TaskStatus.NotStarted), t => Assert.True(t.Deadline > Now));
    }

    // =========================================================================================
    // Seeding: attachments on disk
    // =========================================================================================

    private static bool BackendAcceptsFile(string path, string fileName)
    {
        var bytes = File.ReadAllBytes(path);
        using var stream = new MemoryStream(bytes);
        IFormFile file = new FormFile(stream, 0, bytes.Length, "file", fileName);
        return FileSignatureValidator.HasValidMagicBytes(file);
    }

    [Fact]
    public async Task Seed_TaskAttachments_AreRealValidFilesUploadedByTheCreator()
    {
        var (_, result) = await SeedTasksAsync();
        var s = await LoadSeededAsync();

        var withAttachments = s.Tasks.Count(t => s.Attachments[t.Id].Any());
        Assert.InRange(withAttachments, 140, 220); // ~60% of 300
        Assert.Equal(result.Attachments, s.Attachments.Sum(g => g.Count()));

        foreach (var t in s.Tasks)
        {
            var list = s.Attachments[t.Id].ToList();
            Assert.InRange(list.Count, 0, 2);
            foreach (var a in list)
            {
                Assert.Equal(t.CreatedById, a.UploadedById);
                Assert.Contains(a.FileType, AllowedExtensions);
                Assert.Equal(a.FileType, Path.GetExtension(a.FileName));
                Assert.Equal(Path.Combine(_uploadRoot, t.Id.ToString()), Path.GetDirectoryName(a.FilePath));
                Assert.True(File.Exists(a.FilePath), $"Missing file {a.FilePath}");
                Assert.Equal(new FileInfo(a.FilePath).Length, a.FileSize);
                Assert.True(BackendAcceptsFile(a.FilePath, a.FileName), $"Invalid magic bytes: {a.FileName}");
                Assert.True(a.CreatedAt > t.CreatedAt);
                Assert.DoesNotContain("test", a.FileName, StringComparison.OrdinalIgnoreCase);
                Assert.Contains(s.Audits[a.Id], x => x.TargetEntity == "TaskAttachment" && x.ActionType == AuditActionType.Upload);
            }
        }

        // Several file types are used.
        Assert.True(s.Attachments.SelectMany(g => g).Select(a => a.FileType).Distinct().Count() >= 3);
        Assert.Equal(result.Attachments + result.CommentAttachments, result.FilesWritten);
    }

    // =========================================================================================
    // Seeding: creator <-> assignee conversations
    // =========================================================================================

    [Fact]
    public async Task Seed_Comments_AreChronologicalCreatorAssigneeConversations()
    {
        var (_, result) = await SeedTasksAsync();
        var s = await LoadSeededAsync();

        var withThreads = s.Tasks.Count(t => s.Comments[t.Id].Any());
        Assert.InRange(withThreads, 220, 275); // ~80-85%
        Assert.InRange(result.Comments, 500, 1000);

        foreach (var t in s.Tasks)
        {
            var thread = s.Comments[t.Id].OrderBy(c => c.CreatedAt).ToList();
            if (thread.Count == 0) continue;
            Assert.InRange(thread.Count, 2, 5);

            var assignees = s.Assignments[t.Id].Select(a => a.AssignedUserId).ToHashSet();
            Assert.All(thread, c => Assert.True(c.AuthorId == t.CreatedById || assignees.Contains(c.AuthorId)));
            Assert.Contains(thread, c => c.AuthorId == t.CreatedById);
            Assert.Contains(thread, c => assignees.Contains(c.AuthorId));

            for (var i = 0; i < thread.Count; i++)
            {
                var c = thread[i];
                Assert.False(c.IsDeleted);
                Assert.InRange(c.Content.Length, 1, 1000);
                Assert.DoesNotContain("test", c.Content, StringComparison.OrdinalIgnoreCase);
                Assert.True(c.CreatedAt > t.CreatedAt);
                Assert.True(c.CreatedAt <= (t.UpdatedAt ?? Now), $"Comment {c.CreatedAt:o} after task update {t.UpdatedAt:o}");
                if (i > 0) Assert.True(c.CreatedAt > thread[i - 1].CreatedAt);
            }

            // Pushed-back threads quote the reviewer's push-back instruction.
            if (t.Status == TaskStatus.InProgress && t.IsApproved == false && thread.Count >= 3)
                Assert.Contains(thread, c => c.AuthorId == t.CreatedById && c.Content == t.PushBackComment);
        }

        // ~15% of comments carry a valid attachment stored under uploads/comments/{taskId}.
        var commentToTask = s.Comments.SelectMany(g => g).ToDictionary(c => c.Id, c => c.TaskId);
        var commentAttachments = s.CommentAttachments.SelectMany(g => g).ToList();
        Assert.InRange(commentAttachments.Count / (double)result.Comments, 0.07, 0.25);
        foreach (var ca in commentAttachments)
        {
            Assert.True(commentToTask.TryGetValue(ca.CommentId, out var taskId));
            Assert.Equal(Path.Combine(_uploadRoot, "comments", taskId.ToString()), Path.GetDirectoryName(ca.FilePath));
            Assert.True(File.Exists(ca.FilePath));
            Assert.Equal(new FileInfo(ca.FilePath).Length, ca.FileSize);
            Assert.True(BackendAcceptsFile(ca.FilePath, ca.FileName));
            Assert.InRange(ca.FileName.Length, 1, 255);
        }
    }

    // =========================================================================================
    // Seeding: recommendations
    // =========================================================================================

    [Fact]
    public async Task Seed_Recommendations_AreCriteriaBasedAndOnlyForCompletedTasks()
    {
        var (_, result) = await SeedTasksAsync();
        var s = await LoadSeededAsync();
        var byId = s.Tasks.ToDictionary(t => t.Id);
        var recs = s.Recommendations.SelectMany(g => g).ToList();

        var completed = s.Tasks.Count(t => t.Status == TaskStatus.Completed);
        Assert.InRange(recs.Count / (double)completed, 0.65, 0.95); // ~75-85%
        Assert.Equal(result.Recommendations, recs.Count);

        foreach (var r in recs)
        {
            var t = byId[r.TaskId];
            Assert.Equal(TaskStatus.Completed, t.Status);
            Assert.Single(s.Recommendations[t.Id]);
            Assert.Equal(t.CreatedById, r.CoordinatorId);
            Assert.Contains(s.Users[r.CoordinatorId].Role, CreatorRoles);
            Assert.Contains(r.AssigneeId, s.Assignments[t.Id].Select(a => a.AssignedUserId));
            Assert.InRange(r.Notes.Length, 1, 1000);
            Assert.DoesNotContain("test", r.Notes, StringComparison.OrdinalIgnoreCase);
            Assert.True(r.CreatedAt > t.UpdatedAt);
            Assert.True(InNovember(r.CreatedAt));

            var late = t.UpdatedAt > t.Deadline;
            switch (r.Category)
            {
                case RecommendationCategory.Timeliness:
                    Assert.False(late);
                    break;
                case RecommendationCategory.WorkQuality:
                    Assert.False(late);
                    Assert.NotEmpty(s.Attachments[t.Id]);
                    Assert.DoesNotContain(s.Audits[t.Id], IsReworkAudit);
                    break;
                case RecommendationCategory.Communication:
                    Assert.True(s.Comments[t.Id].Count() >= 3);
                    break;
            }
        }

        foreach (var category in Enum.GetValues<RecommendationCategory>())
            Assert.Contains(recs, r => r.Category == category);
    }

    // =========================================================================================
    // Reproducibility, failure safety, end-to-end
    // =========================================================================================

    [Fact]
    public async Task Seed_SameSeed_ProducesSameDistribution()
    {
        var first = await AnalyzePreviewAsync(seed: 99);
        var second = await AnalyzePreviewAsync(seed: 99);

        Assert.Equal(first.ByStatus, second.ByStatus);
        Assert.Equal(first.ByPriority, second.ByPriority);
        Assert.Equal(first.ByScope, second.ByScope);
        Assert.Equal(first.ByRecommendationCategory, second.ByRecommendationCategory);
        Assert.Equal(first.Comments, second.Comments);
        Assert.Equal(first.Attachments, second.Attachments);
    }

    private async Task<SeedResult> AnalyzePreviewAsync(int seed)
    {
        var options = new DbContextOptionsBuilder<AppDbContext>().UseInMemoryDatabase(Guid.NewGuid().ToString()).Options;
        await using var db = new AppDbContext(options);
        await SeedOrgAsync(db);
        var report = await NewRunner(db).AnalyzeAsync(Options(seed));
        return report.SeedPreview;
    }

    [Fact]
    public async Task Seed_WithoutCreatorAccounts_FailsWithoutWritingAnything()
    {
        await using var db = NewContext();
        var org = await SeedOrgAsync(db);
        foreach (var u in await db.Users.Where(u => u.Role == UserRole.Manager || u.Role == UserRole.Coordinator).ToListAsync())
            u.IsActive = false;
        await db.SaveChangesAsync();

        await Assert.ThrowsAsync<InvalidOperationException>(() => NewRunner(db).SeedProductionTasksAsync(Options()));

        await using var verify = NewContext();
        Assert.Equal(0, await verify.Tasks.CountAsync());
        Assert.Empty(Directory.GetFiles(_uploadRoot, "*", SearchOption.AllDirectories));
    }

    [Fact]
    public async Task Execute_CleanupAndSeed_EndToEnd_LeavesCleanConsistentData()
    {
        await using var db = NewContext();
        var (_, tests, keep, substring) = await SeedCleanupScenarioAsync(db);

        var result = await NewRunner(db).ExecuteAsync(Options(), cleanup: true, seed: true);

        Assert.Equal(4, result.Cleanup!.TasksDeleted);
        Assert.Equal(300, result.Seed!.Tasks);

        await using var verify = NewContext();
        Assert.Equal(302, await verify.Tasks.CountAsync()); // 300 seeded + kept task + "Latest" task
        Assert.DoesNotContain(await verify.Tasks.Select(t => t.Title).ToListAsync(), TaskMaintenanceRunner.IsTestTitle);
        foreach (var g in tests) await AssertGraphGoneAsync(verify, g);
        await AssertGraphIntactAsync(verify, keep);
        await AssertGraphIntactAsync(verify, substring);
        await AssertNoOrphansAsync(verify);

        // Every DB file path of seeded rows exists on disk; no stray files outside referenced ones.
        var referenced = (await verify.TaskAttachments.Select(a => a.FilePath).ToListAsync())
            .Concat(await verify.TaskCommentAttachments.Select(a => a.FilePath).ToListAsync())
            .Concat((await verify.TaskComments.Where(c => c.AttachmentFilePath != null).Select(c => c.AttachmentFilePath!).ToListAsync()))
            .Select(Path.GetFullPath)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var onDisk = Directory.GetFiles(_uploadRoot, "*", SearchOption.AllDirectories).Select(Path.GetFullPath)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        Assert.True(referenced.SetEquals(onDisk), "Upload folder must hold exactly the files referenced by the database.");
    }

    // =========================================================================================
    // Performance
    // =========================================================================================

    [Fact]
    public async Task Execute_CleanupAndSeed_CompletesWithinPerformanceBudget()
    {
        await using var db = NewContext();
        await SeedCleanupScenarioAsync(db);
        await db.Users.CountAsync(); // model and provider warm-up outside the measured window

        var endToEnd = Stopwatch.StartNew();
        var runner = NewRunner(db);
        var result = await runner.ExecuteAsync(Options(), cleanup: true, seed: true);

        await using var verify = NewContext();
        var files = await verify.TaskAttachments.Select(a => a.FilePath).ToListAsync();
        Assert.All(files, f => Assert.True(File.Exists(f)));
        endToEnd.Stop();

        Assert.Equal(300, result.Seed!.Tasks);
        Assert.True(result.ElapsedMilliseconds < 3000, $"Cleanup + seed took {result.ElapsedMilliseconds} ms (budget 3000 ms in memory).");
        Assert.True(endToEnd.ElapsedMilliseconds < 5000, $"End to end took {endToEnd.ElapsedMilliseconds} ms (budget 5000 ms).");
    }

    // =========================================================================================
    // Batch 2: incremental 300 + 400 = 700 (seed-only, on top of existing production tasks)
    // =========================================================================================

    private const int Batch2Seed = 20261205;

    /// <summary>Everything about a task that a later seed run must leave untouched.</summary>
    private static Dictionary<Guid, string> Fingerprint(Seeded s) => s.Tasks.ToDictionary(t => t.Id, t => string.Join("|",
        t.Title, t.TaskNumber, t.Description, t.Status, t.PriorityLevel, t.AssignmentScope, t.Deadline.Ticks, t.CreatedAt.Ticks,
        t.UpdatedAt?.Ticks, t.CreatedById, t.TeamId, t.AssignedDepartmentId, t.IsApproved, t.ReviewRemarks, t.PushBackComment,
        t.ProgressNotes, t.HoldReason, t.CancellationReason, t.PreviousStatus, t.HeldAt?.Ticks,
        string.Join(",", s.Assignments[t.Id].OrderBy(a => a.AssignedUserId).Select(a => $"{a.AssignedUserId}:{a.CompletionPercentage}")),
        string.Join(",", s.Attachments[t.Id].OrderBy(a => a.Id).Select(a => $"{a.Id}:{a.FilePath}:{a.FileSize}")),
        string.Join(",", s.Comments[t.Id].OrderBy(c => c.Id).Select(c => $"{c.Id}:{c.Content}")),
        string.Join(",", s.Recommendations[t.Id].OrderBy(r => r.Id).Select(r => $"{r.Id}:{r.Category}")),
        s.Audits[t.Id].Count()));

    /// <summary>Seeds Batch 1 (300) and returns its snapshot, user/department/team counts, then runs Batch 2 (400) in a fresh context.</summary>
    private async Task<(Org Org, Seeded Before, Dictionary<Guid, string> BeforePrint, (int Users, int Depts, int Teams) Counts, SeedResult Batch2, long ElapsedMs)>
        SeedTwoBatchesAsync()
    {
        Org org;
        await using (var db = NewContext())
        {
            org = await SeedOrgAsync(db);
            var batch1 = await NewRunner(db).SeedProductionTasksAsync(Options(4242, 300));
            Assert.Equal(300, batch1.Tasks);
        }

        var before = await LoadSeededAsync();
        var beforePrint = Fingerprint(before);
        (int, int, int) counts;
        await using (var db = NewContext())
            counts = (await db.Users.CountAsync(), await db.Departments.CountAsync(), await db.Teams.CountAsync());

        SeedResult batch2;
        var sw = Stopwatch.StartNew();
        await using (var db = NewContext())
            batch2 = await NewRunner(db).SeedProductionTasksAsync(Options(Batch2Seed, 400));
        sw.Stop();
        return (org, before, beforePrint, counts, batch2, sw.ElapsedMilliseconds);
    }

    [Fact]
    public async Task SeedBatch2_Adds400OnTopOf300_PreservingBatch1_WithNoCollisionsAndNoNewUsers()
    {
        var (_, before, beforePrint, counts, batch2, _) = await SeedTwoBatchesAsync();
        Assert.Equal(400, batch2.Tasks);

        var s = await LoadSeededAsync();
        Assert.Equal(700, s.Tasks.Count);

        // The original 300 are byte-for-byte unchanged (fields, assignments, attachments, comments, recommendations, audit count).
        var afterPrint = Fingerprint(s);
        foreach (var (id, print) in beforePrint) Assert.Equal(print, afterPrint[id]);
        Assert.Equal(300, beforePrint.Count);
        Assert.All(before.Attachments.SelectMany(g => g), a => Assert.True(File.Exists(a.FilePath), $"Batch 1 file removed: {a.FilePath}"));
        Assert.All(before.CommentAttachments.SelectMany(g => g), a => Assert.True(File.Exists(a.FilePath), $"Batch 1 file removed: {a.FilePath}"));

        // Zero collisions across all 700 tasks.
        Assert.Equal(700, s.Tasks.Select(t => t.TaskNumber).Distinct().Count());
        Assert.Equal(700, s.Tasks.Select(t => t.Title.ToLowerInvariant()).Distinct().Count());
        Assert.Equal(700, s.Tasks.Select(t => t.Id).Distinct().Count());
        Assert.Equal(400, s.Tasks.Count(t => !beforePrint.ContainsKey(t.Id)));

        // No users, departments or teams were created.
        await using var db = NewContext();
        Assert.Equal(counts.Users, await db.Users.CountAsync());
        Assert.Equal(counts.Depts, await db.Departments.CountAsync());
        Assert.Equal(counts.Teams, await db.Teams.CountAsync());

        await AssertNoOrphansAsync(db);

        // The upload folder holds exactly the files referenced by the database (both batches, nothing stray).
        var referenced = (await db.TaskAttachments.Select(a => a.FilePath).ToListAsync())
            .Concat(await db.TaskCommentAttachments.Select(a => a.FilePath).ToListAsync())
            .Select(Path.GetFullPath).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var onDisk = Directory.GetFiles(_uploadRoot, "*", SearchOption.AllDirectories).Select(Path.GetFullPath)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        Assert.True(referenced.SetEquals(onDisk), "Upload folder must hold exactly the files referenced by the database.");
    }

    [Fact]
    public async Task SeedBatch2_NewTasks_SatisfyEveryStarsRule()
    {
        var (org, _, beforePrint, _, batch2, _) = await SeedTwoBatchesAsync();
        var s = await LoadSeededAsync();
        var tasks = s.Tasks.Where(t => !beforePrint.ContainsKey(t.Id)).ToList();
        Assert.Equal(400, tasks.Count);

        // --- weighted status mix (exact for 400) ---
        int Count(Func<StarsTask, bool> f) => tasks.Count(f);
        Assert.Equal(160, Count(t => t.Status == TaskStatus.Completed));                           // 40%
        Assert.Equal(72, Count(t => t.Status == TaskStatus.InProgress && t.IsApproved != false));  // 18%
        Assert.Equal(32, Count(t => t.Status == TaskStatus.InProgress && t.IsApproved == false));  // 8%
        Assert.Equal(56, Count(t => t.Status == TaskStatus.NotStarted));                           // 14%
        Assert.Equal(48, Count(t => t.Status == TaskStatus.DonePendingReview));                    // 12%
        Assert.Equal(20, Count(t => t.Status == TaskStatus.OnHold));                               // 5%
        Assert.Equal(12, Count(t => t.Status == TaskStatus.Cancelled));                            // 3%
        Assert.Equal(160, batch2.ByStatus["Completed"]);
        Assert.Equal(32, batch2.ByStatus["InProgress (pushed back)"]);
        Assert.True(tasks.OrderBy(t => t.TaskNumber).Take(30).Select(t => t.Status).Distinct().Count() >= 3);

        // --- accounts, assignment scopes ---
        var activeIds = org.Active.Select(u => u.Id).ToHashSet();
        var departmentIds = new[] { org.Ccs.Id, org.Dispatch.Id, org.Forwarding.Id }.ToHashSet();
        foreach (var t in tasks)
        {
            Assert.Contains(s.Users[t.CreatedById].Role, CreatorRoles);
            Assert.Contains(t.CreatedById, activeIds);
            var assignees = s.Assignments[t.Id].Select(a => a.AssignedUserId).ToList();
            Assert.NotEmpty(assignees);
            Assert.Equal(assignees.Count, assignees.Distinct().Count());
            Assert.All(assignees, id => Assert.Contains(id, activeIds));
            if (t.AssignedDepartmentId.HasValue) Assert.Contains(t.AssignedDepartmentId.Value, departmentIds);

            switch (t.AssignmentScope)
            {
                case AssignmentScope.SingleEmployee:
                    Assert.Contains(s.Users[Assert.Single(assignees)].Role, EmployeeRoles);
                    Assert.Null(t.TeamId);
                    break;
                case AssignmentScope.Team:
                    Assert.Equal(org.Team.Id, t.TeamId);
                    Assert.Equal(org.TeamActiveMemberIds.OrderBy(x => x), assignees.OrderBy(x => x));
                    break;
                case AssignmentScope.Department:
                    Assert.Null(t.TeamId);
                    Assert.Equal(
                        org.Active.Where(u => u.DepartmentId == t.AssignedDepartmentId && EmployeeRoles.Contains(u.Role)).Select(u => u.Id).OrderBy(x => x),
                        assignees.OrderBy(x => x));
                    break;
                default:
                    Assert.Fail($"Unexpected scope {t.AssignmentScope}");
                    break;
            }

            // identifiers, text, SLA, confidentiality
            Assert.Matches("^[A-Z0-9]{8}$", t.TaskNumber!);
            Assert.InRange(t.Title.Length, 1, 150);
            Assert.False(t.Title.StartsWith("[Pre-Delivery]", StringComparison.OrdinalIgnoreCase));
            Assert.False(t.IsConfidential);
            foreach (var text in new[] { t.Title, t.Description, t.ProgressNotes, t.ReviewRemarks, t.PushBackComment, t.HoldReason, t.CancellationReason })
            {
                if (text is null) continue;
                Assert.DoesNotContain("test", text, StringComparison.OrdinalIgnoreCase);
                Assert.DoesNotContain("dummy", text, StringComparison.OrdinalIgnoreCase);
            }
            if (t.PriorityLevel == PriorityLevel.Urgent)
            {
                Assert.True(t.IsSLALocked);
                Assert.Equal(TimeSpan.FromHours(24), t.Deadline - t.CreatedAt);
            }
            else
            {
                Assert.False(t.IsSLALocked);
                Assert.True(t.Deadline > t.CreatedAt);
            }
        }
        var single = tasks.Count(t => t.AssignmentScope == AssignmentScope.SingleEmployee);
        Assert.InRange(single, 240, 340); // ~70%
        Assert.Contains(tasks, t => t.AssignmentScope == AssignmentScope.Team);
        Assert.Contains(tasks, t => t.AssignmentScope == AssignmentScope.Department);

        // --- workflow fields per status ---
        foreach (var t in tasks)
        {
            var pct = s.Assignments[t.Id].Select(a => a.CompletionPercentage).ToList();
            var audits = s.Audits[t.Id].Where(a => a.TargetEntity == "Task").ToList();
            Assert.Single(audits, a => a.ActionType == AuditActionType.Create);
            switch (t.Status)
            {
                case TaskStatus.Completed:
                    Assert.True(t.IsApproved);
                    Assert.Null(t.PushBackComment);
                    Assert.False(string.IsNullOrWhiteSpace(t.ReviewRemarks));
                    Assert.All(pct, p => Assert.Equal(100, p));
                    Assert.Contains(audits, a => a.ActionType == AuditActionType.StatusChange && a.NewValue == "Completed");
                    break;
                case TaskStatus.InProgress when t.IsApproved == false:
                    Assert.False(string.IsNullOrWhiteSpace(t.PushBackComment));
                    Assert.False(string.IsNullOrWhiteSpace(t.ReviewRemarks));
                    Assert.All(pct, p => Assert.InRange(p, 40, 80));
                    Assert.Contains(audits, IsReworkAudit);
                    break;
                case TaskStatus.InProgress:
                    Assert.Null(t.IsApproved);
                    Assert.False(string.IsNullOrWhiteSpace(t.ProgressNotes));
                    Assert.All(pct, p => Assert.InRange(p, 20, 85));
                    Assert.True(t.UpdatedAt > t.CreatedAt);
                    break;
                case TaskStatus.NotStarted:
                    Assert.Null(t.IsApproved);
                    Assert.Null(t.UpdatedAt);
                    Assert.All(pct, p => Assert.Equal(0, p));
                    break;
                case TaskStatus.DonePendingReview:
                    Assert.Null(t.IsApproved);
                    Assert.False(string.IsNullOrWhiteSpace(t.ProgressNotes));
                    Assert.All(pct, p => Assert.Equal(100, p));
                    break;
                case TaskStatus.OnHold:
                    Assert.Contains(t.PreviousStatus, new TaskStatus?[] { TaskStatus.NotStarted, TaskStatus.InProgress });
                    Assert.False(string.IsNullOrWhiteSpace(t.HoldReason));
                    Assert.NotNull(t.HeldAt);
                    Assert.All(pct, p => Assert.InRange(p, 0, 50));
                    break;
                case TaskStatus.Cancelled:
                    Assert.Contains(t.PreviousStatus, new TaskStatus?[] { TaskStatus.NotStarted, TaskStatus.InProgress });
                    Assert.False(string.IsNullOrWhiteSpace(t.CancellationReason));
                    Assert.NotNull(t.UpdatedAt);
                    break;
                default:
                    Assert.Fail($"Unexpected status {t.Status}");
                    break;
            }
        }
        var completed = tasks.Where(t => t.Status == TaskStatus.Completed).ToList();
        Assert.InRange(completed.Count(t => s.Audits[t.Id].Any(IsReworkAudit)), 4, 40); // ~10% rework history

        // --- dates: November for closed/overdue work, future deadlines for upcoming work ---
        foreach (var t in completed)
        {
            Assert.InRange(t.CreatedAt, NovStart, new DateTime(2026, 11, 27, 0, 0, 0, DateTimeKind.Utc));
            Assert.True(InNovember(t.Deadline));
            Assert.True(InNovember(t.UpdatedAt!.Value) && t.UpdatedAt > t.CreatedAt);
        }
        Assert.InRange(completed.Count(t => t.UpdatedAt > t.Deadline) / (double)completed.Count, 0.05, 0.35); // ~18% late
        foreach (var t in tasks.Where(t => t.Status == TaskStatus.OnHold))
            Assert.True(InNovember(t.CreatedAt) && InNovember(t.HeldAt!.Value) && t.HeldAt > t.CreatedAt);
        foreach (var t in tasks.Where(t => t.Status == TaskStatus.Cancelled))
            Assert.True(InNovember(t.CreatedAt) && InNovember(t.UpdatedAt!.Value) && t.UpdatedAt > t.CreatedAt);

        var active = tasks.Where(t => t.Status is TaskStatus.NotStarted or TaskStatus.InProgress or TaskStatus.DonePendingReview).ToList();
        var overdue = 0;
        foreach (var t in active)
        {
            Assert.True(t.CreatedAt < Now);
            if (t.Deadline > Now)
            {
                Assert.True(t.CreatedAt >= new DateTime(2026, 11, 24, 0, 0, 0, DateTimeKind.Utc));
                Assert.True(t.Deadline <= Now.AddDays(23));
            }
            else
            {
                overdue++;
                Assert.NotEqual(TaskStatus.NotStarted, t.Status);
                Assert.True(InNovember(t.CreatedAt) && InNovember(t.Deadline));
                Assert.Equal(SlaRiskLevel.High, t.SlaRiskLevel);
            }
            if (t.UpdatedAt is { } u) Assert.True(u > t.CreatedAt && u <= Now);
        }
        Assert.InRange(overdue, 1, (int)(active.Count(t => t.Status != TaskStatus.NotStarted) * 0.25));

        // --- attachments: real, magic-byte-valid files uploaded by the creator ---
        Assert.InRange(tasks.Count(t => s.Attachments[t.Id].Any()), 190, 290); // ~60% of 400
        var newAttachments = tasks.SelectMany(t => s.Attachments[t.Id]).ToList();
        Assert.InRange(newAttachments.Count, 240, 420);
        foreach (var t in tasks)
            foreach (var a in s.Attachments[t.Id])
            {
                Assert.Equal(t.CreatedById, a.UploadedById);
                Assert.Contains(a.FileType, AllowedExtensions);
                Assert.Equal(Path.Combine(_uploadRoot, t.Id.ToString()), Path.GetDirectoryName(a.FilePath));
                Assert.True(File.Exists(a.FilePath), $"Missing file {a.FilePath}");
                Assert.Equal(new FileInfo(a.FilePath).Length, a.FileSize);
                Assert.True(BackendAcceptsFile(a.FilePath, a.FileName), $"Invalid magic bytes: {a.FileName}");
                Assert.True(a.CreatedAt > t.CreatedAt);
            }
        Assert.True(newAttachments.Select(a => a.FileType).Distinct().Count() >= 3);

        // --- comments: chronological creator <-> assignee conversations ---
        var withThreads = tasks.Count(t => s.Comments[t.Id].Any());
        Assert.InRange(withThreads, 290, 370); // ~80-85%
        var newComments = tasks.SelectMany(t => s.Comments[t.Id]).ToList();
        Assert.InRange(newComments.Count, 650, 1400);
        foreach (var t in tasks)
        {
            var thread = s.Comments[t.Id].OrderBy(c => c.CreatedAt).ToList();
            if (thread.Count == 0) continue;
            Assert.InRange(thread.Count, 2, 5);
            var assignees = s.Assignments[t.Id].Select(a => a.AssignedUserId).ToHashSet();
            Assert.All(thread, c => Assert.True(c.AuthorId == t.CreatedById || assignees.Contains(c.AuthorId)));
            Assert.Contains(thread, c => c.AuthorId == t.CreatedById);
            Assert.Contains(thread, c => assignees.Contains(c.AuthorId));
            for (var i = 0; i < thread.Count; i++)
            {
                var c = thread[i];
                Assert.True(c.CreatedAt > t.CreatedAt);
                Assert.True(c.CreatedAt <= (t.UpdatedAt ?? Now));
                if (i > 0) Assert.True(c.CreatedAt > thread[i - 1].CreatedAt);
            }
        }
        var commentToTask = newComments.ToDictionary(c => c.Id, c => c.TaskId);
        var commentAttachments = commentToTask.Keys.SelectMany(id => s.CommentAttachments[id]).ToList();
        Assert.InRange(commentAttachments.Count / (double)newComments.Count, 0.07, 0.25); // ~15%
        foreach (var ca in commentAttachments)
        {
            Assert.Equal(Path.Combine(_uploadRoot, "comments", commentToTask[ca.CommentId].ToString()), Path.GetDirectoryName(ca.FilePath));
            Assert.True(File.Exists(ca.FilePath));
            Assert.True(BackendAcceptsFile(ca.FilePath, ca.FileName));
        }

        // --- recommendations: criteria-based, Completed tasks only ---
        var byId = tasks.ToDictionary(t => t.Id);
        var recs = tasks.SelectMany(t => s.Recommendations[t.Id]).ToList();
        Assert.InRange(recs.Count / (double)completed.Count, 0.65, 0.95); // ~75-85%
        foreach (var r in recs)
        {
            var t = byId[r.TaskId];
            Assert.Equal(TaskStatus.Completed, t.Status);
            Assert.Equal(t.CreatedById, r.CoordinatorId);
            Assert.Contains(r.AssigneeId, s.Assignments[t.Id].Select(a => a.AssignedUserId));
            Assert.True(r.CreatedAt > t.UpdatedAt && InNovember(r.CreatedAt));
            var late = t.UpdatedAt > t.Deadline;
            switch (r.Category)
            {
                case RecommendationCategory.Timeliness: Assert.False(late); break;
                case RecommendationCategory.WorkQuality:
                    Assert.False(late);
                    Assert.NotEmpty(s.Attachments[t.Id]);
                    Assert.DoesNotContain(s.Audits[t.Id], IsReworkAudit);
                    break;
                case RecommendationCategory.Communication: Assert.True(s.Comments[t.Id].Count() >= 3); break;
            }
        }
        foreach (var category in Enum.GetValues<RecommendationCategory>())
            Assert.Contains(recs, r => r.Category == category);

        // Result counters agree with what is in the database.
        Assert.Equal(newAttachments.Count, batch2.Attachments);
        Assert.Equal(newComments.Count, batch2.Comments);
        Assert.Equal(commentAttachments.Count, batch2.CommentAttachments);
        Assert.Equal(recs.Count, batch2.Recommendations);
        Assert.Equal(batch2.Attachments + batch2.CommentAttachments, batch2.FilesWritten);
    }

    [Fact]
    public async Task SeedBatch2_400IncrementalTasks_CompleteWithinPerformanceBudget()
    {
        var (_, _, _, _, batch2, elapsedMs) = await SeedTwoBatchesAsync();

        Assert.Equal(400, batch2.Tasks);
        Assert.True(elapsedMs < 6000, $"Seeding 400 incremental tasks took {elapsedMs} ms (budget 6000 ms in memory).");

        await using var verify = NewContext();
        Assert.Equal(700, await verify.Tasks.CountAsync());
    }
}
