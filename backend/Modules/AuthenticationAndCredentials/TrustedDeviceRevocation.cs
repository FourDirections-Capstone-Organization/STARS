using Backend.Data;
using Backend.Models;
using Microsoft.EntityFrameworkCore;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Bulk trusted-device revocation shared by AuthService (password change/reset, onboarding, authenticator
/// changes, self-service) and UserService (deactivation, archiving). NIST SP 800-63B-4 §4 / OWASP MFA Cheat
/// Sheet: every persistent device-trust artifact dies when credentials or authenticators change.
/// </summary>
public static class TrustedDeviceRevocation
{
    /// <summary>
    /// Marks every active (non-revoked, non-expired) trusted device of the user as revoked and negative-caches
    /// each selector, so a stale cookie is rejected without a PostgreSQL query. The caller saves; the cache is
    /// updated first on purpose (fail closed: if the save fails, the devices still cannot skip MFA here).
    /// </summary>
    /// <returns>The number of devices revoked.</returns>
    public static async Task<int> RevokeAllActiveAsync(
        AppDbContext db, ITrustedDeviceCache? cache, Guid userId, string reason, DateTime now)
    {
        var devices = await db.TrustedDevices
            .Where(d => d.UserId == userId && d.RevokedAt == null && d.ExpiresAt > now)
            .ToListAsync();

        foreach (var device in devices)
        {
            Revoke(device, cache, reason, now);
        }

        return devices.Count;
    }

    /// <summary>Revokes one tracked device and negative-caches its selector. The caller saves.</summary>
    public static void Revoke(TrustedDevice device, ITrustedDeviceCache? cache, string reason, DateTime now)
    {
        device.RevokedAt = now;
        device.RevokedReason = reason;
        cache?.MarkRevoked(device.Selector, device.UserId, device.ExpiresAt);
    }
}
