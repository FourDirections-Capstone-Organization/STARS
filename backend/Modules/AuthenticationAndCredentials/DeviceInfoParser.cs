namespace Backend.Modules.AuthenticationAndCredentials;

public sealed record ParsedDeviceInfo(
    string DeviceName,
    string DeviceType,
    string Browser,
    string OperatingSystem);

/// <summary>
/// Zero-dependency User-Agent parser producing clean human-readable device labels.
/// </summary>
public static class DeviceInfoParser
{
    public static ParsedDeviceInfo Parse(string? userAgent)
    {
        if (string.IsNullOrWhiteSpace(userAgent))
        {
            return new ParsedDeviceInfo("Unknown Device", "Desktop", "Unknown Browser", "Unknown OS");
        }

        var ua = userAgent.Trim();

        var browser = DetectBrowser(ua);
        var (os, deviceType, deviceModel) = DetectOsAndDevice(ua);

        var deviceName = !string.IsNullOrEmpty(deviceModel)
            ? $"{browser} on {deviceModel}"
            : os != "Unknown OS"
                ? $"{browser} on {os}"
                : browser != "Unknown Browser"
                    ? $"{browser} Device"
                    : "Unknown Device";

        return new ParsedDeviceInfo(deviceName, deviceType, browser, os);
    }

    private static string DetectBrowser(string ua)
    {
        if (ua.Contains("Edg/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("EdgA/", StringComparison.OrdinalIgnoreCase) ||
            ua.Contains("EdgiOS/", StringComparison.OrdinalIgnoreCase))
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
