using System.Text.Json.Serialization;

namespace Backend.Modules.TaskManagement.Groq;

/// <summary>
/// Request payload for generating a bidirectional AI task text recommendation
/// (Task Title -> Description or Task Description -> Title).
/// </summary>
public class TaskTextSuggestionRequestDTO
{
    /// <summary>
    /// Direction of recommendation: "description" (from title) or "title" (from description).
    /// </summary>
    public string Mode { get; set; } = string.Empty;

    /// <summary>
    /// Existing task title (required when Mode is "description").
    /// </summary>
    public string? Title { get; set; }

    /// <summary>
    /// Existing task description (required when Mode is "title").
    /// </summary>
    public string? Description { get; set; }

    /// <summary>
    /// Optional task classification (0 = RoutineDailyTask, 1 = SpecialTask).
    /// </summary>
    public int? Classification { get; set; }

    /// <summary>
    /// Optional priority level (0 = Low, 1 = Medium, 2 = High, 3 = Urgent).
    /// </summary>
    public int? Priority { get; set; }

    /// <summary>
    /// Optional department name for domain grounding.
    /// </summary>
    public string? DepartmentName { get; set; }

    /// <summary>
    /// Optional flag indicating whether the task involves DMS delivery operations.
    /// </summary>
    public bool? IsDelivery { get; set; }

    /// <summary>
    /// When true, bypasses the in-memory cache to produce a fresh recommendation.
    /// </summary>
    public bool Regenerate { get; set; }
}

/// <summary>
/// Response payload containing the AI-recommended task title or description.
/// </summary>
public class TaskTextSuggestionResponseDTO
{
    public string Mode { get; set; } = string.Empty;
    public string Suggestion { get; set; } = string.Empty;
    public bool FromCache { get; set; }
}

/// <summary>
/// Internal JSON envelope expected from Groq chat completions.
/// </summary>
internal class GroqTextSuggestionEnvelope
{
    [JsonPropertyName("suggestion")]
    public string? Suggestion { get; set; }
}
