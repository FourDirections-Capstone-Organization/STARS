using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Email;
using Backend.Modules.TaskManagement;
using Task = System.Threading.Tasks.Task;

namespace Backend.Modules.Notifications;

public class NotificationService : INotificationService
{
    private readonly AppDbContext _db;
    private readonly IEmailService _emailService;
    private readonly IAuditLogService _auditLogService;
    private readonly ILogger<NotificationService> _logger;
    private readonly IEmailBackgroundQueue? _emailQueue;

    public NotificationService(
        AppDbContext db,
        IEmailService emailService,
        IAuditLogService auditLogService,
        ILogger<NotificationService> logger,
        IEmailBackgroundQueue? emailQueue = null)
    {
        _db = db;
        _emailService = emailService;
        _auditLogService = auditLogService;
        _logger = logger;
        _emailQueue = emailQueue;
    }

    private async Task AuditNotificationAsync(Guid? userId, Guid? taskId, string action, string description)
    {
        await _auditLogService.LogAsync(
            userId, AuditActionType.Create, "Notification", taskId, null,
            description, "Notifications");
    }

    public async Task<Notification> CreateNotificationAsync(
        Guid recipientId, NotificationType type, string title, string message, Guid? taskId = null)
    {
        var notification = new Notification
        {
            RecipientId = recipientId,
            Type = type,
            Title = title,
            Message = message,
            RelatedTaskId = taskId,
            IsRead = false,
            CreatedAt = DateTime.UtcNow
        };

        _db.Notifications.Add(notification);
        await _db.SaveChangesAsync();

        var recipient = await _db.Users.FindAsync(recipientId);
        var recipientName = recipient is not null
            ? $"{recipient.FirstName} {recipient.LastName}".Trim()
            : recipientId.ToString();

        await AuditNotificationAsync(recipientId, taskId, "created",
            $"Notification sent to {recipientName}: {title}");

        return notification;
    }

    /// <summary>Operational email goes only to a verified, opted-in address of an account that is neither deactivated nor archived.</summary>
    internal static bool CanReceiveEmail(bool isEmailVerified, bool isDeactivated, bool isArchived, bool emailNotificationsEnabled) =>
        isEmailVerified && !isDeactivated && !isArchived && emailNotificationsEnabled;

    private async Task DispatchEmailAsync(string toEmail, string toName, string title, string message)
    {
        if (string.IsNullOrWhiteSpace(toEmail))
            return;

        if (_emailQueue is not null)
        {
            await _emailQueue.EnqueueAsync(new EmailQueueItem(toEmail, toName, title, message));
            return;
        }

        try
        {
            await _emailService.SendTaskNotificationEmailAsync(toEmail, toName, title, message);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to send email notification to {Email}", toEmail);
        }
    }

    public async Task SendNotificationAsync(
        Guid recipientId, NotificationType type, string title, string message, Guid? taskId = null)
    {
        var recipient = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == recipientId)
            .Select(u => new { u.Email, u.FirstName, u.LastName, u.IsEmailVerified, u.IsDeactivated, u.IsArchived, u.EmailNotificationsEnabled })
            .FirstOrDefaultAsync();

        var recipientName = recipient is not null
            ? $"{recipient.FirstName} {recipient.LastName}".Trim()
            : recipientId.ToString();

        var notification = new Notification
        {
            RecipientId = recipientId,
            Type = type,
            Title = title,
            Message = message,
            RelatedTaskId = taskId,
            IsRead = false,
            CreatedAt = DateTime.UtcNow
        };

        _db.Notifications.Add(notification);
        await _db.SaveChangesAsync();

        await AuditNotificationAsync(recipientId, taskId, "created",
            $"Notification sent to {recipientName}: {title}");

        // In-app notification above always lands; email only reaches a verified, active mailbox (CWE-200).
        // A pending email change is never emailed: Email is still the verified address.
        if (recipient is not null && CanReceiveEmail(recipient.IsEmailVerified, recipient.IsDeactivated, recipient.IsArchived, recipient.EmailNotificationsEnabled))
        {
            await DispatchEmailAsync(recipient.Email, recipientName, title, message);
        }
    }

    public async Task SendBulkNotificationAsync(
        List<Guid> recipientIds, NotificationType type, string title, string message, Guid? taskId = null)
    {
        var distinctIds = recipientIds.Distinct().ToList();
        if (distinctIds.Count == 0)
            return;

        var recipients = await _db.Users
            .AsNoTracking()
            .Where(u => distinctIds.Contains(u.Id))
            .Select(u => new { u.Id, u.Email, u.FirstName, u.LastName, u.IsEmailVerified, u.IsDeactivated, u.IsArchived, u.EmailNotificationsEnabled })
            .ToDictionaryAsync(u => u.Id);

        var now = DateTime.UtcNow;
        var notifications = new List<Notification>(distinctIds.Count);
        var auditLogs = new List<AuditLog>(distinctIds.Count);

        foreach (var recipientId in distinctIds)
        {
            notifications.Add(new Notification
            {
                RecipientId = recipientId,
                Type = type,
                Title = title,
                Message = message,
                RelatedTaskId = taskId,
                IsRead = false,
                CreatedAt = now
            });

            var recipientName = recipients.TryGetValue(recipientId, out var r)
                ? $"{r.FirstName} {r.LastName}".Trim()
                : recipientId.ToString();

            var desc = $"Notification sent to {recipientName}: {title}";
            if (desc.Length > 500) desc = desc[..500];

            auditLogs.Add(new AuditLog
            {
                UserId = recipientId,
                ActionType = AuditActionType.Create,
                TargetEntity = "Notification",
                TargetEntityId = taskId,
                Description = desc,
                Module = "Notifications",
                Timestamp = now
            });
        }

        _db.Notifications.AddRange(notifications);
        _db.AuditLogs.AddRange(auditLogs);
        await _db.SaveChangesAsync();

        foreach (var recipientId in distinctIds)
        {
            if (recipients.TryGetValue(recipientId, out var r) && CanReceiveEmail(r.IsEmailVerified, r.IsDeactivated, r.IsArchived, r.EmailNotificationsEnabled))
            {
                var fullName = $"{r.FirstName} {r.LastName}".Trim();
                await DispatchEmailAsync(r.Email, fullName, title, message);
            }
        }
    }

    private const int MaxSearchLength = 100;

    public async Task<ApiResponseDTO<NotificationFeedResponseDTO>> GetByRecipientAsync(
        Guid recipientId, int pageNumber = 1, int pageSize = 10,
        NotificationType? type = null, DateTime? dateFrom = null, DateTime? dateTo = null,
        string? category = null, bool? isRead = null, string? search = null, bool includeCounts = false)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        if (!NotificationCategoryMapper.TryGetTypes(category, out var categoryTypes))
            return ApiResponseDTO<NotificationFeedResponseDTO>.Failure($"Unknown notification category '{category}'");

        // Scope shared by the page and the summary: recipient, date range and search
        var scope = _db.Notifications
            .AsNoTracking()
            .Where(n => n.RecipientId == recipientId);

        if (dateFrom.HasValue)
        {
            var startUtc = ToUtcRangeStart(dateFrom.Value);
            scope = scope.Where(n => n.CreatedAt >= startUtc);
        }

        if (dateTo.HasValue)
        {
            var endUtc = ToUtcRangeEnd(dateTo.Value);
            scope = scope.Where(n => n.CreatedAt < endUtc);
        }

        var term = search?.Trim();
        if (!string.IsNullOrEmpty(term))
        {
            if (term.Length > MaxSearchLength)
                term = term[..MaxSearchLength];
            term = term.ToLowerInvariant();
            scope = scope.Where(n => n.Title.ToLower().Contains(term) || n.Message.ToLower().Contains(term));
        }

        var query = scope;

        if (type.HasValue)
            query = query.Where(n => n.Type == type.Value);

        if (categoryTypes is not null)
            query = query.Where(n => categoryTypes.Contains(n.Type));

        if (isRead.HasValue)
            query = query.Where(n => n.IsRead == isRead.Value);

        var totalCount = await query.CountAsync();

        var notifications = await query
            .OrderByDescending(n => n.CreatedAt)
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .Select(n => new NotificationResponseDTO
            {
                Id = n.Id,
                Type = n.Type,
                Title = n.Title,
                Message = n.Message,
                RelatedTaskId = n.RelatedTaskId,
                IsRead = n.IsRead,
                CreatedAt = n.CreatedAt
            })
            .ToListAsync();

        var feed = new NotificationFeedResponseDTO
        {
            Items = notifications,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize,
            Summary = includeCounts ? await BuildSummaryAsync(scope, isRead) : null
        };

        return ApiResponseDTO<NotificationFeedResponseDTO>.Success(feed);
    }

    /// <summary>
    /// One GROUP BY (Type, IsRead) over the scoped rows (at most 12 x 2 groups), folded into the
    /// read/unread totals and per-category counts in memory.
    /// </summary>
    private static async Task<NotificationSummaryDTO> BuildSummaryAsync(IQueryable<Notification> scope, bool? isRead)
    {
        var groups = await scope
            .GroupBy(n => new { n.Type, n.IsRead })
            .Select(g => new { g.Key.Type, g.Key.IsRead, Count = g.Count() })
            .ToListAsync();

        var summary = new NotificationSummaryDTO();
        summary.CategoryCounts[NotificationCategoryMapper.All] = 0;
        foreach (var key in NotificationCategoryMapper.CategoryKeys)
            summary.CategoryCounts[key] = 0;

        foreach (var group in groups)
        {
            summary.TotalCount += group.Count;
            if (group.IsRead)
                summary.ReadCount += group.Count;
            else
                summary.UnreadCount += group.Count;

            if (isRead.HasValue && group.IsRead != isRead.Value)
                continue;

            summary.CategoryCounts[NotificationCategoryMapper.All] += group.Count;
            summary.CategoryCounts[NotificationCategoryMapper.GetCategory(group.Type)] += group.Count;
        }

        return summary;
    }

    // Date-only values (no time of day) keep the original whole-day semantics; values with a time
    // (e.g. "last 24 hours") are used exactly. Local values from model binding are converted to UTC.
    private static DateTime ToUtc(DateTime value) => value.Kind switch
    {
        DateTimeKind.Local => value.ToUniversalTime(),
        DateTimeKind.Unspecified => DateTime.SpecifyKind(value, DateTimeKind.Utc),
        _ => value
    };

    private static DateTime ToUtcRangeStart(DateTime value)
    {
        if (value.Kind != DateTimeKind.Local && value.TimeOfDay == TimeSpan.Zero)
            return DateTime.SpecifyKind(value.Date, DateTimeKind.Utc);
        return ToUtc(value);
    }

    private static DateTime ToUtcRangeEnd(DateTime value)
    {
        if (value.Kind != DateTimeKind.Local && value.TimeOfDay == TimeSpan.Zero)
            return DateTime.SpecifyKind(value.Date.AddDays(1), DateTimeKind.Utc);
        return ToUtc(value);
    }

    public async Task<ApiResponseDTO<int>> GetUnreadCountAsync(Guid recipientId)
    {
        var count = await _db.Notifications
            .CountAsync(n => n.RecipientId == recipientId && !n.IsRead);

        return ApiResponseDTO<int>.Success(count);
    }

    public async Task<ApiResponseDTO<bool>> MarkAsReadAsync(Guid notificationId, Guid recipientId)
    {
        var notification = await _db.Notifications
            .FirstOrDefaultAsync(n => n.Id == notificationId && n.RecipientId == recipientId);

        if (notification is null)
            return ApiResponseDTO<bool>.Failure("Notification not found");

        notification.IsRead = true;
        await _db.SaveChangesAsync();

        var user = await _db.Users.FindAsync(recipientId);
        var userName = user is not null ? $"{user.FirstName} {user.LastName}".Trim() : recipientId.ToString();

        await AuditNotificationAsync(recipientId, notification.RelatedTaskId, "read",
            $"Notification {notificationId} marked as read by {userName}");

        return ApiResponseDTO<bool>.Success(true);
    }

    public async Task<ApiResponseDTO<bool>> MarkAllAsReadAsync(Guid recipientId)
    {
        var unread = _db.Notifications.Where(n => n.RecipientId == recipientId && !n.IsRead);
        int updatedCount;

        if (_db.Database.IsRelational())
        {
            // One UPDATE statement, no entity materialisation (EF Core 7+ ExecuteUpdate)
            updatedCount = await unread.ExecuteUpdateAsync(s => s.SetProperty(n => n.IsRead, true));
        }
        else
        {
            // EF InMemory (unit tests) does not support ExecuteUpdate
            var unreadNotifications = await unread.ToListAsync();
            foreach (var notification in unreadNotifications)
                notification.IsRead = true;
            await _db.SaveChangesAsync();
            updatedCount = unreadNotifications.Count;
        }

        var user = await _db.Users.FindAsync(recipientId);
        var userName = user is not null ? $"{user.FirstName} {user.LastName}".Trim() : recipientId.ToString();

        await AuditNotificationAsync(recipientId, null, "read-all",
            $"All notifications marked as read by {userName} ({updatedCount} notifications)");

        return ApiResponseDTO<bool>.Success(true, "All notifications marked as read");
    }
}