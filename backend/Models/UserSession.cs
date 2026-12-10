using System.ComponentModel.DataAnnotations;

namespace Backend.Models;

/// <summary>
/// Represents an authenticated device session for a user, supporting concurrent multi-session access.
/// Refresh tokens are stored as SHA-256 hashes (SEC-06).
/// </summary>
public class UserSession
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public Guid UserId { get; set; }

    public User User { get; set; } = null!;

    [Required]
    [MaxLength(128)]
    public string RefreshTokenHash { get; set; } = string.Empty;

    public DateTime RefreshTokenExpiry { get; set; }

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

    public DateTime LastActivityAt { get; set; } = DateTime.UtcNow;

    public DateTime? RevokedAt { get; set; }

    [MaxLength(60)]
    public string? RevokedReason { get; set; }

    /// <summary>
    /// The trusted device that signed this session in (trusted-device sign-in, or MFA with "Trust this device").
    /// Identifies the current device on origins that do not receive the host-locked trust cookie.
    /// </summary>
    public Guid? TrustedDeviceId { get; set; }
}
