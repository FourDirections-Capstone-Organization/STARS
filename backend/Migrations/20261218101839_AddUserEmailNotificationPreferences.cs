using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddUserEmailNotificationPreferences : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // IF NOT EXISTS: DatabaseStartupDdl adds FomsClientAccounts.TinId before migrations run, so a plain
            // ADD COLUMN failed and rolled back this whole migration, leaving Users without the two columns
            // below and every user query (login included) failing with HTTP 500.
            migrationBuilder.Sql(
                """
                ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "EmailNotificationsEnabled" boolean NOT NULL DEFAULT FALSE;
                ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "EmailNotificationsPrompted" boolean NOT NULL DEFAULT FALSE;
                ALTER TABLE "FomsClientAccounts" ADD COLUMN IF NOT EXISTS "TinId" character varying(50) NULL;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "EmailNotificationsEnabled",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "EmailNotificationsPrompted",
                table: "Users");

            // TinId is owned by DatabaseStartupDdl, so it is not dropped here.
        }
    }
}
