using Backend.Models.Enums;

namespace Backend.Modules.Notifications;

/// <summary>
/// Single source of truth for the Notifications tab categories. Every key maps to the NotificationType
/// values that are actually emitted, so no sidebar filter can be permanently empty.
/// </summary>
public static class NotificationCategoryMapper
{
    public const string All = "all";
    public const string Security = "security";
    public const string Overdue = "overdue";
    public const string Deadline = "deadline";
    public const string Review = "review";
    public const string Assigned = "assigned";
    public const string Update = "update";
    public const string Completed = "completed";
    public const string Announcement = "announcement";

    private static readonly IReadOnlyDictionary<string, NotificationType[]> CategoryTypes =
        new Dictionary<string, NotificationType[]>(StringComparer.OrdinalIgnoreCase)
        {
            [Security] = new[] { NotificationType.SecurityAlert },
            [Overdue] = new[] { NotificationType.TaskOverdue },
            [Deadline] = new[] { NotificationType.DeadlineWarning },
            [Review] = new[] { NotificationType.PushBack },
            [Assigned] = new[] { NotificationType.TaskAssigned, NotificationType.TemplateTaskUnassigned },
            [Update] = new[]
            {
                NotificationType.TaskUpdated, NotificationType.TaskCancelled,
                NotificationType.TaskResumed, NotificationType.TaskOnHold
            },
            [Completed] = new[] { NotificationType.TaskCompleted },
            [Announcement] = new[] { NotificationType.Announcement },
        };

    private static readonly IReadOnlyDictionary<NotificationType, string> TypeCategory =
        CategoryTypes
            .SelectMany(kv => kv.Value.Select(t => (Type: t, Category: kv.Key)))
            .ToDictionary(x => x.Type, x => x.Category);

    /// <summary>Category keys in sidebar order, excluding "all".</summary>
    public static IReadOnlyList<string> CategoryKeys { get; } = new[]
    {
        Security, Overdue, Deadline, Review, Assigned, Update, Completed, Announcement
    };

    /// <summary>
    /// Resolves a category key to its types. Null or "all" means no filter (true, null);
    /// an unknown key returns false.
    /// </summary>
    public static bool TryGetTypes(string? category, out NotificationType[]? types)
    {
        types = null;
        if (string.IsNullOrWhiteSpace(category) || string.Equals(category.Trim(), All, StringComparison.OrdinalIgnoreCase))
            return true;

        if (CategoryTypes.TryGetValue(category.Trim(), out var resolved))
        {
            types = resolved;
            return true;
        }

        return false;
    }

    /// <summary>
    /// Category of a notification. Title and related task are only consulted for rows written before
    /// PushBack and Announcement were emitted (the AddNotificationCategoryIndexes migration backfills
    /// those rows; this keeps any row it could not reach classified the same way).
    /// </summary>
    public static string GetCategory(NotificationType type, string? title = null, Guid? relatedTaskId = null)
    {
        if (type == NotificationType.TaskUpdated && IsLegacyReworkTitle(title))
            return Review;

        if (type == NotificationType.TaskAssigned && relatedTaskId is null && IsLegacyAnnouncementTitle(title))
            return Announcement;

        return TypeCategory.TryGetValue(type, out var category) ? category : Update;
    }

    internal static bool IsLegacyReworkTitle(string? title) =>
        string.Equals(title, "Task Returned for Rework", StringComparison.Ordinal);

    internal static bool IsLegacyAnnouncementTitle(string? title) =>
        title is not null
        && (title.StartsWith("Announcement: ", StringComparison.Ordinal)
            || title.StartsWith("[URGENT] ", StringComparison.Ordinal)
            || title.StartsWith("[IMPORTANT] ", StringComparison.Ordinal));
}
