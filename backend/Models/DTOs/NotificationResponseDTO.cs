using Backend.Models.Enums;

namespace Backend.Models.DTOs;

public class NotificationResponseDTO
{
    public Guid Id { get; set; }
    public NotificationType Type { get; set; }
    public string Title { get; set; } = string.Empty;
    public string Message { get; set; } = string.Empty;
    public Guid? RelatedTaskId { get; set; }
    public bool IsRead { get; set; }
    public DateTime CreatedAt { get; set; }
}

/// <summary>
/// Counts for the Notifications tab sidebar, scoped to the recipient and the active date and search
/// filters. TotalCount / UnreadCount / ReadCount ignore the read filter so both toggles keep their
/// numbers; CategoryCounts honour it (keys: "all" plus every NotificationCategoryMapper key).
/// </summary>
public class NotificationSummaryDTO
{
    public int TotalCount { get; set; }
    public int UnreadCount { get; set; }
    public int ReadCount { get; set; }
    public Dictionary<string, int> CategoryCounts { get; set; } = new();
}

/// <summary>
/// The paginated feed plus an optional Summary (only with includeCounts=true). Same JSON shape as
/// PaginatedResponseDTO otherwise, so existing clients keep working.
/// </summary>
public class NotificationFeedResponseDTO : PaginatedResponseDTO<NotificationResponseDTO>
{
    public NotificationSummaryDTO? Summary { get; set; }
}
