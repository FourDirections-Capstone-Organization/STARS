using System.Diagnostics;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Email;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;
using Task = System.Threading.Tasks.Task;

namespace Backend.Tests.Notifications;

/// <summary>
/// Canonical notification categories, server-side filtering / search / counts, the corrected producers
/// (PushBack, Announcement) and the bulk mark-all-read. Edge cases EC-1, EC-6 and EC-7 of
/// docs/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md.
/// </summary>
public class NotificationCategoryFilteringTests
{
    private static AppDbContext CreateDb() =>
        new(new DbContextOptionsBuilder<AppDbContext>()
            .UseInMemoryDatabase(Guid.NewGuid().ToString())
            .Options);

    private static NotificationService CreateService(AppDbContext db) =>
        new(db, Mock.Of<IEmailService>(), Mock.Of<IAuditLogService>(), NullLogger<NotificationService>.Instance);

    private static async Task<User> SeedUserAsync(AppDbContext db, string email = "recipient@example.com")
    {
        var user = new User
        {
            Id = Guid.NewGuid(),
            Email = email,
            FirstName = "Re",
            LastName = "Cipient",
            PasswordHash = "h",
            Role = UserRole.Coordinator
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        return user;
    }

    private static Notification Make(
        Guid recipientId, NotificationType type, string title = "Title", string message = "Message",
        bool isRead = false, DateTime? createdAt = null, Guid? relatedTaskId = null) =>
        new()
        {
            Id = Guid.NewGuid(),
            RecipientId = recipientId,
            Type = type,
            Title = title,
            Message = message,
            IsRead = isRead,
            RelatedTaskId = relatedTaskId,
            CreatedAt = createdAt ?? DateTime.UtcNow
        };

    /// <summary>One unread notification for every NotificationType value (0..11).</summary>
    private static async Task SeedOnePerTypeAsync(AppDbContext db, Guid recipientId)
    {
        foreach (var type in Enum.GetValues<NotificationType>())
            db.Notifications.Add(Make(recipientId, type, $"{type} title"));
        await db.SaveChangesAsync();
    }

    // ── Taxonomy ─────────────────────────────────────────────────────────────

    [Fact]
    public void NotificationType_AppendsAnnouncementAndSecurityAlert_WithoutRenumberingExistingValues()
    {
        Assert.Equal(0, (int)NotificationType.TaskAssigned);
        Assert.Equal(4, (int)NotificationType.PushBack);
        Assert.Equal(9, (int)NotificationType.TemplateTaskUnassigned);
        Assert.Equal(10, (int)NotificationType.Announcement);
        Assert.Equal(11, (int)NotificationType.SecurityAlert);
    }

    [Fact]
    public void CategoryMapper_EveryNotificationType_BelongsToExactlyOneCategory()
    {
        foreach (var type in Enum.GetValues<NotificationType>())
        {
            var owners = NotificationCategoryMapper.CategoryKeys
                .Where(key =>
                {
                    NotificationCategoryMapper.TryGetTypes(key, out var types);
                    return types!.Contains(type);
                })
                .ToList();

            Assert.True(owners.Count == 1, $"{type} belongs to {owners.Count} categories");
            Assert.Equal(owners[0], NotificationCategoryMapper.GetCategory(type));
        }
    }

    [Fact]
    public void CategoryMapper_HasEightKeys_AndNoGhostCategory()
    {
        Assert.Equal(
            new[] { "security", "overdue", "deadline", "review", "assigned", "update", "completed", "announcement" },
            NotificationCategoryMapper.CategoryKeys);

        foreach (var key in NotificationCategoryMapper.CategoryKeys)
        {
            Assert.True(NotificationCategoryMapper.TryGetTypes(key, out var types));
            Assert.NotEmpty(types!);
        }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("  ")]
    [InlineData("all")]
    [InlineData("ALL")]
    public void CategoryMapper_AllOrBlank_MeansNoFilter(string? category)
    {
        Assert.True(NotificationCategoryMapper.TryGetTypes(category, out var types));
        Assert.Null(types);
    }

    [Fact]
    public void CategoryMapper_UnknownCategory_IsRejected()
    {
        Assert.False(NotificationCategoryMapper.TryGetTypes("ghost", out _));
    }

    [Fact]
    public void CategoryMapper_LegacyRows_AreClassifiedByTitle()
    {
        Assert.Equal("review", NotificationCategoryMapper.GetCategory(NotificationType.TaskUpdated, "Task Returned for Rework"));
        Assert.Equal("update", NotificationCategoryMapper.GetCategory(NotificationType.TaskUpdated, "Task Updated"));

        Assert.Equal("announcement", NotificationCategoryMapper.GetCategory(NotificationType.TaskAssigned, "Announcement: Holiday"));
        Assert.Equal("announcement", NotificationCategoryMapper.GetCategory(NotificationType.TaskAssigned, "[URGENT] Outage"));
        Assert.Equal("announcement", NotificationCategoryMapper.GetCategory(NotificationType.TaskAssigned, "[IMPORTANT] Policy"));

        // A real assignment keeps its category, even with an announcement-looking title
        Assert.Equal("assigned", NotificationCategoryMapper.GetCategory(NotificationType.TaskAssigned, "Announcement: Holiday", Guid.NewGuid()));
        Assert.Equal("assigned", NotificationCategoryMapper.GetCategory(NotificationType.TaskAssigned, "New Task Assigned"));
    }

    // ── Category filter ──────────────────────────────────────────────────────

    [Theory]
    [InlineData("security", new[] { NotificationType.SecurityAlert })]
    [InlineData("overdue", new[] { NotificationType.TaskOverdue })]
    [InlineData("deadline", new[] { NotificationType.DeadlineWarning })]
    [InlineData("review", new[] { NotificationType.PushBack })]
    [InlineData("assigned", new[] { NotificationType.TaskAssigned, NotificationType.TemplateTaskUnassigned })]
    [InlineData("update", new[] { NotificationType.TaskUpdated, NotificationType.TaskCancelled, NotificationType.TaskResumed, NotificationType.TaskOnHold })]
    [InlineData("completed", new[] { NotificationType.TaskCompleted })]
    [InlineData("announcement", new[] { NotificationType.Announcement })]
    public async Task GetByRecipientAsync_EachCategory_ReturnsOnlyItsTypes(string category, NotificationType[] expected)
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        await SeedOnePerTypeAsync(db, user.Id);

        var result = await CreateService(db).GetByRecipientAsync(user.Id, category: category);

        Assert.True(result.IsSuccess);
        Assert.Equal(expected.Length, result.Data!.TotalCount);
        Assert.Equal(expected.OrderBy(t => t), result.Data.Items.Select(i => i.Type).OrderBy(t => t));
    }

    [Fact]
    public async Task GetByRecipientAsync_AllCategory_ReturnsEveryType()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        await SeedOnePerTypeAsync(db, user.Id);
        var service = CreateService(db);

        foreach (var all in new string?[] { null, "all" })
        {
            var result = await service.GetByRecipientAsync(user.Id, pageSize: 50, category: all);
            Assert.Equal(Enum.GetValues<NotificationType>().Length, result.Data!.TotalCount);
        }
    }

    [Fact]
    public async Task GetByRecipientAsync_UnknownCategory_Fails()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);

        var result = await CreateService(db).GetByRecipientAsync(user.Id, category: "ghost");

        Assert.False(result.IsSuccess);
        Assert.Contains("ghost", result.Message);
    }

    [Fact]
    public async Task GetByRecipientAsync_OnlyReturnsTheRecipientsOwnNotifications()
    {
        await using var db = CreateDb();
        var me = await SeedUserAsync(db, "me@example.com");
        var other = await SeedUserAsync(db, "other@example.com");
        db.Notifications.AddRange(
            Make(me.Id, NotificationType.SecurityAlert),
            Make(other.Id, NotificationType.SecurityAlert),
            Make(other.Id, NotificationType.SecurityAlert));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(me.Id, category: "security", includeCounts: true);

        Assert.Equal(1, result.Data!.TotalCount);
        Assert.Equal(1, result.Data.Summary!.CategoryCounts["security"]);
        Assert.Equal(1, result.Data.Summary.TotalCount);
    }

    // EC-1: the match lives on a later page of the unfiltered feed
    [Fact]
    public async Task GetByRecipientAsync_MatchOnPageFourOfUnfilteredFeed_IsOnPageOneWhenFiltered()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        var now = DateTime.UtcNow;

        // The deadline warning and the security alert are the two oldest rows of 50
        db.Notifications.Add(Make(user.Id, NotificationType.DeadlineWarning, createdAt: now.AddDays(-30)));
        db.Notifications.Add(Make(user.Id, NotificationType.SecurityAlert, createdAt: now.AddDays(-29)));
        for (var i = 0; i < 48; i++)
            db.Notifications.Add(Make(user.Id, NotificationType.TaskUpdated, createdAt: now.AddMinutes(-i)));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var unfilteredPage1 = await service.GetByRecipientAsync(user.Id, 1, 10);
        Assert.DoesNotContain(unfilteredPage1.Data!.Items, i => i.Type == NotificationType.DeadlineWarning);
        Assert.Equal(50, unfilteredPage1.Data.TotalCount);

        var deadline = await service.GetByRecipientAsync(user.Id, 1, 10, category: "deadline");
        Assert.Equal(1, deadline.Data!.TotalCount);
        Assert.Equal(NotificationType.DeadlineWarning, Assert.Single(deadline.Data.Items).Type);

        var security = await service.GetByRecipientAsync(user.Id, 1, 10, category: "security");
        Assert.Equal(1, security.Data!.TotalCount);
        Assert.Equal(NotificationType.SecurityAlert, Assert.Single(security.Data.Items).Type);
    }

    // ── isRead / dates / search ──────────────────────────────────────────────

    [Fact]
    public async Task GetByRecipientAsync_IsReadFilter_SplitsReadAndUnread()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.TaskUpdated, isRead: true),
            Make(user.Id, NotificationType.TaskUpdated, isRead: true),
            Make(user.Id, NotificationType.TaskUpdated, isRead: false));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var unread = await service.GetByRecipientAsync(user.Id, isRead: false);
        var read = await service.GetByRecipientAsync(user.Id, isRead: true);
        var both = await service.GetByRecipientAsync(user.Id, isRead: null);

        Assert.Equal(1, unread.Data!.TotalCount);
        Assert.All(unread.Data.Items, i => Assert.False(i.IsRead));
        Assert.Equal(2, read.Data!.TotalCount);
        Assert.All(read.Data.Items, i => Assert.True(i.IsRead));
        Assert.Equal(3, both.Data!.TotalCount);
    }

    [Fact]
    public async Task GetByRecipientAsync_DateFromAndDateTo_BoundTheFeed()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        var now = DateTime.UtcNow;
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.TaskUpdated, "recent", createdAt: now.AddHours(-2)),
            Make(user.Id, NotificationType.TaskUpdated, "week", createdAt: now.AddDays(-5)),
            Make(user.Id, NotificationType.TaskUpdated, "old", createdAt: now.AddDays(-40)));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var last24h = await service.GetByRecipientAsync(user.Id, dateFrom: now.AddHours(-24));
        Assert.Equal(new[] { "recent" }, last24h.Data!.Items.Select(i => i.Title));

        var last30d = await service.GetByRecipientAsync(user.Id, dateFrom: now.AddDays(-30));
        Assert.Equal(2, last30d.Data!.TotalCount);

        var window = await service.GetByRecipientAsync(user.Id, dateFrom: now.AddDays(-10), dateTo: now.AddDays(-1));
        Assert.Equal(new[] { "week" }, window.Data!.Items.Select(i => i.Title));
    }

    [Fact]
    public async Task GetByRecipientAsync_Search_MatchesTitleOrMessageCaseInsensitively()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.TaskUpdated, "Invoice ready", "Nothing here"),
            Make(user.Id, NotificationType.TaskUpdated, "Other", "Please check the INVOICE totals"),
            Make(user.Id, NotificationType.TaskUpdated, "Unrelated", "Unrelated"));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var result = await service.GetByRecipientAsync(user.Id, search: "  invoice ");

        Assert.Equal(2, result.Data!.TotalCount);
        Assert.DoesNotContain(result.Data.Items, i => i.Title == "Unrelated");

        var none = await service.GetByRecipientAsync(user.Id, search: "no-such-text");
        Assert.Equal(0, none.Data!.TotalCount);
        Assert.Empty(none.Data.Items);
    }

    [Fact]
    public async Task GetByRecipientAsync_VeryLongSearch_IsTruncatedAndDoesNotThrow()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.Add(Make(user.Id, NotificationType.TaskUpdated));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(user.Id, search: new string('x', 5000));

        Assert.True(result.IsSuccess);
        Assert.Equal(0, result.Data!.TotalCount);
    }

    [Fact]
    public async Task GetByRecipientAsync_CombinesCategoryReadStateAndSearch()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.TaskOverdue, "Overdue: Alpha", isRead: false),
            Make(user.Id, NotificationType.TaskOverdue, "Overdue: Alpha old", isRead: true),
            Make(user.Id, NotificationType.TaskOverdue, "Overdue: Beta", isRead: false),
            Make(user.Id, NotificationType.DeadlineWarning, "Alpha deadline", isRead: false));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(
            user.Id, category: "overdue", isRead: false, search: "alpha");

        Assert.Equal("Overdue: Alpha", Assert.Single(result.Data!.Items).Title);
        Assert.Equal(1, result.Data.TotalCount);
    }

    // ── Pagination ───────────────────────────────────────────────────────────

    [Fact]
    public async Task GetByRecipientAsync_Pagination_IsNewestFirstWithStableTotals()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        var now = DateTime.UtcNow;
        for (var i = 0; i < 25; i++)
            db.Notifications.Add(Make(user.Id, NotificationType.SecurityAlert, $"n{i:D2}", createdAt: now.AddMinutes(-i)));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var p1 = await service.GetByRecipientAsync(user.Id, 1, 10, category: "security");
        var p2 = await service.GetByRecipientAsync(user.Id, 2, 10, category: "security");
        var p3 = await service.GetByRecipientAsync(user.Id, 3, 10, category: "security");
        var p4 = await service.GetByRecipientAsync(user.Id, 4, 10, category: "security");

        Assert.All(new[] { p1, p2, p3, p4 }, p => Assert.Equal(25, p.Data!.TotalCount));
        Assert.Equal(10, p1.Data!.Items.Count());
        Assert.Equal(10, p2.Data!.Items.Count());
        Assert.Equal(5, p3.Data!.Items.Count());
        Assert.Empty(p4.Data!.Items);
        Assert.Equal("n00", p1.Data.Items.First().Title);
        Assert.Equal("n24", p3.Data.Items.Last().Title);

        var ids = p1.Data.Items.Concat(p2.Data.Items).Concat(p3.Data.Items).Select(i => i.Id).ToList();
        Assert.Equal(25, ids.Distinct().Count());
    }

    [Fact]
    public async Task GetByRecipientAsync_PageSizeAndNumber_AreClamped()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        for (var i = 0; i < 150; i++)
            db.Notifications.Add(Make(user.Id, NotificationType.TaskUpdated));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(user.Id, pageNumber: -3, pageSize: 5000);

        Assert.Equal(1, result.Data!.PageNumber);
        Assert.Equal(100, result.Data.PageSize);
        Assert.Equal(100, result.Data.Items.Count());
        Assert.Equal(150, result.Data.TotalCount);
    }

    // ── includeCounts ────────────────────────────────────────────────────────

    [Fact]
    public async Task GetByRecipientAsync_WithoutIncludeCounts_HasNoSummary()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.Add(Make(user.Id, NotificationType.TaskUpdated));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(user.Id);

        Assert.Null(result.Data!.Summary);
    }

    [Fact]
    public async Task GetByRecipientAsync_IncludeCounts_ReportsDatabaseWideCategoryAndReadCounts()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        // 4 security (1 read), 3 deadline, 2 review, 2 assigned + 1 template unassigned, 1 announcement
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.SecurityAlert), Make(user.Id, NotificationType.SecurityAlert),
            Make(user.Id, NotificationType.SecurityAlert), Make(user.Id, NotificationType.SecurityAlert, isRead: true),
            Make(user.Id, NotificationType.DeadlineWarning), Make(user.Id, NotificationType.DeadlineWarning),
            Make(user.Id, NotificationType.DeadlineWarning),
            Make(user.Id, NotificationType.PushBack), Make(user.Id, NotificationType.PushBack, isRead: true),
            Make(user.Id, NotificationType.TaskAssigned), Make(user.Id, NotificationType.TaskAssigned),
            Make(user.Id, NotificationType.TemplateTaskUnassigned),
            Make(user.Id, NotificationType.Announcement));
        await db.SaveChangesAsync();

        // Page size 2: the counts must still describe all 13 rows, not the page
        var result = await CreateService(db).GetByRecipientAsync(user.Id, 1, 2, includeCounts: true);
        var summary = result.Data!.Summary!;

        Assert.Equal(13, summary.TotalCount);
        Assert.Equal(11, summary.UnreadCount);
        Assert.Equal(2, summary.ReadCount);
        Assert.Equal(13, summary.CategoryCounts["all"]);
        Assert.Equal(4, summary.CategoryCounts["security"]);
        Assert.Equal(0, summary.CategoryCounts["overdue"]);
        Assert.Equal(3, summary.CategoryCounts["deadline"]);
        Assert.Equal(2, summary.CategoryCounts["review"]);
        Assert.Equal(3, summary.CategoryCounts["assigned"]);
        Assert.Equal(0, summary.CategoryCounts["update"]);
        Assert.Equal(0, summary.CategoryCounts["completed"]);
        Assert.Equal(1, summary.CategoryCounts["announcement"]);
        Assert.Equal(summary.CategoryCounts["all"], NotificationCategoryMapper.CategoryKeys.Sum(k => summary.CategoryCounts[k]));
    }

    [Fact]
    public async Task GetByRecipientAsync_IncludeCounts_CategoryCountsDoNotShrinkWhenACategoryIsSelected()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        await SeedOnePerTypeAsync(db, user.Id);

        var result = await CreateService(db).GetByRecipientAsync(user.Id, category: "security", includeCounts: true);
        var summary = result.Data!.Summary!;

        Assert.Equal(1, result.Data.TotalCount);
        Assert.Equal(12, summary.CategoryCounts["all"]);
        Assert.Equal(1, summary.CategoryCounts["overdue"]);
        Assert.Equal(4, summary.CategoryCounts["update"]);
    }

    [Fact]
    public async Task GetByRecipientAsync_IncludeCounts_ReadFilterAffectsCategoryCountsButNotTheReadUnreadToggles()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.TaskCompleted),
            Make(user.Id, NotificationType.TaskCompleted, isRead: true),
            Make(user.Id, NotificationType.TaskCompleted, isRead: true));
        await db.SaveChangesAsync();

        var result = await CreateService(db).GetByRecipientAsync(user.Id, isRead: false, includeCounts: true);
        var summary = result.Data!.Summary!;

        Assert.Equal(3, summary.TotalCount);
        Assert.Equal(1, summary.UnreadCount);
        Assert.Equal(2, summary.ReadCount);
        Assert.Equal(1, summary.CategoryCounts["completed"]);
        Assert.Equal(1, summary.CategoryCounts["all"]);
    }

    [Fact]
    public async Task GetByRecipientAsync_IncludeCounts_AreScopedByDateAndSearch()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        var now = DateTime.UtcNow;
        db.Notifications.AddRange(
            Make(user.Id, NotificationType.SecurityAlert, "New sign-in", createdAt: now.AddHours(-1)),
            Make(user.Id, NotificationType.SecurityAlert, "New sign-in", createdAt: now.AddDays(-20)),
            Make(user.Id, NotificationType.TaskUpdated, "Other", createdAt: now.AddHours(-2)));
        await db.SaveChangesAsync();
        var service = CreateService(db);

        var byDate = await service.GetByRecipientAsync(user.Id, dateFrom: now.AddHours(-24), includeCounts: true);
        Assert.Equal(2, byDate.Data!.Summary!.TotalCount);
        Assert.Equal(1, byDate.Data.Summary.CategoryCounts["security"]);

        var bySearch = await service.GetByRecipientAsync(user.Id, search: "sign-in", includeCounts: true);
        Assert.Equal(2, bySearch.Data!.Summary!.TotalCount);
        Assert.Equal(0, bySearch.Data.Summary.CategoryCounts["update"]);
    }

    [Fact]
    public async Task GetByRecipientAsync_IncludeCounts_EmptyInboxReturnsZeroesForEveryKey()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);

        var result = await CreateService(db).GetByRecipientAsync(user.Id, includeCounts: true);
        var summary = result.Data!.Summary!;

        Assert.Equal(0, summary.TotalCount);
        Assert.Equal(9, summary.CategoryCounts.Count);
        Assert.All(summary.CategoryCounts.Values, c => Assert.Equal(0, c));
    }

    // ── Legacy-row migration backfill SQL ────────────────────────────────────

    [Fact]
    public void Migration_BackfillsLegacyReworkAndAnnouncementRows_IdempotentlyBeforeCreatingIndexes()
    {
        var path = FindRepoFile("backend", "Migrations");
        var migration = Directory.GetFiles(path, "*_AddNotificationCategoryIndexes.cs").Single();
        var sql = File.ReadAllText(migration);

        Assert.Contains("Task Returned for Rework", sql);
        Assert.Contains("\"Type\" = 4", sql);
        Assert.Contains("\"Type\" = 10", sql);
        Assert.Contains("RelatedTaskId\" IS NULL", sql);
        Assert.Contains("IX_Notifications_RecipientId_CreatedAt", sql);
        Assert.Contains("IX_Notifications_RecipientId_Type_CreatedAt", sql);
        // Only legacy rows are rewritten, so a second run changes nothing
        Assert.Contains("\"Type\" = 1", sql);
        Assert.Contains("\"Type\" = 0", sql);
    }

    [Fact]
    public void StartupDdl_BackfillsLegacyRows_IndependentOfMigrateAsync()
    {
        // MigrateAsync failures are only logged, so the startup DDL (run every boot) must retype legacy
        // announcement rows; otherwise they stay TaskAssigned and match the "assigned" category filter.
        var ddl = Backend.Data.DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains(@"UPDATE ""Notifications"" SET ""Type"" = 10", ddl);
        Assert.Contains(@"WHERE ""Type"" = 0 AND ""RelatedTaskId"" IS NULL", ddl);
        Assert.Contains("'Announcement: %'", ddl);
        Assert.Contains("'[URGENT] %'", ddl);
        Assert.Contains("'[IMPORTANT] %'", ddl);
        Assert.Contains(@"UPDATE ""Notifications"" SET ""Type"" = 4", ddl);
        Assert.Contains("IX_Notifications_RecipientId_Type_CreatedAt", ddl);
    }

    private static string FindRepoFile(params string[] parts)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir != null)
        {
            var candidate = Path.Combine(new[] { dir.FullName }.Concat(parts).ToArray());
            if (Directory.Exists(candidate) || File.Exists(candidate))
                return candidate;
            dir = dir.Parent;
        }

        throw new DirectoryNotFoundException(string.Join('/', parts));
    }

    // ── Producers ────────────────────────────────────────────────────────────

    [Fact]
    public async Task ReviewTaskAsync_ReturnForRework_EmitsPushBackNotification()
    {
        await using var db = CreateDb();
        var coordinator = new User
        {
            Id = Guid.NewGuid(), Email = "coord@example.com", FirstName = "Co", LastName = "Ord",
            PasswordHash = "h", Role = UserRole.Coordinator
        };
        var assignee = new User
        {
            Id = Guid.NewGuid(), Email = "worker@example.com", FirstName = "Wor", LastName = "Ker",
            PasswordHash = "h", Role = UserRole.Dispatcher
        };
        var dept = new Department { Id = Guid.NewGuid(), Name = "Ops" };
        db.Users.AddRange(coordinator, assignee);
        db.Departments.Add(dept);
        var task = new Backend.Models.Task
        {
            Id = Guid.NewGuid(), Title = "Rework me", Description = "d",
            Status = Backend.Models.Enums.TaskStatus.DonePendingReview,
            CreatedById = coordinator.Id, AssignedDepartmentId = dept.Id
        };
        db.Tasks.Add(task);
        db.TaskAssignments.Add(new TaskAssignment
        {
            Id = Guid.NewGuid(), TaskId = task.Id, AssignedUserId = assignee.Id, CompletionPercentage = 100
        });
        await db.SaveChangesAsync();

        var notifications = new Mock<INotificationService>();
        var service = new TaskWorkflowService(
            db, notifications.Object, Mock.Of<IAuditLogService>(), new ServiceCollection().BuildServiceProvider());

        var result = await service.ReviewTaskAsync(
            task.Id, new ReviewTaskDTO { IsApproved = false, Remarks = "Fix the totals" }, coordinator.Id);

        Assert.True(result.IsSuccess, result.Message);
        notifications.Verify(n => n.SendBulkNotificationAsync(
            It.Is<List<Guid>>(ids => ids.Contains(assignee.Id)),
            NotificationType.PushBack,
            "Task Returned for Rework",
            It.Is<string>(m => m.Contains("Fix the totals")),
            task.Id), Times.Once);
        notifications.Verify(n => n.SendBulkNotificationAsync(
            It.IsAny<List<Guid>>(), NotificationType.TaskUpdated, It.IsAny<string>(), It.IsAny<string>(),
            It.IsAny<Guid?>()), Times.Never);
    }

    [Fact]
    public async Task AnnouncementService_Publish_EmitsAnnouncementNotification()
    {
        await using var db = CreateDb();
        var coordinator = new User
        {
            Id = Guid.NewGuid(), Email = "coord@example.com", FirstName = "Co", LastName = "Ord",
            PasswordHash = "h", Role = UserRole.Coordinator, IsActive = true
        };
        var reader = new User
        {
            Id = Guid.NewGuid(), Email = "reader@example.com", FirstName = "Re", LastName = "Ader",
            PasswordHash = "h", Role = UserRole.Dispatcher, IsActive = true
        };
        db.Users.AddRange(coordinator, reader);
        await db.SaveChangesAsync();

        var notifications = new Mock<INotificationService>();
        var service = new AnnouncementService(
            db, notifications.Object, Mock.Of<IAuditLogService>(), NullLogger<AnnouncementService>.Instance);

        var result = await service.CreateAsync(
            new CreateAnnouncementDTO
            {
                Title = "Office closed",
                Content = "Closed on Monday",
                EffectiveDate = DateTime.UtcNow,
                Priority = "Urgent",
                IsPublic = true
            },
            coordinator.Id);

        Assert.True(result.IsSuccess, result.Message);
        notifications.Verify(n => n.SendBulkNotificationAsync(
            It.IsAny<List<Guid>>(),
            NotificationType.Announcement,
            "[URGENT] Office closed",
            It.IsAny<string>(),
            null), Times.Once);
        notifications.Verify(n => n.SendBulkNotificationAsync(
            It.IsAny<List<Guid>>(), NotificationType.TaskAssigned, It.IsAny<string>(), It.IsAny<string>(),
            It.IsAny<Guid?>()), Times.Never);
    }

    // ── MarkAllAsReadAsync (EC-7) ────────────────────────────────────────────

    [Fact]
    public async Task MarkAllAsReadAsync_MarksOnlyTheRecipientsUnreadRows()
    {
        await using var db = CreateDb();
        var me = await SeedUserAsync(db, "me@example.com");
        var other = await SeedUserAsync(db, "other@example.com");
        db.Notifications.AddRange(
            Make(me.Id, NotificationType.TaskUpdated), Make(me.Id, NotificationType.SecurityAlert),
            Make(me.Id, NotificationType.TaskUpdated, isRead: true),
            Make(other.Id, NotificationType.TaskUpdated));
        await db.SaveChangesAsync();

        var result = await CreateService(db).MarkAllAsReadAsync(me.Id);

        Assert.True(result.IsSuccess);
        db.ChangeTracker.Clear();
        Assert.All(await db.Notifications.Where(n => n.RecipientId == me.Id).ToListAsync(), n => Assert.True(n.IsRead));
        Assert.False((await db.Notifications.SingleAsync(n => n.RecipientId == other.Id)).IsRead);
    }

    [Fact]
    public async Task MarkAllAsReadAsync_WithNothingUnread_SucceedsWithoutError()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);

        var empty = await CreateService(db).MarkAllAsReadAsync(user.Id);
        Assert.True(empty.IsSuccess);

        db.Notifications.Add(Make(user.Id, NotificationType.TaskUpdated, isRead: true));
        await db.SaveChangesAsync();
        var allRead = await CreateService(db).MarkAllAsReadAsync(user.Id);
        Assert.True(allRead.IsSuccess);
    }

    // ── Performance ──────────────────────────────────────────────────────────

    [Fact]
    public async Task Performance_TwoThousandNotifications_FilteredPageCountsAndMarkAllStayWithinBounds()
    {
        await using var db = CreateDb();
        var user = await SeedUserAsync(db);
        var types = Enum.GetValues<NotificationType>();
        var now = DateTime.UtcNow;
        var rows = Enumerable.Range(0, 2400)
            .Select(i => Make(user.Id, types[i % types.Length], $"Notification {i}", isRead: i % 3 == 0, createdAt: now.AddSeconds(-i)))
            .ToList();
        db.Notifications.AddRange(rows);
        await db.SaveChangesAsync();
        var service = CreateService(db);

        // Warm up the query pipeline so the timings below measure the queries, not JIT
        await service.GetByRecipientAsync(user.Id, 1, 10, category: "security", includeCounts: true);

        var sw = Stopwatch.StartNew();
        var page = await service.GetByRecipientAsync(
            user.Id, 3, 10, category: "update", isRead: false, search: "Notification", includeCounts: true);
        sw.Stop();

        Assert.True(sw.ElapsedMilliseconds < 1500, $"Filtered page + counts took {sw.ElapsedMilliseconds}ms");
        Assert.Equal(10, page.Data!.Items.Count());
        Assert.Equal(2400, page.Data.Summary!.TotalCount);
        Assert.Equal(page.Data.Summary.UnreadCount, page.Data.Summary.CategoryCounts["all"]);

        sw.Restart();
        var markAll = await service.MarkAllAsReadAsync(user.Id);
        sw.Stop();

        Assert.True(markAll.IsSuccess);
        Assert.True(sw.ElapsedMilliseconds < 3000, $"MarkAllAsRead took {sw.ElapsedMilliseconds}ms");
        db.ChangeTracker.Clear();
        Assert.Equal(0, await db.Notifications.CountAsync(n => n.RecipientId == user.Id && !n.IsRead));
    }
}
