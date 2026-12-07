using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddTrustedDevices : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(@"
                CREATE TABLE IF NOT EXISTS ""TrustedDevices"" (
                    ""Id"" uuid NOT NULL,
                    ""UserId"" uuid NOT NULL,
                    ""Selector"" character varying(64) NOT NULL,
                    ""ValidatorHash"" character varying(128) NOT NULL,
                    ""DeviceName"" character varying(120) NOT NULL,
                    ""DeviceType"" character varying(30) NOT NULL,
                    ""Browser"" character varying(60) NOT NULL,
                    ""OperatingSystem"" character varying(60) NOT NULL,
                    ""IpAddress"" character varying(64) NULL,
                    ""Location"" character varying(160) NOT NULL,
                    ""CreatedAt"" timestamp with time zone NOT NULL,
                    ""LastUsedAt"" timestamp with time zone NOT NULL,
                    ""ExpiresAt"" timestamp with time zone NOT NULL,
                    ""RevokedAt"" timestamp with time zone NULL,
                    ""RevokedReason"" character varying(60) NULL,
                    CONSTRAINT ""PK_TrustedDevices"" PRIMARY KEY (""Id""),
                    CONSTRAINT ""FK_TrustedDevices_Users_UserId"" FOREIGN KEY (""UserId"") REFERENCES ""Users"" (""Id"") ON DELETE CASCADE
                );
                CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TrustedDevices_Selector"" ON ""TrustedDevices"" (""Selector"");
                CREATE INDEX IF NOT EXISTS ""IX_TrustedDevices_UserId_RevokedAt_ExpiresAt"" ON ""TrustedDevices"" (""UserId"", ""RevokedAt"", ""ExpiresAt"");
            ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "TrustedDevices");
        }
    }
}
