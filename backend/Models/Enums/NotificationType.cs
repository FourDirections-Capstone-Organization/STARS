namespace Backend.Models.Enums;

// Stored as integer: append new values only, never reorder (existing rows use 0..9).
public enum NotificationType
{
    TaskAssigned,
    TaskUpdated,
    TaskOverdue,
    DeadlineWarning,
    PushBack,
    TaskCancelled,
    TaskResumed,
    TaskOnHold,
    TaskCompleted,
    TemplateTaskUnassigned,
    Announcement = 10,
    SecurityAlert = 11
}