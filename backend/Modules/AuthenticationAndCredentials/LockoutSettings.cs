namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Progressive login lockout configuration (section "LockoutSettings").
/// Raw values may come from configuration; always read the Effective* members, which clamp
/// them to the limits below regardless of configuration:
/// <list type="bullet">
/// <item>5 attempts per tier (OWASP Authentication Cheat Sheet; PCI DSS v4.0 Req 8.3.4 caps at 10).</item>
/// <item>15 / 30 / 60 minute tiers (NIST SP 800-53 AC-7 and CIS baseline of 15 min; PCI DSS 30 min;
/// OWASP 2x backoff with a 60 minute ceiling so a lockout is never permanent, NIST SP 800-63B-4 §3.2.2).</item>
/// <item>Tier decays back to 0 after 24 hours without a failed attempt.</item>
/// </list>
/// </summary>
public class LockoutSettings
{
    public const string SectionName = "LockoutSettings";

    public const int MinAttemptsPerTier = 3;
    public const int MaxAttemptsPerTier = 10;
    public const int MinTierDurationMinutes = 1;
    public const int MaxTierDurationMinutes = 24 * 60;
    public const int MinTierResetWindowHours = 1;
    public const int MaxTierResetWindowHours = 7 * 24;
    public const int MinPersistentRetryLogThreshold = 1;
    public const int MaxPersistentRetryLogThreshold = 20;

    private static readonly int[] DefaultTierDurationsMinutes = [15, 30, 60];

    public int AttemptsPerTier { get; set; } = 5;

    /// <summary>
    /// Null by default on purpose: the configuration binder appends to a pre-filled array instead of
    /// replacing it, so the [15, 30, 60] default is applied by <see cref="EffectiveTierDurationsMinutes"/>.
    /// </summary>
    public int[]? TierDurationsMinutes { get; set; }

    public int TierResetWindowHours { get; set; } = 24;

    /// <summary>Blocked attempts during one active lockout before a single persistent-retry audit entry is written.</summary>
    public int PersistentRetryLogThreshold { get; set; } = 3;

    /// <summary>Clamped to 3..10 consecutive failures.</summary>
    public int EffectiveAttemptsPerTier => Math.Clamp(AttemptsPerTier, MinAttemptsPerTier, MaxAttemptsPerTier);

    /// <summary>Each tier clamped to 1..1440 minutes; missing or empty configuration falls back to [15, 30, 60].</summary>
    public IReadOnlyList<int> EffectiveTierDurationsMinutes =>
        TierDurationsMinutes is { Length: > 0 }
            ? TierDurationsMinutes.Select(m => Math.Clamp(m, MinTierDurationMinutes, MaxTierDurationMinutes)).ToArray()
            : DefaultTierDurationsMinutes;

    /// <summary>Clamped to 1..168 hours.</summary>
    public int EffectiveTierResetWindowHours => Math.Clamp(TierResetWindowHours, MinTierResetWindowHours, MaxTierResetWindowHours);

    /// <summary>Clamped to 1..20 blocked attempts.</summary>
    public int EffectivePersistentRetryLogThreshold =>
        Math.Clamp(PersistentRetryLogThreshold, MinPersistentRetryLogThreshold, MaxPersistentRetryLogThreshold);

    /// <summary>
    /// Lockout duration for a 1-indexed tier. Tiers below 1 are treated as tier 1; tiers past the
    /// configured list stay at the last (ceiling) duration, so backoff is never unbounded.
    /// </summary>
    public int GetLockoutDurationMinutes(int tier)
    {
        var durations = EffectiveTierDurationsMinutes;
        var index = Math.Clamp(tier, 1, durations.Count) - 1;
        return durations[index];
    }
}
