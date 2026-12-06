using System.ComponentModel.DataAnnotations;

namespace Backend.Models;

/// <summary>
/// A single email OTP multi-factor challenge issued after a successful password check
/// (NIST SP 800-63B-4 §3.1.3.2 out-of-band authenticator).
/// Neither the challenge token nor the OTP code is ever stored in plaintext (SEC-06):
/// <see cref="ChallengeTokenHash"/> is SHA-256(challengeToken) and
/// <see cref="OtpCodeHash"/> is HMAC-SHA256(secret, "{Id}:{otp}").
/// </summary>
public class MfaChallenge
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public Guid UserId { get; set; }

    public User User { get; set; } = null!;

    [Required]
    [MaxLength(128)]
    public string ChallengeTokenHash { get; set; } = string.Empty;

    [Required]
    [MaxLength(128)]
    public string OtpCodeHash { get; set; } = string.Empty;

    /// <summary>
    /// One of <see cref="MfaChallengeStatus"/>.
    /// </summary>
    [Required]
    [MaxLength(20)]
    public string Status { get; set; } = MfaChallengeStatus.Pending;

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

    public DateTime? ConsumedAt { get; set; }

    public int ResendCount { get; set; }

    public DateTime LastSentAt { get; set; } = DateTime.UtcNow;

    public DateTime ResendAvailableAt { get; set; }

    public Guid? VerifiedSessionId { get; set; }
}

public static class MfaChallengeStatus
{
    public const string Pending = "Pending";
    public const string Verified = "Verified";
    public const string Expired = "Expired";
    public const string Cancelled = "Cancelled";
    public const string LockedOut = "LockedOut";
}
