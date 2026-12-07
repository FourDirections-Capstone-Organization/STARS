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
    public void StartupDdlSql_RegistersBothLatestMigrationsInHistory()
    {
        var sql = DatabaseStartupDdl.StartupDdlSql;

        Assert.Contains("20261203095610_AddLiquidationStructuredDetailsAndPriority", sql);
        Assert.Contains("20261203105039_AddUserLockoutFields", sql);
        Assert.Contains("__EFMigrationsHistory", sql);
    }
}
