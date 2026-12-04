using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.Analytics;

/// <summary>
/// Shared cache key for active KPI configuration snapshots. The calculation engine reads it;
/// every Manager write (create / new version / delete) invalidates it immediately.
/// </summary>
public static class KpiConfigurationCache
{
    public const string ActiveConfigurationsKey = "kpi:active-configurations";

    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(60);

    public static void Invalidate(IMemoryCache? cache) => cache?.Remove(ActiveConfigurationsKey);
}
