using Backend.Models;
using Backend.Modules.DmsIntegration;
using Backend.Modules.FomsIntegration;

namespace Backend.Modules.AuthenticationAndCredentials;

/// <summary>
/// Pushes a newly issued temporary password to DMS and FOMS (for the systems the user is assigned to) in
/// parallel, waiting at most <see cref="Timeout"/> so a slow companion never stalls the caller. Failures and
/// timeouts are logged and never fatal; the password itself is never logged (SEC-18).
/// </summary>
internal static class CompanionPasswordSync
{
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(3);

    public static async System.Threading.Tasks.Task SyncTemporaryPasswordAsync(
        User user,
        string fullName,
        string tempPassword,
        IDmsIntegrationService? dmsService,
        IFomsIntegrationService? fomsService,
        ILogger logger)
    {
        var allowedSystems = (user.AllowedSystems ?? "STARS")
            .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(s => s.ToUpperInvariant())
            .ToList();

        var employeeNumber = user.EmployeeNumber;
        var dmsRole = user.DmsRole ?? "Encoder";
        var syncTasks = new List<System.Threading.Tasks.Task>(2);

        if (allowedSystems.Contains("DMS") && dmsService is { IsConfigured: true })
        {
            syncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await dmsService.ProvisionEmployeeAsync(employeeNumber, fullName, dmsRole, null, tempPassword, null);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "Failed to sync temporary password to DMS for {EmployeeNumber}", employeeNumber);
                }
            }));
        }

        if (allowedSystems.Contains("FOMS") && fomsService is { IsConfigured: true })
        {
            syncTasks.Add(System.Threading.Tasks.Task.Run(async () =>
            {
                try
                {
                    await fomsService.SyncPasswordAsync(employeeNumber, tempPassword);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "Failed to sync temporary password to FOMS for {EmployeeNumber}", employeeNumber);
                }
            }));
        }

        if (syncTasks.Count == 0)
            return;

        var all = System.Threading.Tasks.Task.WhenAll(syncTasks);
        var finished = await System.Threading.Tasks.Task.WhenAny(all, System.Threading.Tasks.Task.Delay(Timeout));
        if (finished != all)
            logger.LogWarning("Companion temporary password sync timed out after {Seconds}s for {EmployeeNumber}", Timeout.TotalSeconds, employeeNumber);
    }
}
