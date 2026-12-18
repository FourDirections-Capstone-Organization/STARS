namespace Backend.Models.DTOs;

public class UpdateEmailNotificationPreferenceDTO
{
    public bool EmailNotificationsEnabled { get; set; }
}

public class EmailNotificationPreferenceResponseDTO
{
    public bool EmailNotificationsEnabled { get; set; }
    public bool EmailNotificationsPrompted { get; set; }
}
