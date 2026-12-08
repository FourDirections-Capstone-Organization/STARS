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
/// Failure categories for task text suggestions. Each maps to an HTTP status code
/// (RFC 9110 / RFC 6585) and a stable error code carried in <c>ApiResponseDTO.Code</c>.
/// </summary>
public enum TaskTextSuggestionFailureKind
{
    Validation,
    RateLimited,
    ServiceUnavailable,
    UpstreamError,
    Timeout,
    InternalError
}

/// <summary>
/// Stable error codes for task text suggestion failures and their HTTP status mapping.
/// </summary>
public static class TaskTextSuggestionErrorCodes
{
    public const string Validation = "AI_SUGGEST_VALIDATION";
    public const string RateLimited = "AI_SUGGEST_RATE_LIMITED";
    public const string ServiceUnavailable = "AI_SUGGEST_UNAVAILABLE";
    public const string UpstreamError = "AI_SUGGEST_UPSTREAM_ERROR";
    public const string Timeout = "AI_SUGGEST_TIMEOUT";
    public const string InternalError = "AI_SUGGEST_INTERNAL_ERROR";

    public static string FromKind(TaskTextSuggestionFailureKind kind) => kind switch
    {
        TaskTextSuggestionFailureKind.Validation => Validation,
        TaskTextSuggestionFailureKind.RateLimited => RateLimited,
        TaskTextSuggestionFailureKind.ServiceUnavailable => ServiceUnavailable,
        TaskTextSuggestionFailureKind.UpstreamError => UpstreamError,
        TaskTextSuggestionFailureKind.Timeout => Timeout,
        _ => InternalError
    };

    /// <summary>
    /// HTTP status code for a failure code. Unknown or missing codes are treated as client validation errors (400).
    /// </summary>
    public static int ToStatusCode(string? code) => code switch
    {
        RateLimited => 429,
        ServiceUnavailable => 503,
        UpstreamError => 502,
        Timeout => 504,
        InternalError => 500,
        _ => 400
    };
}

/// <summary>
/// Internal JSON envelope expected from Groq chat completions.
/// </summary>
internal class GroqTextSuggestionEnvelope
{
    [JsonPropertyName("suggestion")]
    public string? Suggestion { get; set; }
}
