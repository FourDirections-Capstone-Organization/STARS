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

    // ---- Authenticator app (RFC 6238 TOTP) ----

    public const string DefaultTotpIssuer = "Speedex STARS";
    public const int TotpDigits = 6;          // RFC 4226 §5.3 / Google Authenticator default
    public const int RequiredTotpPeriodSeconds = 30; // RFC 6238 §5.2; Google Authenticator only supports 30
    public const int MaxTotpClockSkewSteps = 2;
    public const int MinTotpSecretBytes = 20; // 160 bits, RFC 4226 §4 R6 / RFC 6238 §5.1
    public const int MaxTotpSecretBytes = 32;

    public string TotpIssuer { get; set; } = DefaultTotpIssuer;
    public int TotpPeriodSeconds { get; set; } = RequiredTotpPeriodSeconds;
    public int TotpAllowedClockSkewSteps { get; set; } = 1;
    public int TotpSecretBytes { get; set; } = MinTotpSecretBytes;

    /// <summary>
    /// Master key for the AES-256-GCM secret protector (≥ 32 chars). Empty falls back to JwtSettings:SecretKey;
    /// HKDF keeps the derived key separate from the JWT signing key either way. Supply via environment, never commit.
    /// </summary>
    public string TotpEncryptionKey { get; set; } = string.Empty;

    /// <summary>Issuer shown in authenticator apps; ':' is reserved by the otpauth label, so it falls back to the default.</summary>
    public string EffectiveTotpIssuer =>
        string.IsNullOrWhiteSpace(TotpIssuer) || TotpIssuer.Contains(':') ? DefaultTotpIssuer : TotpIssuer.Trim();

    /// <summary>Always 30 seconds (clamped 30..30) for Google Authenticator compatibility.</summary>
    public int EffectiveTotpPeriodSeconds => Math.Clamp(TotpPeriodSeconds, RequiredTotpPeriodSeconds, RequiredTotpPeriodSeconds);

    /// <summary>Clamped to 0..2 steps; RFC 6238 §5.2 recommends at most 1.</summary>
    public int EffectiveTotpAllowedClockSkewSteps => Math.Clamp(TotpAllowedClockSkewSteps, 0, MaxTotpClockSkewSteps);

    /// <summary>Clamped to 20..32 bytes (160..256 bits).</summary>
    public int EffectiveTotpSecretBytes => Math.Clamp(TotpSecretBytes, MinTotpSecretBytes, MaxTotpSecretBytes);
}
