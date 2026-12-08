using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.Analytics;

/// <summary>
/// Shared cache keys for active KPI configuration snapshots and the read-only Reports template catalog.
/// The calculation engine and GET /api/kpi/templates read them; every Manager write
/// (create / new version / delete) invalidates both immediately.
/// </summary>
public static class KpiConfigurationCache
{
    public const string ActiveConfigurationsKey = "kpi:active-configurations";
    public const string ReportTemplatesKey = "kpi:report-templates";

    public static readonly TimeSpan Ttl = TimeSpan.FromSeconds(60);

    public static void Invalidate(IMemoryCache? cache)
    {
        if (cache == null) return;
        cache.Remove(ActiveConfigurationsKey);
        cache.Remove(ReportTemplatesKey);
    }
}
