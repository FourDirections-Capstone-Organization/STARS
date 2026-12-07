using System.Text.Json.Serialization;

namespace Backend.Models;

public class ApiResponseDTO<T>
{
    public bool IsSuccess { get; set; }
    public string Message { get; set; } = string.Empty;
    public T? Data { get; set; }

    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Code { get; set; }

    /// <summary>MFA: verification attempts left before lockout (set on MFA_INVALID_CODE).</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? RemainingAttempts { get; set; }

    /// <summary>MFA: seconds until the request may be retried (set on MFA_LOCKED / MFA_RESEND_COOLDOWN).</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? RetryAfterSeconds { get; set; }

    /// <summary>Login lockout: UTC time the temporary lockout ends (set on AUTH_LOCKED_OUT).</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DateTime? LockoutEndUtc { get; set; }

    /// <summary>Login lockout: escalation tier, 1 = 15 min, 2 = 30 min, 3+ = 60 min (set on AUTH_LOCKED_OUT).</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public int? LockoutTier { get; set; }

    public static ApiResponseDTO<T> Success(T? data, string message = "Success")
    {
        return new ApiResponseDTO<T>
        {
            IsSuccess = true,
            Message = message,
            Data = data
        };
    }

    public static ApiResponseDTO<T> Failure(string message)
    {
        return new ApiResponseDTO<T>
        {
            IsSuccess = false,
            Message = message,
            Data = default
        };
    }

    public static ApiResponseDTO<T> Failure(string message, string? code)
    {
        return new ApiResponseDTO<T>
        {
            IsSuccess = false,
            Message = message,
            Data = default,
            Code = code
        };
    }
}
