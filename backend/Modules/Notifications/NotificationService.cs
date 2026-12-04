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
            .Select(u => new { u.Email, u.FirstName, u.LastName })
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

        if (recipient is not null)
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
            .Select(u => new { u.Id, u.Email, u.FirstName, u.LastName })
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
            if (recipients.TryGetValue(recipientId, out var r))
            {
                var fullName = $"{r.FirstName} {r.LastName}".Trim();
                await DispatchEmailAsync(r.Email, fullName, title, message);
            }
        }
    }

    public async Task<ApiResponseDTO<PaginatedResponseDTO<NotificationResponseDTO>>> GetByRecipientAsync(
        Guid recipientId, int pageNumber = 1, int pageSize = 10,
        NotificationType? type = null, DateTime? dateFrom = null, DateTime? dateTo = null)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = _db.Notifications
            .AsNoTracking()
            .Where(n => n.RecipientId == recipientId);

        if (type.HasValue)
            query = query.Where(n => n.Type == type.Value);

        if (dateFrom.HasValue)
        {
            var startUtc = DateTime.SpecifyKind(dateFrom.Value.Date, DateTimeKind.Utc);
            query = query.Where(n => n.CreatedAt >= startUtc);
        }

        if (dateTo.HasValue)
        {
            var endUtc = DateTime.SpecifyKind(dateTo.Value.Date.AddDays(1), DateTimeKind.Utc);
            query = query.Where(n => n.CreatedAt < endUtc);
        }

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

        var paginatedResult = new PaginatedResponseDTO<NotificationResponseDTO>
        {
            Items = notifications,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize
        };

        return ApiResponseDTO<PaginatedResponseDTO<NotificationResponseDTO>>.Success(paginatedResult);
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
        var unreadNotifications = await _db.Notifications
            .Where(n => n.RecipientId == recipientId && !n.IsRead)
            .ToListAsync();

        foreach (var notification in unreadNotifications)
        {
            notification.IsRead = true;
        }

        await _db.SaveChangesAsync();

        var user = await _db.Users.FindAsync(recipientId);
        var userName = user is not null ? $"{user.FirstName} {user.LastName}".Trim() : recipientId.ToString();

        await AuditNotificationAsync(recipientId, null, "read-all",
            $"All notifications marked as read by {userName} ({unreadNotifications.Count} notifications)");

        return ApiResponseDTO<bool>.Success(true, "All notifications marked as read");
    }
}