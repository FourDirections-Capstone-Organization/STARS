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
    public bool HasAcceptedTerms { get; set; }
    public string? TermsVersionAccepted { get; set; }
    public DateTime ExpiresAt { get; set; }
    public DateTime RefreshTokenExpiresAt { get; set; }
    public string AllowedSystems { get; set; } = "STARS";

    public Guid? SessionId { get; set; }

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
}
