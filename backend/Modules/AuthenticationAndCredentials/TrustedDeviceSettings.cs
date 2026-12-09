namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// "Remember this device" (trusted device) configuration (section "TrustedDeviceSettings").
/// Raw values may come from configuration; always read the Effective* members, which clamp
/// them to the limits below regardless of configuration:
/// <list type="bullet">
/// <item>Trust lasts 30 days, absolute and non-sliding from issuance, hard-capped at 30
/// (Auth0 "remember this browser" window; Okta 14-30 days; OWASP MFA Cheat Sheet finite lifespan).</item>
/// <item>At most 5 active trusted devices per user, clamped 1..20 (OWASP ASVS v4.0.3 §3.3 bounded persistent credentials).</item>
/// <item>Trust is only ever recorded after a verified MFA ceremony (NIST SP 800-63B-4; OWASP MFA Cheat Sheet).</item>
/// </list>
/// </summary>
public class TrustedDeviceSettings
{
    public const string SectionName = "TrustedDeviceSettings";

    public const int MinTrustDurationDays = 1;
    public const int MaxTrustDurationDays = 30;
    public const int MinDeviceCap = 1;
    public const int MaxDeviceCap = 20;
    public const int MinRotationGraceWindowSeconds = 0;
    public const int MaxRotationGraceWindowSeconds = 300;

    /// <summary>
    /// Bounds of the multi-account cookie jar. At the limit of 20 the cookie is 23 + 20 × 66 + 19 = 1,362 bytes,
    /// a third of the 4,096-byte name + value ceiling of IETF RFC 6265bis §5.3 that Chromium and Edge enforce by
    /// dropping (not truncating) oversized cookies.
    /// </summary>
    public const int MinTokensPerBrowser = 1;
    public const int MaxTokensPerBrowserLimit = 20;

    /// <summary>
    /// RFC 6265bis §4.1.3.2: the __Host- prefix requires Secure, Path=/ and no Domain attribute,
    /// which locks the cookie to the exact host. Used on HTTPS.
    /// </summary>
    public const string CookieName = "__Host-stars_mfa_device";

    /// <summary>Browsers reject __Host- cookies without Secure, so plain-HTTP local development uses this name.</summary>
    public const string DevelopmentCookieName = "stars_mfa_device";

    public bool Enabled { get; set; } = true;
    public int TrustDurationDays { get; set; } = 30;
    public int MaxDevicesPerUser { get; set; } = 5;

    /// <summary>Revoke the device when its cookie arrives from a different browser family or operating system.</summary>
    public bool EnforceDeviceBinding { get; set; } = true;

    /// <summary>Issue a fresh validator on every trusted-device login (OWASP; IETF RFC 9700 §4.14.2).</summary>
    public bool RotateTokenOnUse { get; set; } = true;

    /// <summary>
    /// Seconds the immediately preceding validator stays acceptable after a rotation, so a lost
    /// Set-Cookie (aborted fetch, navigation race, two tabs) does not self-revoke the device
    /// (Auth0 refresh token rotation reuse interval). Anything older still revokes (IETF RFC 9700 §4.14.2).
    /// 0 disables the grace window. Read <see cref="EffectiveRotationGraceWindowSeconds"/>.
    /// </summary>
    public int RotationGraceWindowSeconds { get; set; } = 60;

    /// <summary>
    /// How many accounts can keep "Remember this device" on one browser at the same time. Their tokens share
    /// the one cookie; past the cap the least recently used account's token leaves the cookie (692 bytes at
    /// the default 10). Read <see cref="EffectiveMaxTokensPerBrowser"/>.
    /// </summary>
    public int MaxTokensPerBrowser { get; set; } = 10;

    /// <summary>Clamped to 1..30 days.</summary>
    public int EffectiveTrustDurationDays => Math.Clamp(TrustDurationDays, MinTrustDurationDays, MaxTrustDurationDays);

    /// <summary>Clamped to 1..20 active devices per user.</summary>
    public int EffectiveMaxDevicesPerUser => Math.Clamp(MaxDevicesPerUser, MinDeviceCap, MaxDeviceCap);

    /// <summary>Clamped to 0..300 seconds (0 disables the grace window).</summary>
    public int EffectiveRotationGraceWindowSeconds =>
        Math.Clamp(RotationGraceWindowSeconds, MinRotationGraceWindowSeconds, MaxRotationGraceWindowSeconds);

    /// <summary>Clamped to 1..20 tokens in the browser's cookie jar.</summary>
    public int EffectiveMaxTokensPerBrowser =>
        Math.Clamp(MaxTokensPerBrowser, MinTokensPerBrowser, MaxTokensPerBrowserLimit);
}
