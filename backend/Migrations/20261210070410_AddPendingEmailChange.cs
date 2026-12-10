using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddPendingEmailChange : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PendingEmail",
                table: "Users",
                type: "character varying(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "PendingEmailRequestedAt",
                table: "Users",
                type: "timestamp with time zone",
                nullable: true);

            // Expression index (not representable in the EF model), mirrored in DatabaseStartupDdl:
            // only rows with an email change in flight are indexed
            migrationBuilder.Sql(@"CREATE INDEX IF NOT EXISTS ""IX_Users_PendingEmail"" ON ""Users"" (LOWER(""PendingEmail"")) WHERE ""PendingEmail"" IS NOT NULL;");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(@"DROP INDEX IF EXISTS ""IX_Users_PendingEmail"";");

            migrationBuilder.DropColumn(
                name: "PendingEmail",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "PendingEmailRequestedAt",
                table: "Users");
        }
    }
}
