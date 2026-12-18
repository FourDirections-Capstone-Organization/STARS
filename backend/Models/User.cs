using System.ComponentModel.DataAnnotations;
using Backend.Models.Enums;

namespace Backend.Models;

public class User
{
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    [MaxLength(100)]
    public string EmployeeNumber { get; set; } = string.Empty;

    [MaxLength(50)]
    public string? Username { get; set; }

    [Required]
    [MaxLength(100)]
    [EmailAddress]
    public string Email { get; set; } = string.Empty;

    [Required]
    public string PasswordHash { get; set; } = string.Empty;

    [Required]
    [MaxLength(50)]
    public string FirstName { get; set; } = string.Empty;

    [MaxLength]
    public string? MiddleName { get; set; }

    [Required]
    [MaxLength(50)]
    public string LastName { get; set; } = string.Empty;

    [MaxLength(20)]
    public string? Suffix { get; set; }

    [MaxLength(20)]
    public string? ContactNumber { get; set; }

    public UserRole Role { get; set; } = UserRole.Encoder;

    public AvailabilityStatus AvailabilityStatus { get; set; } = AvailabilityStatus.Active;

    // Foreign Keys
    public Guid? DepartmentId { get; set; }
    public Guid? JobPositionId { get; set; }

    // Employment details
    public DateTime? HireDate { get; set; }
    [MaxLength(50)]
    public string? EmploymentStatus { get; set; }

    // Nav properties
    public Department? Department { get; set; }
    public JobPosition? JobPosition { get; set; }

    // Status flags
    public bool IsActive { get; set; } = true;
    public bool IsDeactivated { get; set; } = false;
    public int FailedLoginAttempts { get; set; } = 0;
    public DateTime? LockedOutAt { get; set; }
    [MaxLength(100)]
    public string? LockoutReason { get; set; }

    // Progressive login lockout (LockoutSettings): 5 failures per tier, 15 / 30 / 60 min cooldowns.
    // A temporary lockout never deactivates the account; it expires on its own at LockoutEndUtc.
    public DateTime? LockoutEndUtc { get; set; }
    public int LockoutTier { get; set; } = 0;
    public DateTime? LastFailedLoginAt { get; set; }

    // Email OTP MFA (NIST SP 800-63B-4 §3.1.3.2). Only a successful OTP verification or a
    // Manager reactivation resets the counter; issuing or resending a code never does.
    public int MfaConsecutiveFailedAttempts { get; set; } = 0;
    public DateTime? MfaLockedUntil { get; set; }

    // Authenticator app MFA (RFC 6238 TOTP). Secrets are AES-256-GCM ciphertext bound to this
    // user's id (SEC-06); the pending secret only becomes active after a live code is confirmed.
    public bool IsTotpEnabled { get; set; } = false;
    [MaxLength(256)]
    public string? TotpSecretEncrypted { get; set; }
    [MaxLength(256)]
    public string? TotpPendingSecretEncrypted { get; set; }
    public DateTime? TotpEnrolledAt { get; set; }
    /// <summary>Last accepted RFC 6238 time step; codes for this or earlier steps are replays (§5.2).</summary>
    public long? TotpLastUsedTimeStep { get; set; }
    public bool IsArchived { get; set; } = false;
    public DateTime? ArchivedAt { get; set; }
    public bool IsEmailVerified { get; set; } = false;
    public bool EmailNotificationsEnabled { get; set; } = false;
    public bool EmailNotificationsPrompted { get; set; } = false;
    public bool IsPasswordChanged { get; set; } = false;
    /// <summary>
    /// When the current temporary password stops working (NIST SP 800-63B-4 / OWASP ASVS 2.3). Set when
    /// credentials are issued, cleared once a permanent password is set; null means no expiry is enforced.
    /// </summary>
    public DateTime? TempPasswordExpiresAtUtc { get; set; }
    [MaxLength(100)]
    public string AllowedSystems { get; set; } = "STARS";

    // Multi-System Assigned Roles & Hubs
    [MaxLength(50)]
    public string? DmsRole { get; set; }

    [MaxLength(250)]
    public string? DmsAreas { get; set; }

    [MaxLength(50)]
    public string? FomsRole { get; set; }

    // Terms & Conditions
    public bool HasAcceptedTerms { get; set; } = false;
    [MaxLength(20)]
    public string? TermsVersionAccepted { get; set; }
    public DateTime? TermsAcceptedAt { get; set; }

    // Email verification
    public string? EmailVerificationToken { get; set; }
    public DateTime? EmailVerificationTokenExpiry { get; set; }

    /// <summary>
    /// Requested new address for a verified account (OWASP ASVS V2.2 verify-before-switch). Email stays the
    /// active, verified address until EmailVerificationToken proves ownership of this one.
    /// </summary>
    [MaxLength(100)]
    [EmailAddress]
    public string? PendingEmail { get; set; }
    public DateTime? PendingEmailRequestedAt { get; set; }

    // Password Reset
    public string? PasswordResetToken { get; set; }
    public DateTime? PasswordResetTokenExpiry { get; set; }

    // Refresh Token
    public string? RefreshToken { get; set; }
    public DateTime? RefreshTokenExpiry { get; set; }

    // Session tracking
    public DateTime? LastActivityAt { get; set; }
    public Guid? ActiveSessionId { get; set; }

    // Timestamps
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? UpdatedAt { get; set; }
}
