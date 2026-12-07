using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddTrustedDeviceRotationGrace : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(@"
                ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorHash"" character varying(128) NULL;
                ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorExpiresAt"" timestamp with time zone NULL;
            ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PreviousValidatorExpiresAt",
                table: "TrustedDevices");

            migrationBuilder.DropColumn(
                name: "PreviousValidatorHash",
                table: "TrustedDevices");
        }
    }
}
