using System.Text.Json.Serialization;
using Backend.Models.Enums;

namespace Backend.Models.DTOs;

public class AuthResponseDTO
{
    public string AccessToken { get; set; } = string.Empty;
    public string RefreshToken { get; set; } = string.Empty;
    public Guid UserId { get; set; }
    public string EmployeeNumber { get; set; } = string.Empty;
    public string Email { get; set; } = string.Empty;
    public string FirstName { get; set; } = string.Empty;
    public string? MiddleName { get; set; }
    public string LastName { get; set; } = string.Empty;
    public string? Suffix { get; set; }
    public string? ContactNumber { get; set; }
    public string FullName { get; set; } = string.Empty;
    public UserRole Role { get; set; }
    public bool IsPasswordChanged { get; set; }
    public bool IsEmailVerified { get; set; }
    /// <summary>New address awaiting verification; Email stays the active, verified address until then.</summary>
    public string? PendingEmail { get; set; }
    public DateTime? PendingEmailRequestedAt { get; set; }
    public bool HasAcceptedTerms { get; set; }
    public string? TermsVersionAccepted { get; set; }
    public DateTime ExpiresAt { get; set; }
    public DateTime RefreshTokenExpiresAt { get; set; }
    public string AllowedSystems { get; set; } = "STARS";

    public Guid? SessionId { get; set; }

    /// <summary>
    /// The "new sign-in" alert this login raised for the account's other signed-in sessions, so the signing-in
    /// browser can mark it as seen and its own tabs do not warn about it. Omitted on a solo sign-in.
    /// </summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public Guid? LoginAlertId { get; set; }

    // Email OTP MFA challenge (set only when the password step succeeded and a code was sent;
    // AccessToken and RefreshToken are empty until POST /api/Auth/mfa/verify succeeds)
    public bool RequiresMfa { get; set; }
    public Guid? MfaChallengeId { get; set; }
    public string? MfaChallengeToken { get; set; }
    public string? MaskedEmail { get; set; }
    public DateTime? MfaExpiresAt { get; set; }
    public int? RemainingSeconds { get; set; }
    public int? ResendCooldownSeconds { get; set; }

    /// <summary>
    /// Second factors the user may choose from: ["totp", "email"] or ["email"]. Returned only after the
    /// password step succeeded, so it never enables pre-auth enumeration (SEC-09).
    /// </summary>
    public List<string>? AvailableMfaMethods { get; set; }

    /// <summary>Whether an email code has already been dispatched for this challenge.</summary>
    public bool EmailCodeSent { get; set; }

    // Trusted device ("Remember this device")

    /// <summary>True when the second factor was skipped because the request carried a valid trusted-device cookie.</summary>
    public bool TrustedDeviceUsed { get; set; }

    /// <summary>Absolute (non-sliding) end of the device's trust; omitted unless a trusted device was issued or used.</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public DateTime? TrustedDeviceExpiresAt { get; set; }

    /// <summary>
    /// Raw "{selector}.{validator}" for AuthController to write into the HttpOnly cookie. Never serialized
    /// into a response body (SEC-06) and never logged (SEC-18).
    /// </summary>
    [JsonIgnore]
    public string? IssuedTrustedDeviceCookieValue { get; set; }

    /// <summary>
    /// Cookie expiry when <see cref="IssuedTrustedDeviceCookieValue"/> carries other accounts' tokens too (or no token
    /// of this user): the newest possible trust horizon, so the shared cookie never dies with the oldest account's
    /// trust. Each device's own expiry stays absolute on the server. When null, <see cref="TrustedDeviceExpiresAt"/>
    /// is used. Never serialized.
    /// </summary>
    [JsonIgnore]
    public DateTime? IssuedTrustedDeviceCookieExpiresAt { get; set; }

    /// <summary>Tells AuthController to delete a revoked, expired or tampered trusted-device cookie. Never serialized.</summary>
    [JsonIgnore]
    public bool ClearTrustedDeviceCookie { get; set; }
}
