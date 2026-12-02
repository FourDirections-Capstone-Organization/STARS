using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Caching.Memory;

namespace Backend.Modules.AuthenticationAndCredentials;

public interface IIpLocationResolver
{
    Task<string> ResolveLocationAsync(string? ipAddress, IHeaderDictionary? headers = null, CancellationToken cancellationToken = default);
}

/// <summary>
/// Cache-first approximate IP geolocation resolver:
/// 1. Reverse-proxy geo headers (CF-IPCountry, X-Vercel-IP-City/Country, X-AppEngine-City)
/// 2. Loopback / RFC1918 private IPs -> "Local Network" (0 ms, 0 network calls)
/// 3. 24h IMemoryCache lookup
/// 4. Lightweight 800ms-timeout HTTP lookup with graceful fallback
/// </summary>
public sealed class IpLocationResolver : IIpLocationResolver
{
    public const string HttpClientName = "IpLocationResolver";
    private const string UnavailableLabel = "Approximate location unavailable";
    private static readonly TimeSpan CacheTtl = TimeSpan.FromHours(24);

    private readonly IMemoryCache _cache;
    private readonly IHttpClientFactory _httpClientFactory;

    public IpLocationResolver(IMemoryCache cache, IHttpClientFactory httpClientFactory)
    {
        _cache = cache;
        _httpClientFactory = httpClientFactory;
    }

    public async Task<string> ResolveLocationAsync(
        string? ipAddress,
        IHeaderDictionary? headers = null,
        CancellationToken cancellationToken = default)
    {
        // 1. Check reverse-proxy geo headers first (0 network calls)
        var headerLocation = TryResolveFromHeaders(headers);
        if (!string.IsNullOrEmpty(headerLocation))
            return headerLocation;

        if (string.IsNullOrWhiteSpace(ipAddress))
            return UnavailableLabel;

        var normalizedIp = NormalizeIp(ipAddress);
        if (string.IsNullOrEmpty(normalizedIp))
            return UnavailableLabel;

        // 2. Fast-path private / loopback IP addresses
        if (IsPrivateOrLoopback(normalizedIp))
            return "Local Network";

        // 3. Check 24h IMemoryCache
        var cacheKey = $"geo:ip:{normalizedIp}";
        if (_cache.TryGetValue(cacheKey, out string? cachedLocation) && !string.IsNullOrEmpty(cachedLocation))
            return cachedLocation;

        // 4. Lightweight external lookup with strict 800ms timeout
        var resolved = await LookupExternalAsync(normalizedIp, cancellationToken);
        _cache.Set(cacheKey, resolved, CacheTtl);
        return resolved;
    }

    private static string? TryResolveFromHeaders(IHeaderDictionary? headers)
    {
        if (headers == null) return null;

        var vercelCity = headers["X-Vercel-IP-City"].FirstOrDefault();
        var vercelCountry = headers["X-Vercel-IP-Country"].FirstOrDefault();
        if (!string.IsNullOrWhiteSpace(vercelCity) && !string.IsNullOrWhiteSpace(vercelCountry))
            return $"{Uri.UnescapeDataString(vercelCity)}, {vercelCountry}";

        var appEngineCity = headers["X-AppEngine-City"].FirstOrDefault();
        var appEngineCountry = headers["X-AppEngine-Country"].FirstOrDefault();
        if (!string.IsNullOrWhiteSpace(appEngineCity) && !string.IsNullOrWhiteSpace(appEngineCountry))
            return $"{appEngineCity}, {appEngineCountry}";

        var cfCountry = headers["CF-IPCountry"].FirstOrDefault();
        if (!string.IsNullOrWhiteSpace(cfCountry) &&
            !string.Equals(cfCountry, "XX", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(cfCountry, "T1", StringComparison.OrdinalIgnoreCase))
            return cfCountry;

        return null;
    }

    private static string NormalizeIp(string ipAddress)
    {
        var trimmed = ipAddress.Split(',')[0].Trim();
        if (IPAddress.TryParse(trimmed, out var parsed))
        {
            if (parsed.IsIPv4MappedToIPv6)
                parsed = parsed.MapToIPv4();
            return parsed.ToString();
        }
        return trimmed;
    }

    public static bool IsPrivateOrLoopback(string ipString)
    {
        if (!IPAddress.TryParse(ipString, out var ip))
            return false;

        if (ip.IsIPv4MappedToIPv6)
            ip = ip.MapToIPv4();

        if (IPAddress.IsLoopback(ip))
            return true;

        var bytes = ip.GetAddressBytes();
        if (bytes.Length == 4)
        {
            // 10.0.0.0/8
            if (bytes[0] == 10) return true;
            // 172.16.0.0/12
            if (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) return true;
            // 192.168.0.0/16
            if (bytes[0] == 192 && bytes[1] == 168) return true;
            // 169.254.0.0/16 (link-local)
            if (bytes[0] == 169 && bytes[1] == 254) return true;
        }
        else if (bytes.Length == 16)
        {
            // fc00::/7 unique local IPv6 or fe80::/10 link-local
            if ((bytes[0] & 0xfe) == 0xfc) return true;
            if (bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80) return true;
        }

        return false;
    }

    private async Task<string> LookupExternalAsync(string ip, CancellationToken cancellationToken)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            cts.CancelAfter(TimeSpan.FromMilliseconds(800));

            var client = _httpClientFactory.CreateClient(HttpClientName);
            using var response = await client.GetAsync(
                $"http://ip-api.com/json/{Uri.EscapeDataString(ip)}?fields=status,city,regionName,country",
                cts.Token);

            if (!response.IsSuccessStatusCode)
                return UnavailableLabel;

            await using var stream = await response.Content.ReadAsStreamAsync(cts.Token);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: cts.Token);
            var root = doc.RootElement;

            if (root.TryGetProperty("status", out var statusProp) &&
                string.Equals(statusProp.GetString(), "success", StringComparison.OrdinalIgnoreCase))
            {
                var parts = new List<string>(3);
                if (root.TryGetProperty("city", out var cityProp))
                {
                    var city = cityProp.GetString();
                    if (!string.IsNullOrWhiteSpace(city)) parts.Add(city);
                }
                if (root.TryGetProperty("regionName", out var regionProp))
                {
                    var region = regionProp.GetString();
                    if (!string.IsNullOrWhiteSpace(region)) parts.Add(region);
                }
                if (root.TryGetProperty("country", out var countryProp))
                {
                    var country = countryProp.GetString();
                    if (!string.IsNullOrWhiteSpace(country)) parts.Add(country);
                }

                if (parts.Count > 0)
                    return string.Join(", ", parts);
            }
        }
        catch
        {
            // Non-blocking fallback: never fail or delay login on geolocation errors
        }

        return UnavailableLabel;
    }
}
