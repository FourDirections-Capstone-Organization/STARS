namespace Backend.Models.DTOs;

public class SessionItemDTO
{
    public Guid Id { get; set; }
    public string DeviceName { get; set; } = "Unknown Device";
    public string DeviceType { get; set; } = "Desktop";
    public string Browser { get; set; } = "Unknown Browser";
    public string OperatingSystem { get; set; } = "Unknown OS";
    public string? IpAddress { get; set; }
    public string Location { get; set; } = "Approximate location unavailable";
    /// <summary>
    /// Explicit session status: "Logged In" or "Logged Out".
    /// </summary>
    public string Status { get; set; } = "Logged In";
    public bool IsCurrent { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime LastActivityAt { get; set; }
    public DateTime? RevokedAt { get; set; }
    public string? RevokedReason { get; set; }
}

public class SessionsListResponseDTO
{
    public long Version { get; set; }
    public bool Unchanged { get; set; }
    public List<SessionItemDTO> Sessions { get; set; } = new();
}

public class SessionLogItemDTO
{
    public Guid Id { get; set; }
    public string EventType { get; set; } = "Security";
    public string Description { get; set; } = string.Empty;
    public string? IpAddress { get; set; }
    public DateTime Timestamp { get; set; }
}

public class SessionLogsResponseDTO
{
    public long Version { get; set; }
    public bool Unchanged { get; set; }
    public int Page { get; set; }
    public int PageSize { get; set; }
    public int TotalCount { get; set; }
    public int TotalPages { get; set; }
    public List<SessionLogItemDTO> Logs { get; set; } = new();
}

public class MfaVerifyRequestDTO
{
    public Guid ChallengeId { get; set; }
    public string ChallengeToken { get; set; } = string.Empty;
    public string Code { get; set; } = string.Empty;
}

public class MfaResendRequestDTO
{
    public Guid ChallengeId { get; set; }
    public string ChallengeToken { get; set; } = string.Empty;
}

public class MfaCancelRequestDTO
{
    public Guid ChallengeId { get; set; }
    public string ChallengeToken { get; set; } = string.Empty;
}

public class MfaResendResponseDTO
{
    public DateTime ExpiresAt { get; set; }
    public int RemainingSeconds { get; set; }
    public int ResendCooldownSeconds { get; set; }
    public int ResendsRemaining { get; set; }
}
