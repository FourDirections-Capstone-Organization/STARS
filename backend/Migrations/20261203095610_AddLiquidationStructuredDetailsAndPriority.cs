using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddLiquidationStructuredDetailsAndPriority : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "ExpenseSummary",
                table: "TaskFomsLiquidationDetails",
                type: "character varying(1000)",
                maxLength: 1000,
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "LeftoverCashReturned",
                table: "TaskFomsLiquidationDetails",
                type: "numeric(18,2)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "Priority",
                table: "TaskFomsLiquidationDetails",
                type: "character varying(30)",
                maxLength: 30,
                nullable: true);

            migrationBuilder.AddColumn<decimal>(
                name: "ReimbursementDue",
                table: "TaskFomsLiquidationDetails",
                type: "numeric(18,2)",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "SupportingNotes",
                table: "TaskFomsLiquidationDetails",
                type: "character varying(1000)",
                maxLength: 1000,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "VoucherReference",
                table: "TaskFomsLiquidationDetails",
                type: "character varying(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.Sql(@"
                CREATE TABLE IF NOT EXISTS ""LoginApprovalRequests"" (
                    ""Id"" uuid NOT NULL PRIMARY KEY,
                    ""UserId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE CASCADE,
                    ""ApprovalTokenHash"" character varying(128) NOT NULL,
                    ""Status"" character varying(20) NOT NULL,
                    ""DeviceName"" character varying(120) NOT NULL,
                    ""DeviceType"" character varying(30) NOT NULL,
                    ""Browser"" character varying(60) NOT NULL,
                    ""OperatingSystem"" character varying(60) NOT NULL,
                    ""IpAddress"" character varying(64) NULL,
                    ""Location"" character varying(160) NOT NULL,
                    ""CreatedAt"" timestamp with time zone NOT NULL,
                    ""ExpiresAt"" timestamp with time zone NOT NULL,
                    ""RespondedAt"" timestamp with time zone NULL,
                    ""RespondedBySessionId"" uuid NULL,
                    ""ApprovedSessionId"" uuid NULL
                );

                CREATE TABLE IF NOT EXISTS ""UserSessions"" (
                    ""Id"" uuid NOT NULL PRIMARY KEY,
                    ""UserId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE CASCADE,
                    ""RefreshTokenHash"" character varying(128) NOT NULL,
                    ""RefreshTokenExpiry"" timestamp with time zone NOT NULL,
                    ""DeviceName"" character varying(120) NOT NULL,
                    ""DeviceType"" character varying(30) NOT NULL,
                    ""Browser"" character varying(60) NOT NULL,
                    ""OperatingSystem"" character varying(60) NOT NULL,
                    ""IpAddress"" character varying(64) NULL,
                    ""Location"" character varying(160) NOT NULL,
                    ""CreatedAt"" timestamp with time zone NOT NULL,
                    ""LastActivityAt"" timestamp with time zone NOT NULL,
                    ""RevokedAt"" timestamp with time zone NULL,
                    ""RevokedReason"" character varying(60) NULL
                );

                CREATE INDEX IF NOT EXISTS ""IX_AuditLogs_UserId_Module_Timestamp"" ON ""AuditLogs"" (""UserId"", ""Module"", ""Timestamp"");
                CREATE INDEX IF NOT EXISTS ""IX_LoginApprovalRequests_UserId_Status_ExpiresAt"" ON ""LoginApprovalRequests"" (""UserId"", ""Status"", ""ExpiresAt"");
                CREATE INDEX IF NOT EXISTS ""IX_UserSessions_RefreshTokenHash"" ON ""UserSessions"" (""RefreshTokenHash"");
                CREATE INDEX IF NOT EXISTS ""IX_UserSessions_UserId_RevokedAt"" ON ""UserSessions"" (""UserId"", ""RevokedAt"");
            ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "LoginApprovalRequests");

            migrationBuilder.DropTable(
                name: "UserSessions");

            migrationBuilder.DropIndex(
                name: "IX_AuditLogs_UserId_Module_Timestamp",
                table: "AuditLogs");

            migrationBuilder.DropColumn(
                name: "ExpenseSummary",
                table: "TaskFomsLiquidationDetails");

            migrationBuilder.DropColumn(
                name: "LeftoverCashReturned",
                table: "TaskFomsLiquidationDetails");

            migrationBuilder.DropColumn(
                name: "Priority",
                table: "TaskFomsLiquidationDetails");

            migrationBuilder.DropColumn(
                name: "ReimbursementDue",
                table: "TaskFomsLiquidationDetails");

            migrationBuilder.DropColumn(
                name: "SupportingNotes",
                table: "TaskFomsLiquidationDetails");

            migrationBuilder.DropColumn(
                name: "VoucherReference",
                table: "TaskFomsLiquidationDetails");
        }
    }
}
