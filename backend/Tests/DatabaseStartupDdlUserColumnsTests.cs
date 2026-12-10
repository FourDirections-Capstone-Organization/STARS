using Backend.Data;
using Backend.Models;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata;
using Xunit;

namespace Backend.Tests;

/// <summary>
/// Production falls back to DatabaseStartupDdl when MigrateAsync fails. Every User query selects every mapped
/// column, so a Users column added only through an EF migration makes every login return HTTP 500 until the
/// migration runs. This guard fails when a new Users column has no idempotent startup DDL line.
/// </summary>
public class DatabaseStartupDdlUserColumnsTests
{
    // Columns that existed before the startup DDL fallback was introduced. Do not add new columns here:
    // add an ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS line to DatabaseStartupDdl instead.
    private static readonly HashSet<string> BaselineColumns = new(StringComparer.Ordinal)
    {
        "AvailabilityStatus", "ContactNumber", "CreatedAt", "DepartmentId", "Email", "EmailVerificationToken",
        "EmailVerificationTokenExpiry", "EmployeeNumber", "EmploymentStatus", "FirstName", "HasAcceptedTerms",
        "HireDate", "Id", "IsActive", "IsDeactivated", "IsEmailVerified", "IsPasswordChanged", "JobPositionId",
        "LastActivityAt", "LastName", "MiddleName", "PasswordHash", "PasswordResetToken", "PasswordResetTokenExpiry",
        "RefreshToken", "RefreshTokenExpiry", "Role", "Suffix", "TermsAcceptedAt", "TermsVersionAccepted",
        "UpdatedAt", "Username",
    };

    [Fact]
    public void EveryUsersColumn_IsInBaselineOrAddedIdempotentlyByStartupDdl()
    {
        using var db = new AppDbContext(new DbContextOptionsBuilder<AppDbContext>()
            .UseNpgsql("Host=localhost;Database=model_only") // never opens a connection
            .Options);
        var entity = db.Model.FindEntityType(typeof(User))!;
        var table = StoreObjectIdentifier.Table(entity.GetTableName()!, entity.GetSchema());

        var missing = entity.GetProperties()
            .Select(p => p.GetColumnName(table)!)
            .Where(c => !BaselineColumns.Contains(c))
            .Where(c => !DatabaseStartupDdl.StartupDdlSql.Contains(
                $@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""{c}""", StringComparison.Ordinal))
            .OrderBy(c => c)
            .ToList();

        Assert.True(missing.Count == 0,
            "Users columns without an idempotent startup DDL line: " + string.Join(", ", missing));
    }

    [Fact]
    public void StartupDdl_AddsTempPasswordExpiresAtUtcIdempotently()
    {
        Assert.Contains(
            @"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TempPasswordExpiresAtUtc"" timestamp with time zone NULL;",
            DatabaseStartupDdl.StartupDdlSql);
    }
}
