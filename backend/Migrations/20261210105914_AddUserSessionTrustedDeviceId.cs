using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddUserSessionTrustedDeviceId : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(@"ALTER TABLE ""UserSessions"" ADD COLUMN IF NOT EXISTS ""TrustedDeviceId"" uuid NULL;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "TrustedDeviceId",
                table: "UserSessions");
        }
    }
}
