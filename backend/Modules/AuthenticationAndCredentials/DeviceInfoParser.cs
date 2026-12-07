namespace Backend.Modules.AuthenticationAndCredentials;

public sealed record ParsedDeviceInfo(
    string DeviceName,
    string DeviceType,
    string Browser,
    string OperatingSystem);

/// <summary>
/// Zero-dependency User-Agent parser producing clean human-readable device labels.
/// Prefers the low-entropy User-Agent Client Hints (Sec-CH-UA, Sec-CH-UA-Platform) when the browser
/// sends them, since Chromium User-Agent reduction and Edge site-compatibility overrides can drop the
/// "Edg/" token from the legacy header (Microsoft Edge User-Agent guidance).
/// </summary>
public static class DeviceInfoParser
{
    private const string UnknownBrowser = "Unknown Browser";
    private const string UnknownOs = "Unknown OS";

    public static ParsedDeviceInfo Parse(string? userAgent) => Parse(userAgent, null, null);

    /// <summary>
    /// Parses the device, taking the browser from <paramref name="secChUa"/> and the operating system from
    /// <paramref name="secChUaPlatform"/> when they name a known brand or platform, and from
    /// <paramref name="userAgent"/> otherwise. Firefox and Safari send no Client Hints, so they parse as before.
    /// </summary>
    public static ParsedDeviceInfo Parse(string? userAgent, string? secChUa, string? secChUaPlatform)
    {
        var hintBrowser = DetectBrowserFromClientHints(secChUa);
        var hintOs = DetectOsFromClientHints(secChUaPlatform);

        if (string.IsNullOrWhiteSpace(userAgent) && hintBrowser is null && hintOs is null)
        {
            return new ParsedDeviceInfo("Unknown Device", "Desktop", UnknownBrowser, UnknownOs);
        }

        var ua = userAgent?.Trim() ?? string.Empty;

        var browser = hintBrowser ?? DetectBrowser(ua);
        var (os, deviceType, deviceModel) = DetectOsAndDevice(ua);

        if (hintOs is not null && hintOs != os)
        {
            (os, deviceType, deviceModel) = DefaultDeviceForOs(hintOs);
        }

        var deviceName = !string.IsNullOrEmpty(deviceModel)
            ? $"{browser} on {deviceModel}"
            : os != UnknownOs
                ? $"{browser} on {os}"
                : browser != UnknownBrowser
                    ? $"{browser} Device"
                    : "Unknown Device";

        return new ParsedDeviceInfo(deviceName, deviceType, browser, os);
    }

    /// <summary>
    /// Sec-CH-UA is a list of quoted brands (e.g. <c>"Microsoft Edge";v="126", "Chromium";v="126",
    /// "Not/A)Brand";v="8"</c>). Only a specific brand decides; "Chromium" alone and GREASE brands fall back
    /// to the User-Agent.
    /// </summary>
    private static string? DetectBrowserFromClientHints(string? secChUa)
    {
        if (string.IsNullOrWhiteSpace(secChUa))
            return null;

        if (secChUa.Contains("\"Microsoft Edge", StringComparison.OrdinalIgnoreCase))
            return "Edge";

        if (secChUa.Contains("\"Opera", StringComparison.OrdinalIgnoreCase))
            return "Opera";

        if (secChUa.Contains("\"Samsung Internet\"", StringComparison.OrdinalIgnoreCase))
            return "Samsung Internet";

        if (secChUa.Contains("\"Google Chrome\"", StringComparison.OrdinalIgnoreCase) ||
            secChUa.Contains("\"Brave\"", StringComparison.OrdinalIgnoreCase))
            return "Chrome";

        return null;
    }

    /// <summary>
    /// Sec-CH-UA-Platform is a single quoted value. Labels match <see cref="DetectOsAndDevice"/> so records
    /// written from either header compare equal for device binding.
    /// </summary>
    private static string? DetectOsFromClientHints(string? secChUaPlatform)
    {
        if (string.IsNullOrWhiteSpace(secChUaPlatform))
            return null;

        var platform = secChUaPlatform.Trim().Trim('"').Trim();

        if (platform.Equals("Windows", StringComparison.OrdinalIgnoreCase))
            return "Windows";
        if (platform.Equals("macOS", StringComparison.OrdinalIgnoreCase))
            return "macOS";
        if (platform.Equals("Android", StringComparison.OrdinalIgnoreCase))
            return "Android";
        if (platform.Equals("iOS", StringComparison.OrdinalIgnoreCase))
            return "iOS";
        if (platform.Equals("Linux", StringComparison.OrdinalIgnoreCase))
            return "Linux";
        if (platform.Equals("Chrome OS", StringComparison.OrdinalIgnoreCase) ||
            platform.Equals("Chromium OS", StringComparison.OrdinalIgnoreCase))
            return "ChromeOS";

        return null;
    }

    private static (string Os, string DeviceType, string? DeviceModel) DefaultDeviceForOs(string os) => os switch
    {
        "Android" => ("Android", "Mobile", "Android"),
        "iOS" => ("iOS", "Mobile", "iPhone"),
        "ChromeOS" => ("ChromeOS", "Desktop", "Chromebook"),
        _ => (os, "Desktop", os)
    };

    private static string DetectBrowser(string ua)
    {
        if (ua.Length == 0)
            return UnknownBrowser;

        if (ua.Contains("Edg/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("EdgA/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("EdgiOS/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("Edge/", StringComparison.OrdinalIgnoreCase))
            return "Edge";

        if (ua.Contains("OPR/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("Opera", StringComparison.OrdinalIgnoreCase))
            return "Opera";

        if (ua.Contains("Firefox/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("FxiOS/", StringComparison.OrdinalIgnoreCase))
            return "Firefox";

        if (ua.Contains("SamsungBrowser/", StringComparison.OrdinalIgnoreCase))
            return "Samsung Internet";

        if (ua.Contains("Chrome/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("CriOS/", StringComparison.OrdinalIgnoreCase))
            return "Chrome";

        if (ua.Contains("Safari/", StringComparison.OrdinalIgnoreCase) &&
            !ua.Contains("Chrome/", StringComparison.OrdinalIgnoreCase) &&
            !ua.Contains("Chromium/", StringComparison.OrdinalIgnoreCase))
            return "Safari";

        if (ua.Contains("curl/", StringComparison.OrdinalIgnoreCase))
            return "cURL";

        if (ua.Contains("PostmanRuntime/", StringComparison.OrdinalIgnoreCase))
            return "Postman";

        return "Unknown Browser";
    }

    private static (string Os, string DeviceType, string? DeviceModel) DetectOsAndDevice(string ua)
    {
        if (ua.Contains("iPhone", StringComparison.OrdinalIgnoreCase))
            return ("iOS", "Mobile", "iPhone");

        if (ua.Contains("iPad", StringComparison.OrdinalIgnoreCase))
            return ("iPadOS", "Tablet", "iPad");

        if (ua.Contains("Android", StringComparison.OrdinalIgnoreCase))
        {
            var isTablet = !ua.Contains("Mobile", StringComparison.OrdinalIgnoreCase);
            return ("Android", isTablet ? "Tablet" : "Mobile", isTablet ? "Android Tablet" : "Android");
        }

        if (ua.Contains("Windows NT", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("Windows", StringComparison.OrdinalIgnoreCase))
            return ("Windows", "Desktop", "Windows");

        if (ua.Contains("Macintosh", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("Mac OS X", StringComparison.OrdinalIgnoreCase))
            return ("macOS", "Desktop", "macOS");

        if (ua.Contains("CrOS", StringComparison.OrdinalIgnoreCase))
            return ("ChromeOS", "Desktop", "Chromebook");

        if (ua.Contains("Linux", StringComparison.OrdinalIgnoreCase))
            return ("Linux", "Desktop", "Linux");

        return ("Unknown OS", "Desktop", null);
    }
}
