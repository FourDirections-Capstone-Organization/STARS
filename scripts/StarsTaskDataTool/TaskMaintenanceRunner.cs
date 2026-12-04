using System.Diagnostics;
using System.Text.RegularExpressions;
using Backend.Data;
using Backend.Models;
using Backend.Models.Enums;
using Backend.Modules.Utilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;
using Task = System.Threading.Tasks.Task;
using StarsTask = Backend.Models.Task;
using TaskStatus = Backend.Models.Enums.TaskStatus;

namespace StarsTaskDataTool;

// =============================================================================================
// Options and results
// =============================================================================================

public sealed class TaskMaintenanceOptions
{
    /// <summary>Number of tasks to seed.</summary>
    public int Count { get; set; } = 300;

    /// <summary>Random seed for reproducible distributions (task numbers and ids stay unique).</summary>
    public int? Seed { get; set; }

    /// <summary>Clock override for tests. Defaults to DateTime.UtcNow.</summary>
    public DateTime? Now { get; set; }

    /// <summary>
    /// Also delete titles that only contain "test" inside another word (e.g. "Latest", "Contest").
    /// Off by default: those are listed by the dry run but kept.
    /// </summary>
    public bool IncludeSubstringMatches { get; set; }
}

public sealed record TestTaskInfo(Guid Id, string? TaskNumber, string Title, TaskStatus Status, string CreatedBy, DateTime CreatedAt);

/// <summary>Everything that references the matched "Test" tasks, collected before anything is deleted.</summary>
public sealed class CleanupFootprint
{
    public List<TestTaskInfo> Tasks { get; } = new();
    /// <summary>Titles containing "test" only inside another word; reported, not deleted by default.</summary>
    public List<TestTaskInfo> SubstringOnlyMatches { get; } = new();

    public int TaskAssignments { get; set; }
    public int TaskAttachments { get; set; }
    public int TaskComments { get; set; }
    public int TaskCommentAttachments { get; set; }
    public int Recommendations { get; set; }
    public int Notifications { get; set; }
    public int DmsDeliveryPerformances { get; set; }
    public int AuditLogs { get; set; }
    public int TaskDeliveryDetails { get; set; }
    public int TaskFomsInvoiceDetails { get; set; }
    public int TaskFomsCollectionDetails { get; set; }
    public int TaskFomsLiquidationDetails { get; set; }

    /// <summary>Referenced upload files (attachments, comment attachments, legacy comment files).</summary>
    public List<string> FilePaths { get; } = new();
    public int FilesOnDisk { get; set; }
    /// <summary>Per-task upload folders (uploads/{taskId}, uploads/comments/{taskId}) that exist.</summary>
    public List<string> TaskDirectories { get; } = new();

    internal List<Guid> TaskIds => Tasks.Select(t => t.Id).ToList();
}

public sealed class CleanupResult
{
    public CleanupFootprint Footprint { get; init; } = new();
    public int TasksDeleted { get; set; }
    public int NotificationsDeleted { get; set; }
    public int DmsLinksCleared { get; set; }
    public int AuditLogsDeleted { get; set; }
    public int DependentRowsDeleted { get; set; }
    public int FilesDeleted { get; set; }
    public int DirectoriesDeleted { get; set; }
}

public sealed class AccountInventory
{
    public Dictionary<UserRole, int> ActiveByRole { get; } = new();
    public List<(string Department, int ActiveEmployees)> Departments { get; } = new();
    public List<(string Team, int ActiveMembers)> Teams { get; } = new();
}

public sealed class SeedResult
{
    public int Tasks { get; set; }
    public int Assignments { get; set; }
    public int Attachments { get; set; }
    public int Comments { get; set; }
    public int CommentAttachments { get; set; }
    public int Recommendations { get; set; }
    public int AuditLogs { get; set; }
    public int FilesWritten { get; set; }
    public int Overdue { get; set; }
    public int LateCompletions { get; set; }
    public int ReworkHistories { get; set; }
    public SortedDictionary<string, int> ByStatus { get; } = new();
    public SortedDictionary<string, int> ByPriority { get; } = new();
    public SortedDictionary<string, int> ByScope { get; } = new();
    public SortedDictionary<string, int> ByDepartment { get; } = new();
    public SortedDictionary<string, int> ByAssigneeRole { get; } = new();
    public SortedDictionary<string, int> ByCreator { get; } = new();
    public SortedDictionary<string, int> ByRecommendationCategory { get; } = new();
    public int DistinctAssignees { get; set; }
}

public sealed class AnalysisReport
{
    public CleanupFootprint Cleanup { get; init; } = new();
    public AccountInventory Accounts { get; init; } = new();
    public SeedResult SeedPreview { get; init; } = new();
    public string UploadRoot { get; init; } = string.Empty;
}

public sealed class ExecutionResult
{
    public CleanupResult? Cleanup { get; set; }
    public SeedResult? Seed { get; set; }
    public long ElapsedMilliseconds { get; set; }
}

// =============================================================================================
// Runner
// =============================================================================================

/// <summary>
/// One-time maintenance: removes every task whose title contains the word "test" together with all
/// rows and upload files that reference it, then seeds realistic logistics tasks that follow the
/// TaskService / TaskWorkflowService / RecommendationService rules. Writes nothing in AnalyzeAsync.
/// Works against PostgreSQL (set-based SQL in one transaction) and EF InMemory (for tests).
/// </summary>
public sealed class TaskMaintenanceRunner
{
    private static readonly UserRole[] EmployeeRoles = { UserRole.Dispatcher, UserRole.Encoder, UserRole.Courier, UserRole.Accountant };
    private static readonly UserRole[] CreatorRoles = { UserRole.Manager, UserRole.Coordinator };
    private const string Module = "TaskManagement";

    // "test" at the start of a word (Test, test-1, TESTING, "My Test Task") or a camelCase "Test" (MyTestTask).
    private static readonly Regex WordTestRegex = new(@"(?<![A-Za-z0-9])[Tt][Ee][Ss][Tt]|(?<=[a-z])Test", RegexOptions.Compiled);

    private readonly AppDbContext _db;
    private readonly string _uploadRoot;
    private readonly ILogger _logger;

    public TaskMaintenanceRunner(AppDbContext db, string uploadRootPath, ILogger logger)
    {
        _db = db;
        _uploadRoot = Path.GetFullPath(uploadRootPath);
        _logger = logger;
    }

    public string UploadRoot => _uploadRoot;

    public static bool IsTestTitle(string? title) => !string.IsNullOrEmpty(title) && WordTestRegex.IsMatch(title);

    // -----------------------------------------------------------------------------------------
    // Public entry points
    // -----------------------------------------------------------------------------------------

    /// <summary>Read-only: footprint of the "Test" tasks, the accounts that will be used, and a seed preview.</summary>
    public async Task<AnalysisReport> AnalyzeAsync(TaskMaintenanceOptions options, CancellationToken ct = default)
    {
        var footprint = await CollectFootprintAsync(options, ct);
        var data = await LoadReferenceDataAsync(ct);
        var plan = BuildSeedPlan(data, options, excludedTaskIds: footprint.TaskIds.ToHashSet());
        return new AnalysisReport
        {
            Cleanup = footprint,
            Accounts = data.ToInventory(),
            SeedPreview = plan.Summarize(filesWritten: 0),
            UploadRoot = _uploadRoot
        };
    }

    public async Task<CleanupResult> CleanupTestTasksAsync(TaskMaintenanceOptions options, CancellationToken ct = default)
        => (await ExecuteAsync(options, cleanup: true, seed: false, ct)).Cleanup!;

    public async Task<SeedResult> SeedProductionTasksAsync(TaskMaintenanceOptions options, CancellationToken ct = default)
        => (await ExecuteAsync(options, cleanup: false, seed: true, ct)).Seed!;

    /// <summary>
    /// Cleanup and/or seeding in one transaction (all or nothing). Seed files are written before COMMIT
    /// and removed again on failure; files of deleted tasks are removed only after COMMIT succeeds.
    /// </summary>
    public async Task<ExecutionResult> ExecuteAsync(TaskMaintenanceOptions options, bool cleanup, bool seed, CancellationToken ct = default)
    {
        var sw = Stopwatch.StartNew();
        var result = new ExecutionResult();
        var writtenFiles = new List<string>();

        await using IDbContextTransaction? tx = _db.Database.IsRelational()
            ? await _db.Database.BeginTransactionAsync(ct)
            : null;

        var autoDetect = _db.ChangeTracker.AutoDetectChangesEnabled;
        try
        {
            if (cleanup)
            {
                var footprint = await CollectFootprintAsync(options, ct);
                result.Cleanup = await DeleteTasksAsync(footprint, ct);
            }

            if (seed)
            {
                var data = await LoadReferenceDataAsync(ct);
                var plan = BuildSeedPlan(data, options, excludedTaskIds: new HashSet<Guid>());

                _db.ChangeTracker.AutoDetectChangesEnabled = false;
                _db.Tasks.AddRange(plan.Tasks);
                _db.TaskAssignments.AddRange(plan.Assignments);
                _db.TaskAttachments.AddRange(plan.Attachments);
                _db.TaskComments.AddRange(plan.Comments);
                _db.TaskCommentAttachments.AddRange(plan.CommentAttachments);
                _db.Recommendations.AddRange(plan.Recommendations);
                _db.AuditLogs.AddRange(plan.AuditLogs);
                await _db.SaveChangesAsync(ct);

                await WriteFilesAsync(plan.Files, writtenFiles, ct);
                result.Seed = plan.Summarize(writtenFiles.Count);
            }

            if (tx is not null) await tx.CommitAsync(ct);
        }
        catch
        {
            if (tx is not null)
            {
                try { await tx.RollbackAsync(CancellationToken.None); }
                catch (Exception rollbackEx) { _logger.LogError(rollbackEx, "Rollback failed"); }
            }
            RemoveFiles(writtenFiles, out _, out _);
            throw;
        }
        finally
        {
            _db.ChangeTracker.AutoDetectChangesEnabled = autoDetect;
            _db.ChangeTracker.Clear();
        }

        // Deleted tasks' files go only after the database change is permanent.
        if (result.Cleanup is { } c)
        {
            RemoveFiles(c.Footprint.FilePaths.Where(IsInsideUploadRoot), out var files, out var dirs);
            foreach (var dir in c.Footprint.TaskDirectories)
            {
                try
                {
                    if (Directory.Exists(dir)) { Directory.Delete(dir, recursive: true); dirs++; }
                }
                catch (Exception ex) { _logger.LogWarning(ex, "Could not remove folder {Dir}", dir); }
            }
            c.FilesDeleted = files;
            c.DirectoriesDeleted = dirs;
        }

        result.ElapsedMilliseconds = sw.ElapsedMilliseconds;
        return result;
    }

    // -----------------------------------------------------------------------------------------
    // Cleanup
    // -----------------------------------------------------------------------------------------

    private async Task<CleanupFootprint> CollectFootprintAsync(TaskMaintenanceOptions options, CancellationToken ct)
    {
        var fp = new CleanupFootprint();

        var candidates = await _db.Tasks.AsNoTracking()
            .Where(t => t.Title.ToLower().Contains("test"))
            .Select(t => new
            {
                t.Id, t.TaskNumber, t.Title, t.Status, t.CreatedAt,
                Creator = t.CreatedBy == null ? "" : t.CreatedBy.FirstName + " " + t.CreatedBy.LastName
            })
            .OrderBy(t => t.CreatedAt)
            .ToListAsync(ct);

        foreach (var c in candidates)
        {
            var info = new TestTaskInfo(c.Id, c.TaskNumber, c.Title, c.Status, c.Creator.Trim(), c.CreatedAt);
            if (IsTestTitle(c.Title) || options.IncludeSubstringMatches) fp.Tasks.Add(info);
            else fp.SubstringOnlyMatches.Add(info);
        }

        var ids = fp.TaskIds;
        if (ids.Count == 0) return fp;

        fp.TaskAssignments = await _db.TaskAssignments.CountAsync(x => ids.Contains(x.TaskId), ct);
        fp.Recommendations = await _db.Recommendations.CountAsync(x => ids.Contains(x.TaskId), ct);
        fp.Notifications = await _db.Notifications.CountAsync(x => x.RelatedTaskId.HasValue && ids.Contains(x.RelatedTaskId.Value), ct);
        fp.DmsDeliveryPerformances = await _db.DmsDeliveryPerformances.CountAsync(x => x.StarsTaskId.HasValue && ids.Contains(x.StarsTaskId.Value), ct);
        fp.TaskDeliveryDetails = await _db.TaskDeliveryDetails.CountAsync(x => ids.Contains(x.TaskId), ct);
        fp.TaskFomsInvoiceDetails = await _db.TaskFomsInvoiceDetails.CountAsync(x => ids.Contains(x.TaskId), ct);
        fp.TaskFomsCollectionDetails = await _db.TaskFomsCollectionDetails.CountAsync(x => ids.Contains(x.TaskId), ct);
        fp.TaskFomsLiquidationDetails = await _db.TaskFomsLiquidationDetails.CountAsync(x => ids.Contains(x.TaskId), ct);

        var attachments = await _db.TaskAttachments.AsNoTracking().Where(x => ids.Contains(x.TaskId))
            .Select(x => new { x.Id, x.FilePath }).ToListAsync(ct);
        var comments = await _db.TaskComments.AsNoTracking().Where(x => ids.Contains(x.TaskId))
            .Select(x => new { x.Id, x.AttachmentFilePath }).ToListAsync(ct);
        var commentIds = comments.Select(c => c.Id).ToList();
        var commentAttachments = await _db.TaskCommentAttachments.AsNoTracking().Where(x => commentIds.Contains(x.CommentId))
            .Select(x => new { x.Id, x.FilePath }).ToListAsync(ct);
        var recIds = await _db.Recommendations.AsNoTracking().Where(x => ids.Contains(x.TaskId)).Select(x => x.Id).ToListAsync(ct);

        fp.TaskAttachments = attachments.Count;
        fp.TaskComments = comments.Count;
        fp.TaskCommentAttachments = commentAttachments.Count;

        fp.AuditLogs = await AuditLogsFor(ids, attachments.Select(a => a.Id).ToList(), commentIds,
            commentAttachments.Select(a => a.Id).ToList(), recIds).CountAsync(ct);
        _auditKeys = (attachments.Select(a => a.Id).ToList(), commentIds, commentAttachments.Select(a => a.Id).ToList(), recIds);

        fp.FilePaths.AddRange(attachments.Select(a => a.FilePath)
            .Concat(commentAttachments.Select(a => a.FilePath))
            .Concat(comments.Select(c => c.AttachmentFilePath))
            .Where(p => !string.IsNullOrWhiteSpace(p))
            .Select(p => p!)
            .Distinct());
        fp.FilesOnDisk = fp.FilePaths.Count(File.Exists);

        foreach (var id in ids)
        {
            foreach (var dir in new[] { Path.Combine(_uploadRoot, id.ToString()), Path.Combine(_uploadRoot, "comments", id.ToString()) })
                if (Directory.Exists(dir)) fp.TaskDirectories.Add(dir);
        }

        return fp;
    }

    // Child ids gathered by CollectFootprintAsync, reused by DeleteTasksAsync for the AuditLogs statement.
    private (List<Guid> Attachments, List<Guid> Comments, List<Guid> CommentAttachments, List<Guid> Recommendations) _auditKeys
        = (new(), new(), new(), new());

    private IQueryable<AuditLog> AuditLogsFor(List<Guid> taskIds, List<Guid> attachmentIds, List<Guid> commentIds,
        List<Guid> commentAttachmentIds, List<Guid> recommendationIds) =>
        _db.AuditLogs.Where(a => a.TargetEntityId.HasValue && (
            (a.TargetEntity == "Task" && taskIds.Contains(a.TargetEntityId.Value)) ||
            (a.TargetEntity == "TaskAttachment" && attachmentIds.Contains(a.TargetEntityId.Value)) ||
            (a.TargetEntity == "TaskComment" && commentIds.Contains(a.TargetEntityId.Value)) ||
            (a.TargetEntity == "TaskCommentAttachment" && commentAttachmentIds.Contains(a.TargetEntityId.Value)) ||
            (a.TargetEntity == "Recommendation" && recommendationIds.Contains(a.TargetEntityId.Value))));

    private async Task<CleanupResult> DeleteTasksAsync(CleanupFootprint fp, CancellationToken ct)
    {
        var result = new CleanupResult { Footprint = fp };
        var ids = fp.TaskIds;
        if (ids.Count == 0) return result;

        // 1. Notifications would otherwise survive with RelatedTaskId = NULL (ON DELETE SET NULL).
        result.NotificationsDeleted = await DeleteWhereAsync(
            _db.Notifications.Where(n => n.RelatedTaskId.HasValue && ids.Contains(n.RelatedTaskId.Value)), ct);

        // 2. DmsDeliveryPerformances.StarsTaskId has no FK: unlink, keep the real delivery record.
        result.DmsLinksCleared = await ClearDmsLinksAsync(ids, ct);

        // 3. AuditLogs are soft references (no FK) to the task and its child rows.
        var k = _auditKeys;
        result.AuditLogsDeleted = await DeleteWhereAsync(
            AuditLogsFor(ids, k.Attachments, k.Comments, k.CommentAttachments, k.Recommendations), ct);

        // 4. Child rows explicitly (PostgreSQL would cascade; explicit deletes keep this provider-independent).
        var commentIds = k.Comments;
        var dependents = 0;
        dependents += await DeleteWhereAsync(_db.TaskCommentAttachments.Where(x => commentIds.Contains(x.CommentId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskComments.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskAttachments.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskAssignments.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.Recommendations.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskDeliveryDetails.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskFomsInvoiceDetails.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskFomsCollectionDetails.Where(x => ids.Contains(x.TaskId)), ct);
        dependents += await DeleteWhereAsync(_db.TaskFomsLiquidationDetails.Where(x => ids.Contains(x.TaskId)), ct);
        result.DependentRowsDeleted = dependents;

        // 5. The tasks themselves.
        result.TasksDeleted = await DeleteWhereAsync(_db.Tasks.Where(t => ids.Contains(t.Id)), ct);
        return result;
    }

    private async Task<int> DeleteWhereAsync<T>(IQueryable<T> query, CancellationToken ct) where T : class
    {
        if (_db.Database.IsRelational()) return await query.ExecuteDeleteAsync(ct);

        var rows = await query.ToListAsync(ct);
        _db.RemoveRange(rows);
        await _db.SaveChangesAsync(ct);
        return rows.Count;
    }

    private async Task<int> ClearDmsLinksAsync(List<Guid> ids, CancellationToken ct)
    {
        var query = _db.DmsDeliveryPerformances.Where(d => d.StarsTaskId.HasValue && ids.Contains(d.StarsTaskId.Value));
        if (_db.Database.IsRelational())
            return await query.ExecuteUpdateAsync(s => s.SetProperty(d => d.StarsTaskId, (Guid?)null), ct);

        var rows = await query.ToListAsync(ct);
        foreach (var r in rows) r.StarsTaskId = null;
        await _db.SaveChangesAsync(ct);
        return rows.Count;
    }

    private bool IsInsideUploadRoot(string path)
    {
        try
        {
            var full = Path.GetFullPath(path);
            var root = _uploadRoot.EndsWith(Path.DirectorySeparatorChar) ? _uploadRoot : _uploadRoot + Path.DirectorySeparatorChar;
            return full.StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }
        catch { return false; }
    }

    private void RemoveFiles(IEnumerable<string> paths, out int filesDeleted, out int dirsDeleted)
    {
        filesDeleted = 0;
        dirsDeleted = 0;
        var parents = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var path in paths)
        {
            try
            {
                if (!File.Exists(path)) continue;
                File.Delete(path);
                filesDeleted++;
                var parent = Path.GetDirectoryName(path);
                if (parent is not null) parents.Add(parent);
            }
            catch (Exception ex) { _logger.LogWarning(ex, "Could not delete file {Path}", path); }
        }
        foreach (var dir in parents)
        {
            try
            {
                if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any())
                {
                    Directory.Delete(dir);
                    dirsDeleted++;
                }
            }
            catch (Exception ex) { _logger.LogWarning(ex, "Could not remove folder {Dir}", dir); }
        }
    }

    // -----------------------------------------------------------------------------------------
    // Reference data (4 lean read queries)
    // -----------------------------------------------------------------------------------------

    private sealed record UserRef(Guid Id, UserRole Role, Guid? DepartmentId, string Name);
    private sealed record TeamRef(Guid Id, string Name, Guid? DepartmentId, List<Guid> MemberIds);

    private sealed class ReferenceData
    {
        public List<UserRef> Users { get; init; } = new();
        public Dictionary<Guid, string> Departments { get; init; } = new();
        public List<TeamRef> Teams { get; init; } = new();
        public HashSet<string> TaskNumbers { get; init; } = new();
        public HashSet<string> Titles { get; init; } = new(StringComparer.OrdinalIgnoreCase);

        public Dictionary<Guid, UserRef> UsersById => _byId ??= Users.ToDictionary(u => u.Id);
        private Dictionary<Guid, UserRef>? _byId;

        public AccountInventory ToInventory()
        {
            var inv = new AccountInventory();
            foreach (var g in Users.GroupBy(u => u.Role).OrderBy(g => g.Key)) inv.ActiveByRole[g.Key] = g.Count();
            foreach (var d in Departments.OrderBy(d => d.Value))
                inv.Departments.Add((d.Value, Users.Count(u => u.DepartmentId == d.Key && EmployeeRoles.Contains(u.Role))));
            foreach (var t in Teams.OrderBy(t => t.Name)) inv.Teams.Add((t.Name, t.MemberIds.Count));
            return inv;
        }
    }

    private async Task<ReferenceData> LoadReferenceDataAsync(CancellationToken ct)
    {
        var users = await _db.Users.AsNoTracking()
            .Where(u => u.IsActive && !u.IsDeactivated && !u.IsArchived)
            .Select(u => new UserRef(u.Id, u.Role, u.DepartmentId, (u.FirstName + " " + u.LastName).Trim()))
            .ToListAsync(ct);

        var departments = await _db.Departments.AsNoTracking()
            .Where(d => d.IsActive)
            .Select(d => new { d.Id, d.Name })
            .ToDictionaryAsync(d => d.Id, d => d.Name, ct);

        var members = await _db.TeamMembers.AsNoTracking()
            .Where(tm => tm.Team != null && tm.Team.IsActive
                && tm.User != null && tm.User.IsActive && !tm.User.IsDeactivated && !tm.User.IsArchived)
            .Select(tm => new { tm.TeamId, TeamName = tm.Team!.Name, TeamDepartmentId = tm.Team.DepartmentId, tm.UserId })
            .ToListAsync(ct);

        var existing = await _db.Tasks.AsNoTracking()
            .Select(t => new { t.TaskNumber, t.Title })
            .ToListAsync(ct);

        var activeIds = users.Select(u => u.Id).ToHashSet();
        var teams = members
            .Where(m => activeIds.Contains(m.UserId))
            .GroupBy(m => new { m.TeamId, m.TeamName, m.TeamDepartmentId })
            .Select(g => new TeamRef(g.Key.TeamId, g.Key.TeamName, g.Key.TeamDepartmentId, g.Select(m => m.UserId).Distinct().ToList()))
            .ToList();

        return new ReferenceData
        {
            Users = users,
            Departments = departments,
            Teams = teams,
            TaskNumbers = existing.Where(e => e.TaskNumber != null).Select(e => e.TaskNumber!).ToHashSet(),
            Titles = new HashSet<string>(existing.Select(e => e.Title), StringComparer.OrdinalIgnoreCase)
        };
    }

    // -----------------------------------------------------------------------------------------
    // Seed plan (pure, in memory)
    // -----------------------------------------------------------------------------------------

    public enum SeedKind { Completed, InProgress, PushedBack, NotStarted, PendingReview, OnHold, Cancelled }

    private sealed class SeedPlan
    {
        public List<StarsTask> Tasks { get; } = new();
        public List<TaskAssignment> Assignments { get; } = new();
        public List<TaskAttachment> Attachments { get; } = new();
        public List<TaskComment> Comments { get; } = new();
        public List<TaskCommentAttachment> CommentAttachments { get; } = new();
        public List<Recommendation> Recommendations { get; } = new();
        public List<AuditLog> AuditLogs { get; } = new();
        public List<(string Path, byte[] Bytes)> Files { get; } = new();
        public Dictionary<Guid, SeedKind> Kinds { get; } = new();
        public HashSet<Guid> OverdueIds { get; } = new();
        public HashSet<Guid> LateIds { get; } = new();
        public HashSet<Guid> ReworkIds { get; } = new();
        public Dictionary<Guid, UserRef> Users { get; init; } = new();
        public Dictionary<Guid, string> Departments { get; init; } = new();

        public SeedResult Summarize(int filesWritten)
        {
            var r = new SeedResult
            {
                Tasks = Tasks.Count,
                Assignments = Assignments.Count,
                Attachments = Attachments.Count,
                Comments = Comments.Count,
                CommentAttachments = CommentAttachments.Count,
                Recommendations = Recommendations.Count,
                AuditLogs = AuditLogs.Count,
                FilesWritten = filesWritten,
                Overdue = OverdueIds.Count,
                LateCompletions = LateIds.Count,
                ReworkHistories = ReworkIds.Count,
                DistinctAssignees = Assignments.Select(a => a.AssignedUserId).Distinct().Count()
            };
            static void Inc(SortedDictionary<string, int> d, string k) => d[k] = d.TryGetValue(k, out var v) ? v + 1 : 1;
            foreach (var t in Tasks)
            {
                Inc(r.ByStatus, Kinds[t.Id] switch
                {
                    SeedKind.PushedBack => "InProgress (pushed back)",
                    SeedKind.InProgress => "InProgress (active)",
                    _ => t.Status.ToString()
                });
                Inc(r.ByPriority, t.PriorityLevel.ToString());
                Inc(r.ByScope, t.AssignmentScope.ToString());
                Inc(r.ByDepartment, t.AssignedDepartmentId is { } d && Departments.TryGetValue(d, out var n) ? n : "(none)");
                Inc(r.ByCreator, Users.TryGetValue(t.CreatedById, out var c) ? $"{c.Name} ({c.Role})" : t.CreatedById.ToString());
            }
            foreach (var a in Assignments)
                Inc(r.ByAssigneeRole, Users.TryGetValue(a.AssignedUserId, out var u) ? u.Role.ToString() : "?");
            foreach (var rec in Recommendations) Inc(r.ByRecommendationCategory, rec.Category.ToString());
            return r;
        }
    }

    private SeedPlan BuildSeedPlan(ReferenceData data, TaskMaintenanceOptions options, HashSet<Guid> excludedTaskIds)
    {
        var count = options.Count;
        if (count <= 0) throw new ArgumentOutOfRangeException(nameof(options), "Count must be positive.");

        var creators = data.Users.Where(u => CreatorRoles.Contains(u.Role)).ToList();
        var employees = data.Users.Where(u => EmployeeRoles.Contains(u.Role)).ToList();
        if (creators.Count == 0)
            throw new InvalidOperationException("No active Manager or Coordinator accounts exist to create tasks.");
        if (employees.Count == 0)
            throw new InvalidOperationException("No active Dispatcher, Encoder, Courier or Accountant accounts exist to assign tasks.");

        var rng = options.Seed.HasValue ? new Random(options.Seed.Value) : new Random();
        var now = DateTime.SpecifyKind(options.Now ?? DateTime.UtcNow, DateTimeKind.Utc);
        var ctx = new SeedContext(rng, now, data);
        var plan = new SeedPlan { Users = data.UsersById, Departments = data.Departments };

        // Exact-proportion status bag, shuffled, so every status appears and positions are random.
        var kinds = BuildStatusBag(count, rng);

        // Balanced, shuffled rotation so every active employee and creator gets work.
        var employeeQueue = new Rotation<UserRef>(employees, rng);
        var creatorQueue = new Rotation<UserRef>(creators, rng);

        var employeesByDept = employees.Where(e => e.DepartmentId.HasValue)
            .GroupBy(e => e.DepartmentId!.Value)
            .Where(g => data.Departments.ContainsKey(g.Key))
            .ToDictionary(g => g.Key, g => g.ToList());
        var eligibleTeams = data.Teams.Where(t => t.MemberIds.Any(id => data.UsersById.TryGetValue(id, out var u) && EmployeeRoles.Contains(u.Role))).ToList();

        // Active (non-completed) work items; ~12% of them become overdue November tasks.
        var activeKinds = new[] { SeedKind.InProgress, SeedKind.PushedBack, SeedKind.PendingReview };

        foreach (var kind in kinds)
        {
            var creator = creatorQueue.Next();

            // ---- Assignment scope and assignees (TaskService.ValidateAssignmentAsync / ResolveAssignedUserIdsAsync)
            var scopeRoll = rng.NextDouble();
            AssignmentScope scope;
            List<Guid> assignees;
            Guid? teamId = null;
            Guid? departmentId;

            if (scopeRoll < 0.15 && (eligibleTeams.Count > 0 || employeesByDept.Values.Any(v => v.Count >= 2)))
            {
                scope = AssignmentScope.Team;
                if (eligibleTeams.Count > 0)
                {
                    var team = eligibleTeams[rng.Next(eligibleTeams.Count)];
                    teamId = team.Id;
                    departmentId = team.DepartmentId;
                    assignees = OrderEmployeesFirst(team.MemberIds, data);
                }
                else
                {
                    var pool = employeesByDept.Values.Where(v => v.Count >= 2).ToList();
                    var dept = pool[rng.Next(pool.Count)];
                    assignees = dept.OrderBy(_ => rng.Next()).Take(Math.Min(dept.Count, rng.Next(2, 4))).Select(u => u.Id).ToList();
                    departmentId = dept[0].DepartmentId;
                }
            }
            else if (scopeRoll < 0.25 && employeesByDept.Count > 0)
            {
                scope = AssignmentScope.Department;
                var deptIds = employeesByDept.Keys.ToList();
                var deptId = deptIds[rng.Next(deptIds.Count)];
                departmentId = deptId;
                assignees = employeesByDept[deptId].Select(u => u.Id).ToList();
            }
            else
            {
                scope = AssignmentScope.SingleEmployee;
                var employee = employeeQueue.Next();
                assignees = new List<Guid> { employee.Id };
                departmentId = employee.DepartmentId;
            }

            // FR-038: Coordinator-created tasks default to the Coordinator's department.
            if (!departmentId.HasValue && creator.Role == UserRole.Coordinator) departmentId = creator.DepartmentId;
            if (departmentId.HasValue && !data.Departments.ContainsKey(departmentId.Value)) departmentId = null;

            var primary = data.UsersById[assignees[0]];
            var stream = LogisticsTaskCatalog.StreamForRole(primary.Role);
            if (scope != AssignmentScope.SingleEmployee && rng.NextDouble() < 0.25 && departmentId.HasValue)
            {
                // Department-level work sometimes takes the coordination flavor of its department.
                var streams = LogisticsTaskCatalog.StreamsForDepartment(LogisticsTaskCatalog.KindForDepartmentName(data.Departments[departmentId.Value]));
                stream = streams[rng.Next(streams.Length)];
            }

            var overdue = activeKinds.Contains(kind) && rng.NextDouble() < 0.12;
            BuildTask(plan, ctx, kind, overdue, creator, assignees, scope, teamId, departmentId, stream);
        }

        if (excludedTaskIds.Count > 0 && plan.Tasks.Any(t => excludedTaskIds.Contains(t.Id)))
            throw new InvalidOperationException("Generated task id collided with an existing task.");
        return plan;
    }

    private static List<Guid> OrderEmployeesFirst(List<Guid> memberIds, ReferenceData data) =>
        memberIds.OrderBy(id => data.UsersById.TryGetValue(id, out var u) && EmployeeRoles.Contains(u.Role) ? 0 : 1).ToList();

    private static List<SeedKind> BuildStatusBag(int count, Random rng)
    {
        var weights = new (SeedKind Kind, double Share)[]
        {
            (SeedKind.InProgress, 0.18), (SeedKind.PushedBack, 0.08), (SeedKind.NotStarted, 0.14),
            (SeedKind.PendingReview, 0.12), (SeedKind.OnHold, 0.05), (SeedKind.Cancelled, 0.03)
        };
        var bag = new List<SeedKind>(count);
        foreach (var (kind, share) in weights)
            bag.AddRange(Enumerable.Repeat(kind, (int)Math.Round(count * share)));
        while (bag.Count > count) bag.RemoveAt(bag.Count - 1);
        bag.AddRange(Enumerable.Repeat(SeedKind.Completed, count - bag.Count)); // ~40%
        return bag.OrderBy(_ => rng.Next()).ToList();
    }

    private sealed class Rotation<T>
    {
        private readonly List<T> _items;
        private readonly Random _rng;
        private int _index;
        public Rotation(List<T> items, Random rng) { _items = items.ToList(); _rng = rng; Shuffle(); }
        public T Next()
        {
            if (_index >= _items.Count) { Shuffle(); _index = 0; }
            return _items[_index++];
        }
        private void Shuffle()
        {
            for (var i = _items.Count - 1; i > 0; i--)
            {
                var j = _rng.Next(i + 1);
                (_items[i], _items[j]) = (_items[j], _items[i]);
            }
        }
    }

    private sealed class SeedContext
    {
        public SeedContext(Random rng, DateTime now, ReferenceData data)
        {
            Rng = rng;
            Now = now;
            Data = data;
            // The most recent November that has fully ended (November of the current year when run in December).
            var year = now.Month == 12 ? now.Year : now.Year - 1;
            NovStart = new DateTime(year, 11, 1, 0, 0, 0, DateTimeKind.Utc);
            NovEnd = new DateTime(year, 12, 1, 0, 0, 0, DateTimeKind.Utc);
            UpcomingStart = NovEnd.AddDays(-7);
        }
        public Random Rng { get; }
        public DateTime Now { get; }
        public ReferenceData Data { get; }
        public DateTime NovStart { get; }
        public DateTime NovEnd { get; }
        public DateTime UpcomingStart { get; }

        public DateTime Between(DateTime a, DateTime b)
        {
            if (b <= a) return a;
            var ticks = (long)(Rng.NextDouble() * (b - a).Ticks);
            return Truncate(a.AddTicks(ticks));
        }
        public DateTime Nov(int day, int hour = 0) => NovStart.AddDays(day - 1).AddHours(hour);
        public T Pick<T>(IReadOnlyList<T> items) => items[Rng.Next(items.Count)];
        public bool Chance(double p) => Rng.NextDouble() < p;
        // PostgreSQL timestamptz keeps microseconds; trim to whole seconds for clean values.
        public static DateTime Truncate(DateTime d) => new(d.Ticks - d.Ticks % TimeSpan.TicksPerSecond, DateTimeKind.Utc);
    }

    // -----------------------------------------------------------------------------------------
    // One task with its full graph
    // -----------------------------------------------------------------------------------------

    private void BuildTask(SeedPlan plan, SeedContext ctx, SeedKind kind, bool overdue, UserRef creator,
        List<Guid> assignees, AssignmentScope scope, Guid? teamId, Guid? departmentId, WorkStream stream)
    {
        var rng = ctx.Rng;
        var priority = PickPriority(rng);
        var template = ctx.Pick(LogisticsTaskCatalog.Templates[stream]);
        var hub = ctx.Pick(LogisticsTaskCatalog.Hubs);
        var hub2 = ctx.Pick(LogisticsTaskCatalog.Hubs.Where(h => h != hub).ToList());
        var client = ctx.Pick(LogisticsTaskCatalog.Clients);
        var qty = stream switch
        {
            WorkStream.Dispatch => rng.Next(2, 13),
            WorkStream.Billing or WorkStream.Coordination => rng.Next(8, 61),
            _ => rng.Next(12, 181)
        };

        // ---- Unique title with an operational reference.
        string reference, title;
        var attempts = 0;
        do
        {
            reference = $"{LogisticsTaskCatalog.HubCodes[hub]}-{rng.Next(1000, 10000)}";
            title = Fill(template.Title, hub, hub2, client, qty, reference) + $" · Ref {reference}";
            if (title.Length > 150) title = title[..150].TrimEnd();
            if (++attempts > 200) throw new InvalidOperationException("Could not generate a unique task title.");
        } while (!ctx.Data.Titles.Add(title));

        string taskNumber;
        do { taskNumber = TaskNumberGenerator.Generate(8); } while (!ctx.Data.TaskNumbers.Add(taskNumber));

        string F(string text) => Fill(text, hub, hub2, client, qty, reference);

        // ---- Dates
        var (createdAt, deadline, updatedAt, late) = PickDates(ctx, kind, overdue, priority);

        var task = new StarsTask
        {
            Id = Guid.NewGuid(),
            TaskNumber = taskNumber,
            Title = title,
            Description = Limit(F(template.Description), 2000),
            PriorityLevel = priority,
            Classification = rng.NextDouble() < 0.65 ? TaskClassification.RoutineDailyTask : TaskClassification.SpecialTask,
            AssignmentScope = scope,
            Deadline = deadline,
            IsSLALocked = priority == PriorityLevel.Urgent,
            IsConfidential = false,
            CreatedById = creator.Id,
            AssignedDepartmentId = departmentId,
            TeamId = scope == AssignmentScope.Team ? teamId : null,
            CreatedAt = createdAt,
            UpdatedAt = updatedAt
        };
        plan.Tasks.Add(task);
        plan.Kinds[task.Id] = kind;
        if (overdue) plan.OverdueIds.Add(task.Id);
        if (late) plan.LateIds.Add(task.Id);

        var primaryId = assignees[0];
        var rework = kind == SeedKind.Completed && ctx.Chance(0.10);
        if (rework) plan.ReworkIds.Add(task.Id);
        string? pushBack = null;

        switch (kind)
        {
            case SeedKind.Completed:
                task.Status = TaskStatus.Completed;
                task.IsApproved = true;
                task.ProgressNotes = F(template.Completion);
                task.ReviewRemarks = ctx.Pick(LogisticsTaskCatalog.ReviewRemarks);
                break;
            case SeedKind.InProgress:
                task.Status = TaskStatus.InProgress;
                task.ProgressNotes = F(template.ProgressNote);
                break;
            case SeedKind.PushedBack:
                task.Status = TaskStatus.InProgress;
                task.IsApproved = false;
                pushBack = ctx.Pick(LogisticsTaskCatalog.PushBackComments[stream]);
                task.PushBackComment = pushBack;
                task.ReviewRemarks = pushBack;
                task.ProgressNotes = F(template.ProgressNote);
                break;
            case SeedKind.NotStarted:
                task.Status = TaskStatus.NotStarted;
                break;
            case SeedKind.PendingReview:
                task.Status = TaskStatus.DonePendingReview;
                task.ProgressNotes = F(template.Completion);
                break;
            case SeedKind.OnHold:
                task.Status = TaskStatus.OnHold;
                task.PreviousStatus = ctx.Chance(0.5) ? TaskStatus.NotStarted : TaskStatus.InProgress;
                task.HoldReason = ctx.Pick(LogisticsTaskCatalog.HoldReasons);
                task.HeldAt = updatedAt;
                if (task.PreviousStatus == TaskStatus.InProgress) task.ProgressNotes = F(template.ProgressNote);
                break;
            case SeedKind.Cancelled:
                task.Status = TaskStatus.Cancelled;
                task.PreviousStatus = ctx.Chance(0.6) ? TaskStatus.NotStarted : TaskStatus.InProgress;
                task.CancellationReason = ctx.Pick(LogisticsTaskCatalog.CancellationReasons);
                break;
        }
        task.SlaRiskLevel = PickSlaRisk(task, kind, overdue, late, ctx.Now);

        // ---- Assignments (unique per task/user)
        foreach (var userId in assignees.Distinct())
        {
            plan.Assignments.Add(new TaskAssignment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AssignedUserId = userId,
                AssignedAt = createdAt,
                CompletionPercentage = kind switch
                {
                    SeedKind.Completed or SeedKind.PendingReview => 100,
                    SeedKind.InProgress => rng.Next(20, 86),
                    SeedKind.PushedBack => rng.Next(40, 81),
                    SeedKind.OnHold => task.PreviousStatus == TaskStatus.InProgress ? rng.Next(10, 51) : 0,
                    SeedKind.Cancelled => task.PreviousStatus == TaskStatus.InProgress ? rng.Next(10, 41) : 0,
                    _ => 0
                }
            });
        }

        // ---- Audit trail (same descriptions/values TaskService and TaskWorkflowService write)
        var end = updatedAt ?? ctx.Now.AddMinutes(-5);
        AddAudit(plan, creator.Id, AuditActionType.Create, task.Id, createdAt, $"Task '{task.Title}' created");
        var timeline = SortedTimes(ctx, createdAt.AddMinutes(10), end.AddMinutes(-1), 6);
        void Status(Guid user, DateTime at, TaskStatus from, TaskStatus to, string? description = null) =>
            AddAudit(plan, user, AuditActionType.StatusChange, task.Id, at,
                description ?? $"Task status changed from {from} to {to}", from.ToString(), to.ToString());

        switch (kind)
        {
            case SeedKind.Completed:
                Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                Status(primaryId, timeline[1], TaskStatus.InProgress, TaskStatus.DonePendingReview);
                if (rework)
                {
                    Status(creator.Id, timeline[2], TaskStatus.DonePendingReview, TaskStatus.InProgress,
                        "Task status changed from DonePendingReview to InProgress (returned for rework)");
                    Status(primaryId, timeline[3], TaskStatus.InProgress, TaskStatus.DonePendingReview);
                }
                Status(creator.Id, updatedAt!.Value, TaskStatus.DonePendingReview, TaskStatus.Completed,
                    "Task status changed from DonePendingReview to Completed (approved)");
                break;
            case SeedKind.InProgress:
                Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                break;
            case SeedKind.PushedBack:
                Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                Status(primaryId, timeline[2], TaskStatus.InProgress, TaskStatus.DonePendingReview);
                Status(creator.Id, updatedAt!.Value, TaskStatus.DonePendingReview, TaskStatus.InProgress,
                    "Task status changed from DonePendingReview to InProgress (returned for rework)");
                break;
            case SeedKind.PendingReview:
                Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                Status(primaryId, updatedAt!.Value, TaskStatus.InProgress, TaskStatus.DonePendingReview);
                break;
            case SeedKind.OnHold:
                if (task.PreviousStatus == TaskStatus.InProgress)
                    Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                Status(creator.Id, task.HeldAt!.Value, task.PreviousStatus!.Value, TaskStatus.OnHold,
                    $"Task placed on hold. Reason: {task.HoldReason}");
                break;
            case SeedKind.Cancelled:
                if (task.PreviousStatus == TaskStatus.InProgress)
                    Status(primaryId, timeline[0], TaskStatus.NotStarted, TaskStatus.InProgress);
                Status(creator.Id, updatedAt!.Value, task.PreviousStatus!.Value, TaskStatus.Cancelled,
                    $"Task cancelled. Reason: {task.CancellationReason}");
                break;
        }

        // ---- Task attachments (~60% of tasks, 1-2 each, uploaded by the creator)
        var attachmentCount = 0;
        if (ctx.Chance(0.60))
        {
            var specs = LogisticsTaskCatalog.Attachments[stream].OrderBy(_ => rng.Next()).Take(rng.Next(1, 3)).ToList();
            foreach (var spec in specs)
            {
                var at = ctx.Between(createdAt.AddMinutes(2), Min(createdAt.AddMinutes(45), end));
                var att = new TaskAttachment
                {
                    Id = Guid.NewGuid(),
                    TaskId = task.Id,
                    FileName = $"{spec.FileStem}_{reference}{spec.Extension}",
                    FileType = spec.Extension,
                    Description = spec.Description,
                    UploadedById = creator.Id,
                    CreatedAt = at
                };
                att.FilePath = StageFile(plan, Path.Combine(_uploadRoot, task.Id.ToString()), spec.Extension, out var size);
                att.FileSize = size;
                plan.Attachments.Add(att);
                AddAudit(plan, creator.Id, AuditActionType.Upload, att.Id, at,
                    $"File '{att.FileName}' uploaded to task {task.Id}", targetEntity: "TaskAttachment");
                attachmentCount++;
            }
        }

        // ---- Creator <-> assignee conversation (~82% of tasks)
        var threadLength = 0;
        if (ctx.Chance(0.82))
            threadLength = AddConversation(plan, ctx, task, kind, stream, creator.Id, assignees, pushBack, end, F);

        // ---- Recommendation for completed tasks (~80%), category chosen from what actually happened
        if (kind == SeedKind.Completed && ctx.Chance(0.80))
        {
            var candidates = new List<RecommendationCategory>();
            if (!late) candidates.Add(RecommendationCategory.Timeliness);
            if (!late && !rework && attachmentCount > 0) candidates.Add(RecommendationCategory.WorkQuality);
            if (threadLength >= 3) candidates.Add(RecommendationCategory.Communication);
            if (late || priority == PriorityLevel.Urgent || scope != AssignmentScope.SingleEmployee) candidates.Add(RecommendationCategory.Other);
            if (candidates.Count == 0) candidates.Add(RecommendationCategory.Other);
            var category = ctx.Pick(candidates);

            var recAt = ctx.Between(updatedAt!.Value.AddMinutes(30), Min(updatedAt.Value.AddHours(10), ctx.NovEnd.AddMinutes(-1)));
            if (recAt <= updatedAt.Value) recAt = updatedAt.Value.AddMinutes(1);
            plan.Recommendations.Add(new Recommendation
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AssigneeId = primaryId,
                CoordinatorId = creator.Id,
                Category = category,
                Notes = Limit(F(ctx.Pick(LogisticsTaskCatalog.RecommendationNotes[category])), 1000),
                CreatedAt = recAt
            });
        }

        EnsureClean(task.Title, task.Description, task.ProgressNotes, task.ReviewRemarks, task.PushBackComment,
            task.HoldReason, task.CancellationReason);
        EnsureClean(plan.Attachments.Where(a => a.TaskId == task.Id).Select(a => a.FileName).ToArray());
        EnsureClean(plan.Recommendations.Where(r => r.TaskId == task.Id).Select(r => r.Notes).ToArray());
        if (task.Title.StartsWith("[Pre-Delivery]", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Seeded titles must not start with [Pre-Delivery].");
    }

    private int AddConversation(SeedPlan plan, SeedContext ctx, StarsTask task, SeedKind kind, WorkStream stream,
        Guid creatorId, List<Guid> assignees, string? pushBack, DateTime end, Func<string, string> fill)
    {
        // (isCreator, text) turns; some kinds keep the opening turns, others the closing ones.
        var C = true; var A = false;
        var ack = LogisticsTaskCatalog.AssigneeAck[stream];
        (bool, string)[] turns;
        bool keepTail;
        int min, max;
        switch (kind)
        {
            case SeedKind.Completed:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(ack)), (C, ctx.Pick(LogisticsTaskCatalog.CreatorInstruction)),
                                (A, ctx.Pick(LogisticsTaskCatalog.AssigneeSubmitted)), (C, ctx.Pick(LogisticsTaskCatalog.CreatorApproval)) };
                keepTail = false; min = 2; max = 5; break;
            case SeedKind.PendingReview:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(ack)), (C, ctx.Pick(LogisticsTaskCatalog.CreatorInstruction)),
                                (A, ctx.Pick(LogisticsTaskCatalog.AssigneeSubmitted)) };
                keepTail = false; min = 2; max = 4; break;
            case SeedKind.InProgress:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(ack)), (C, ctx.Pick(LogisticsTaskCatalog.CreatorInstruction)),
                                (A, ctx.Pick(LogisticsTaskCatalog.AssigneeProgress)), (A, task.ProgressNotes ?? ctx.Pick(LogisticsTaskCatalog.AssigneeProgress)) };
                keepTail = false; min = 2; max = 5; break;
            case SeedKind.PushedBack:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(LogisticsTaskCatalog.AssigneeSubmitted)),
                                (C, pushBack!), (A, ctx.Pick(LogisticsTaskCatalog.AssigneeReworkAck)) };
                keepTail = true; min = 3; max = 4; break;
            case SeedKind.OnHold:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(ack)),
                                (C, ctx.Pick(LogisticsTaskCatalog.CreatorHoldNote).Replace("{reason}", task.HoldReason)), (A, ctx.Pick(LogisticsTaskCatalog.AssigneeHoldAck)) };
                keepTail = true; min = 2; max = 4; break;
            case SeedKind.Cancelled:
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(ack)),
                                (C, ctx.Pick(LogisticsTaskCatalog.CreatorCancelNote).Replace("{reason}", task.CancellationReason)) };
                keepTail = true; min = 2; max = 3; break;
            default: // NotStarted
                turns = new[] { (C, ctx.Pick(LogisticsTaskCatalog.CreatorKickoff)), (A, ctx.Pick(LogisticsTaskCatalog.AssigneeReady)),
                                (C, ctx.Pick(LogisticsTaskCatalog.CreatorInstruction)) };
                keepTail = false; min = 2; max = 3; break;
        }

        var n = ctx.Rng.Next(min, max + 1);
        var chosen = keepTail ? turns[^n..] : turns[..n];
        var times = SortedTimes(ctx, task.CreatedAt.AddMinutes(5), end, n);

        for (var i = 0; i < n; i++)
        {
            var (isCreator, text) = chosen[i];
            var author = isCreator ? creatorId : assignees[ctx.Rng.Next(assignees.Count)];
            var comment = new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AuthorId = author,
                Content = Limit(fill(text), 1000),
                IsDeleted = false,
                CreatedAt = times[i]
            };
            EnsureClean(comment.Content);
            plan.Comments.Add(comment);

            if (ctx.Chance(0.15))
            {
                var spec = ctx.Pick(LogisticsTaskCatalog.CommentAttachments);
                var path = StageFile(plan, Path.Combine(_uploadRoot, "comments", task.Id.ToString()), spec.Extension, out var size);
                plan.CommentAttachments.Add(new TaskCommentAttachment
                {
                    Id = Guid.NewGuid(),
                    CommentId = comment.Id,
                    FilePath = path,
                    FileName = $"{spec.FileStem}_{task.TaskNumber}{spec.Extension}",
                    FileSize = size,
                    FileType = spec.Extension,
                    CreatedAt = comment.CreatedAt
                });
            }
        }
        return n;
    }

    // -----------------------------------------------------------------------------------------
    // Rules: priority, dates, SLA risk
    // -----------------------------------------------------------------------------------------

    private static PriorityLevel PickPriority(Random rng)
    {
        var r = rng.NextDouble();
        return r < 0.12 ? PriorityLevel.Urgent : r < 0.40 ? PriorityLevel.High : r < 0.80 ? PriorityLevel.Medium : PriorityLevel.Low;
    }

    /// <summary>SLA window per priority (TaskService: Urgent = exactly 24h and SLA-locked).</summary>
    private static TimeSpan SlaWindow(Random rng, PriorityLevel p) => p switch
    {
        PriorityLevel.Urgent => TimeSpan.FromHours(24),
        PriorityLevel.High => TimeSpan.FromHours(48),
        PriorityLevel.Medium => TimeSpan.FromHours(rng.Next(72, 121)),
        _ => TimeSpan.FromHours(rng.Next(120, 241))
    };

    private static (DateTime CreatedAt, DateTime Deadline, DateTime? UpdatedAt, bool Late) PickDates(
        SeedContext ctx, SeedKind kind, bool overdue, PriorityLevel priority)
    {
        var rng = ctx.Rng;
        var now = ctx.Now;
        var novCap = ctx.Nov(29, 18);

        DateTime NovDeadline(DateTime created)
        {
            var d = created + SlaWindow(rng, priority);
            if (priority != PriorityLevel.Urgent && d > novCap) d = Max(novCap, created.AddHours(12));
            return SeedContext.Truncate(d);
        }

        switch (kind)
        {
            case SeedKind.Completed:
            {
                var created = ctx.Between(ctx.Nov(1, 6), ctx.Nov(26, 18));
                var deadline = NovDeadline(created);
                var late = ctx.Chance(0.18);
                DateTime done;
                if (late)
                {
                    done = ctx.Between(deadline.AddHours(1), Min(deadline.AddHours(30), ctx.NovEnd.AddMinutes(-90)));
                    if (done <= deadline) late = false;
                }
                else done = default;
                if (!late) done = ctx.Between(created + (deadline - created) * 0.35, deadline.AddMinutes(-15));
                return (created, deadline, done, late);
            }

            case SeedKind.OnHold:
            {
                var created = ctx.Between(ctx.Nov(5, 6), ctx.Nov(25, 18));
                var deadline = NovDeadline(created);
                var held = ctx.Between(created.AddHours(2), Min(deadline, ctx.NovEnd.AddMinutes(-1)));
                return (created, deadline, held, false);
            }

            case SeedKind.Cancelled:
            {
                var created = ctx.Between(ctx.Nov(5, 6), ctx.Nov(27, 18));
                var deadline = NovDeadline(created);
                var cancelled = ctx.Between(created.AddHours(1), Min(deadline, ctx.NovEnd.AddMinutes(-1)));
                return (created, deadline, cancelled, false);
            }
        }

        // Active / upcoming work.
        if (overdue)
        {
            var created = ctx.Between(ctx.Nov(15, 6), ctx.Nov(27, 18));
            var deadline = priority == PriorityLevel.Urgent
                ? created.AddHours(24)
                : SeedContext.Truncate(Min(created.AddHours(rng.Next(48, 121)), ctx.NovEnd.AddHours(-2)));
            var updated = ctx.Between(created.AddHours(2), now.AddMinutes(-30));
            return (created, deadline, updated, false);
        }

        DateTime createdAt, deadlineAt;
        if (priority == PriorityLevel.Urgent)
        {
            // Created within the last day so the 24h SLA deadline is still ahead.
            createdAt = ctx.Between(now.AddHours(-20), now.AddHours(-2));
            deadlineAt = createdAt.AddHours(24);
        }
        else
        {
            createdAt = ctx.Between(Min(ctx.UpcomingStart, now.AddHours(-3)), now.AddHours(-2));
            var days = priority switch
            {
                PriorityLevel.High => rng.Next(1, 5),
                PriorityLevel.Medium => rng.Next(3, 11),
                _ => rng.Next(7, 22)
            };
            deadlineAt = SeedContext.Truncate(now.Date.AddDays(days).AddHours(rng.Next(9, 18)));
            if (deadlineAt <= now) deadlineAt = deadlineAt.AddDays(1);
        }

        DateTime? updatedAt = kind == SeedKind.NotStarted ? null : ctx.Between(createdAt.AddMinutes(30), now.AddMinutes(-5));
        return (createdAt, deadlineAt, updatedAt, false);
    }

    private static SlaRiskLevel PickSlaRisk(StarsTask task, SeedKind kind, bool overdue, bool late, DateTime now)
    {
        switch (kind)
        {
            case SeedKind.Completed:
                return late ? SlaRiskLevel.High : task.PriorityLevel == PriorityLevel.Urgent ? SlaRiskLevel.Medium : SlaRiskLevel.Low;
            case SeedKind.OnHold:
                return SlaRiskLevel.Medium;
            case SeedKind.Cancelled:
                return SlaRiskLevel.Low;
        }
        if (overdue) return SlaRiskLevel.High;
        var hoursLeft = (task.Deadline - now).TotalHours;
        var level = hoursLeft < 24 ? SlaRiskLevel.High : hoursLeft < 72 ? SlaRiskLevel.Medium : SlaRiskLevel.Low;
        if (kind == SeedKind.PushedBack && level < SlaRiskLevel.High) level++;
        return level;
    }

    // -----------------------------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------------------------

    private readonly AttachmentTemplateFactory _files = new();

    private string StageFile(SeedPlan plan, string directory, string extension, out long size)
    {
        var bytes = _files.GetPayload(extension);
        var path = Path.Combine(directory, $"{Guid.NewGuid()}{extension}");
        plan.Files.Add((path, bytes));
        size = bytes.LongLength;
        return path;
    }

    private static async Task WriteFilesAsync(List<(string Path, byte[] Bytes)> files, List<string> written, CancellationToken ct)
    {
        foreach (var dir in files.Select(f => Path.GetDirectoryName(f.Path)!).Distinct(StringComparer.OrdinalIgnoreCase))
            Directory.CreateDirectory(dir);

        var gate = new object();
        await Parallel.ForEachAsync(files, new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct }, async (f, token) =>
        {
            await File.WriteAllBytesAsync(f.Path, f.Bytes, token);
            lock (gate) written.Add(f.Path);
        });
    }

    private static void AddAudit(SeedPlan plan, Guid userId, AuditActionType action, Guid targetId, DateTime at,
        string description, string? oldValue = null, string? newValue = null, string targetEntity = "Task")
    {
        plan.AuditLogs.Add(new AuditLog
        {
            Id = Guid.NewGuid(),
            UserId = userId,
            ActionType = action,
            Timestamp = at,
            TargetEntity = targetEntity,
            TargetEntityId = targetId,
            Description = Limit(description, 500),
            Module = Module,
            OldValue = oldValue,
            NewValue = newValue
        });
    }

    /// <summary>n strictly increasing times inside (from, to).</summary>
    private static List<DateTime> SortedTimes(SeedContext ctx, DateTime from, DateTime to, int n)
    {
        if (to <= from) to = from.AddMinutes(n + 1);
        var list = Enumerable.Range(0, n).Select(_ => ctx.Between(from, to)).OrderBy(t => t).ToList();
        for (var i = 1; i < list.Count; i++)
            if (list[i] <= list[i - 1]) list[i] = list[i - 1].AddSeconds(30);
        return list;
    }

    private static string Fill(string text, string hub, string hub2, string client, int qty, string reference) =>
        text.Replace("{hub}", hub).Replace("{hub2}", hub2).Replace("{client}", client)
            .Replace("{qty}", qty.ToString()).Replace("{ref}", reference);

    private static string Limit(string text, int max) => text.Length <= max ? text : text[..max];

    private static void EnsureClean(params string?[] values)
    {
        foreach (var v in values)
        {
            if (v is null) continue;
            if (v.Contains("test", StringComparison.OrdinalIgnoreCase) || v.Contains("dummy", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"Seed text contains a forbidden placeholder word: \"{v}\"");
        }
    }

    private static DateTime Min(DateTime a, DateTime b) => a < b ? a : b;
    private static DateTime Max(DateTime a, DateTime b) => a > b ? a : b;
}
