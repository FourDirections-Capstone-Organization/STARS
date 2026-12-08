using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Task = System.Threading.Tasks.Task;

namespace Backend.Modules.Notifications;

public interface INotificationService
{
    Task<Notification> CreateNotificationAsync(
        Guid recipientId, NotificationType type, string title, string message, Guid? taskId = null);

    Task SendNotificationAsync(
        Guid recipientId, NotificationType type, string title, string message, Guid? taskId = null);

    Task SendBulkNotificationAsync(
        List<Guid> recipientIds, NotificationType type, string title, string message, Guid? taskId = null);

    /// <summary>
    /// Filtered, paginated feed. All filters run in SQL; <paramref name="category"/> is a
    /// NotificationCategoryMapper key ("all" or null for none). With <paramref name="includeCounts"/>
    /// the response carries a Summary computed in one grouped query.
    /// </summary>
    Task<ApiResponseDTO<NotificationFeedResponseDTO>> GetByRecipientAsync(
        Guid recipientId,
        int pageNumber = 1,
        int pageSize = 10,
        NotificationType? type = null,
        DateTime? dateFrom = null,
        DateTime? dateTo = null,
        string? category = null,
        bool? isRead = null,
        string? search = null,
        bool includeCounts = false);
    Task<ApiResponseDTO<int>> GetUnreadCountAsync(Guid recipientId);
    Task<ApiResponseDTO<bool>> MarkAsReadAsync(Guid notificationId, Guid recipientId);
    Task<ApiResponseDTO<bool>> MarkAllAsReadAsync(Guid recipientId);
}