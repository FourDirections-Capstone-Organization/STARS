using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddTotpAuthenticatorMfa : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(@"
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""IsTotpEnabled"" boolean NOT NULL DEFAULT FALSE;
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpSecretEncrypted"" character varying(256) NULL;
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpPendingSecretEncrypted"" character varying(256) NULL;
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpEnrolledAt"" timestamp with time zone NULL;
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpLastUsedTimeStep"" bigint NULL;

                ALTER TABLE ""MfaChallenges"" ADD COLUMN IF NOT EXISTS ""EmailOtpSentAt"" timestamp with time zone NULL;
                ALTER TABLE ""MfaChallenges"" ADD COLUMN IF NOT EXISTS ""VerifiedMethod"" character varying(20) NULL;
            ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "IsTotpEnabled",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "TotpEnrolledAt",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "TotpLastUsedTimeStep",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "TotpPendingSecretEncrypted",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "TotpSecretEncrypted",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "EmailOtpSentAt",
                table: "MfaChallenges");

            migrationBuilder.DropColumn(
                name: "VerifiedMethod",
                table: "MfaChallenges");
        }
    }
}
