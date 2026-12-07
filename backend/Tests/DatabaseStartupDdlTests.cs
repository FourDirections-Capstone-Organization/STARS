using Backend.Data;
using Xunit;

namespace Backend.Tests;

public class DatabaseStartupDdlTests
{
    [Fact]
    public void StartupDdlSql_ContainsAllLiquidationStructuredDetailsAndPriorityColumns()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains("TaskFomsLiquidationDetails", sql);
        Assert.Contains("VoucherReference", sql);
        Assert.Contains("LeftoverCashReturned", sql);
        Assert.Contains("ReimbursementDue", sql);
        Assert.Contains("ExpenseSummary", sql);
        Assert.Contains("SupportingNotes", sql);
        Assert.Contains("Priority", sql);
    }

    [Fact]
    public void StartupDdlSql_ContainsAllUserLockoutColumns()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains("FailedLoginAttempts", sql);
        Assert.Contains("LockedOutAt", sql);
        Assert.Contains("LockoutReason", sql);
    }

    [Fact]
    public void StartupDdlSql_AddsIncrementalLoginLockoutColumnsIdempotently()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains(@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockoutEndUtc"" timestamp with time zone NULL;", sql);
        Assert.Contains(@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockoutTier"" integer NOT NULL DEFAULT 0;", sql);
        Assert.Contains(@"ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LastFailedLoginAt"" timestamp with time zone NULL;", sql);
    }

    [Fact]
    public void StartupDdlSql_CreatesTrustedDevicesTableAndIndexesIdempotently()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains(@"CREATE TABLE IF NOT EXISTS ""TrustedDevices""", sql);
        Assert.Contains(@"""UserId"" uuid NOT NULL CONSTRAINT ""FK_TrustedDevices_Users_UserId"" REFERENCES ""Users"" (""Id"") ON DELETE CASCADE", sql);
        Assert.Contains(@"""Selector"" character varying(64) NOT NULL", sql);
        Assert.Contains(@"""ValidatorHash"" character varying(128) NOT NULL", sql);
        Assert.Contains(@"""ExpiresAt"" timestamp with time zone NOT NULL", sql);
        Assert.Contains(@"""RevokedReason"" character varying(60) NULL", sql);
        Assert.Contains(@"CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TrustedDevices_Selector"" ON ""TrustedDevices"" (""Selector"");", sql);
        Assert.Contains(@"CREATE INDEX IF NOT EXISTS ""IX_TrustedDevices_UserId_RevokedAt_ExpiresAt"" ON ""TrustedDevices"" (""UserId"", ""RevokedAt"", ""ExpiresAt"");", sql);
    }

    [Fact]
    public void StartupDdlSql_AddsTrustedDeviceRotationGraceColumnsIdempotently()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        // Fresh databases get the columns from CREATE TABLE, existing ones from ALTER TABLE
        Assert.Contains(@"""PreviousValidatorHash"" character varying(128) NULL,", sql);
        Assert.Contains(@"""PreviousValidatorExpiresAt"" timestamp with time zone NULL,", sql);
        Assert.Contains(@"ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorHash"" character varying(128) NULL;", sql);
        Assert.Contains(@"ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorExpiresAt"" timestamp with time zone NULL;", sql);
        Assert.True(
            sql.IndexOf(@"CREATE TABLE IF NOT EXISTS ""TrustedDevices""", StringComparison.Ordinal)
            < sql.IndexOf(@"ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorHash""", StringComparison.Ordinal));
    }

    [Fact]
    public void StartupDdlSql_RegistersBothLatestMigrationsInHistory()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains("20261203095610_AddLiquidationStructuredDetailsAndPriority", sql);
        Assert.Contains("20261203105039_AddUserLockoutFields", sql);
        Assert.Contains("__EFMigrationsHistory", sql);
    }
}
