using System.ComponentModel.DataAnnotations;

namespace Backend.Models;

/// <summary>
/// A browser the user chose to trust after a verified MFA ceremony, so later sign-ins from it skip the
/// second factor (the password is still required). The cookie carries a split token "{selector}.{validator}":
/// <see cref="Selector"/> is a public 128-bit lookup key and only SHA-256(validator) is stored in
/// <see cref="ValidatorHash"/>, so a database leak cannot be replayed (SEC-06).
/// Trust ends at <see cref="ExpiresAt"/>, which never slides.
/// </summary>
public class TrustedDevice
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public Guid UserId { get; set; }

    public User User { get; set; } = null!;

    [Required]
    [MaxLength(64)]
    public string Selector { get; set; } = string.Empty;

    [Required]
    [MaxLength(128)]
    public string ValidatorHash { get; set; } = string.Empty;

    /// <summary>
    /// SHA-256 of the validator that <see cref="ValidatorHash"/> replaced at the last rotation. Only this one
    /// generation is kept, and only until <see cref="PreviousValidatorExpiresAt"/> (rotation grace window).
    /// </summary>
    [MaxLength(128)]
    public string? PreviousValidatorHash { get; set; }

    public DateTime? PreviousValidatorExpiresAt { get; set; }

    [Required]
    [MaxLength(120)]
    public string DeviceName { get; set; } = "Unknown Device";

    [Required]
    [MaxLength(30)]
    public string DeviceType { get; set; } = "Desktop";

    [MaxLength(60)]
    public string Browser { get; set; } = "Unknown Browser";

    [MaxLength(60)]
    public string OperatingSystem { get; set; } = "Unknown OS";

    [MaxLength(64)]
    public string? IpAddress { get; set; }

    [MaxLength(160)]
    public string Location { get; set; } = "Approximate location unavailable";

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime LastUsedAt { get; set; } = DateTime.UtcNow;

    public DateTime ExpiresAt { get; set; }

    public DateTime? RevokedAt { get; set; }

    /// <summary>One of <see cref="TrustedDeviceRevokedReasons"/>.</summary>
    [MaxLength(60)]
    public string? RevokedReason { get; set; }
}

public static class TrustedDeviceRevokedReasons
{
    public const string TokenMismatch = "TokenMismatch";
    public const string DeviceMismatch = "DeviceMismatch";
    public const string DeviceLimitEvicted = "DeviceLimitEvicted";
    public const string PasswordChanged = "PasswordChanged";
    public const string PasswordReset = "PasswordReset";
    public const string AccountDeactivated = "AccountDeactivated";
    public const string MfaMethodChanged = "MfaMethodChanged";
    public const string AdminTotpReset = "AdminTotpReset";
    public const string UserRevoked = "UserRevoked";
    public const string UserRevokedAll = "UserRevokedAll";
}
