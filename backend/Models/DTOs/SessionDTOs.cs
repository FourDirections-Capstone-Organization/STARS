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

    /// <summary>"totp" (authenticator app) or "email". Defaults to "email" for older clients.</summary>
    public string Method { get; set; } = Backend.Models.MfaMethods.Email;

    /// <summary>
    /// Opt-in "Trust this device for 30 days" (unchecked by default). When true and the code verifies,
    /// an HttpOnly trusted-device cookie is issued so later sign-ins from this browser skip MFA.
    /// </summary>
    public bool RememberDevice { get; set; } = false;
}

/// <summary>An active trusted device as listed in Profile → Security. Never carries the selector or validator hash.</summary>
public class TrustedDeviceItemDTO
{
    public Guid Id { get; set; }
    public string DeviceName { get; set; } = "Unknown Device";
    public string DeviceType { get; set; } = "Desktop";
    public string Browser { get; set; } = "Unknown Browser";
    public string OperatingSystem { get; set; } = "Unknown OS";
    public string? IpAddress { get; set; }
    public string Location { get; set; } = "Approximate location unavailable";
    public DateTime CreatedAt { get; set; }
    public DateTime LastUsedAt { get; set; }
    public DateTime ExpiresAt { get; set; }

    /// <summary>True for the browser that made this request (its cookie's selector matches).</summary>
    public bool IsCurrentDevice { get; set; }
}

public class TrustedDevicesListResponseDTO
{
    public List<TrustedDeviceItemDTO> Devices { get; set; } = new();
    public int MaxTrustedDevices { get; set; }
    public int TrustDurationDays { get; set; }
}

public class MfaSendEmailRequestDTO
{
    public Guid ChallengeId { get; set; }
    public string ChallengeToken { get; set; } = string.Empty;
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

public class TotpStatusResponseDTO
{
    public bool IsEnabled { get; set; }
    public DateTime? EnrolledAt { get; set; }
    public string Issuer { get; set; } = string.Empty;
}

public class TotpSetupRequestDTO
{
    public string CurrentPassword { get; set; } = string.Empty;
}

/// <summary>
/// Returned once per setup so the browser can render the QR code locally. Never logged (SEC-18).
/// </summary>
public class TotpSetupResponseDTO
{
    /// <summary>Unpadded RFC 4648 Base32 secret for the "Enter a setup key" fallback.</summary>
    public string ManualEntryKey { get; set; } = string.Empty;
    public string OtpauthUri { get; set; } = string.Empty;
    public string Issuer { get; set; } = string.Empty;
    public string AccountName { get; set; } = string.Empty;
    public string Algorithm { get; set; } = "SHA1";
    public int Digits { get; set; } = 6;
    public int PeriodSeconds { get; set; } = 30;
}

public class TotpConfirmRequestDTO
{
    public string Code { get; set; } = string.Empty;
}

public class TotpDisableRequestDTO
{
    public string CurrentPassword { get; set; } = string.Empty;
    public string Code { get; set; } = string.Empty;
}
