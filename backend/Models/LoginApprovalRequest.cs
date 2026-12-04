using System.ComponentModel.DataAnnotations;

namespace Backend.Models;

/// <summary>
/// Represents a pending, approved, denied, expired, or redeemed secondary-device login approval request.
/// Approval tokens are stored as SHA-256 hashes (SEC-06).
/// </summary>
public class LoginApprovalRequest
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public Guid UserId { get; set; }

    public User User { get; set; } = null!;

    [Required]
    [MaxLength(128)]
    public string ApprovalTokenHash { get; set; } = string.Empty;

    /// <summary>
    /// Pending | Approved | Denied | Expired | Redeemed
    /// </summary>
    [Required]
    [MaxLength(20)]
    public string Status { get; set; } = "Pending";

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

    public DateTime ExpiresAt { get; set; }

    public DateTime? RespondedAt { get; set; }

    public Guid? RespondedBySessionId { get; set; }

    public Guid? ApprovedSessionId { get; set; }
}
