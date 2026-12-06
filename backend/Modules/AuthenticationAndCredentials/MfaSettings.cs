namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Email OTP MFA configuration (section "MfaSettings").
/// Raw values may come from configuration; always read the Effective* properties,
/// which apply the NIST SP 800-63B-4 §3.1.3.2 hard limits regardless of configuration.
/// </summary>
public class MfaSettings
{
    public const string SectionName = "MfaSettings";

    public const int MinOtpLength = 6;
    public const int MaxOtpLength = 6;
    public const int MinOtpLifetimeSeconds = 60;
    public const int MaxOtpLifetimeSeconds = 600;
    public const int MaxAllowedConsecutiveFailedAttempts = 100;

    public bool Enabled { get; set; } = true;
    public int OtpLength { get; set; } = 6;
    public int OtpLifetimeSeconds { get; set; } = 300;
    public int MaxConsecutiveFailedAttempts { get; set; } = 5;
    public int LockoutDurationMinutes { get; set; } = 15;
    public int ResendCooldownSeconds { get; set; } = 60;
    public int MaxResendsPerChallenge { get; set; } = 3;

    /// <summary>Always 6: codes are generated as uniform 6-digit numbers.</summary>
    public int EffectiveOtpLength => Math.Clamp(OtpLength, MinOtpLength, MaxOtpLength);

    /// <summary>Clamped to 60..600 seconds (10-minute NIST ceiling).</summary>
    public int EffectiveOtpLifetimeSeconds => Math.Clamp(OtpLifetimeSeconds, MinOtpLifetimeSeconds, MaxOtpLifetimeSeconds);

    /// <summary>Clamped to 1..100 consecutive failures.</summary>
    public int EffectiveMaxConsecutiveFailedAttempts => Math.Clamp(MaxConsecutiveFailedAttempts, 1, MaxAllowedConsecutiveFailedAttempts);

    public int EffectiveLockoutDurationMinutes => Math.Clamp(LockoutDurationMinutes, 1, 24 * 60);

    public int EffectiveResendCooldownSeconds => Math.Clamp(ResendCooldownSeconds, 0, EffectiveOtpLifetimeSeconds);

    public int EffectiveMaxResendsPerChallenge => Math.Clamp(MaxResendsPerChallenge, 0, 10);
}
