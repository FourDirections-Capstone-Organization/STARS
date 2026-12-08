using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddNotificationCategoryIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "IX_Notifications_RecipientId_CreatedAt",
                table: "Notifications",
                columns: new[] { "RecipientId", "CreatedAt" },
                descending: new[] { false, true });

            migrationBuilder.CreateIndex(
                name: "IX_Notifications_RecipientId_Type_CreatedAt",
                table: "Notifications",
                columns: new[] { "RecipientId", "Type", "CreatedAt" },
                descending: new[] { false, false, true });

            // Idempotent backfill of rows written before PushBack (4) and Announcement (10) were emitted:
            // rework notices were stored as TaskUpdated (1), announcements as TaskAssigned (0) with no task.
            migrationBuilder.Sql(
                """
                UPDATE "Notifications" SET "Type" = 4
                WHERE "Type" = 1 AND "Title" = 'Task Returned for Rework';
                """);

            migrationBuilder.Sql(
                """
                UPDATE "Notifications" SET "Type" = 10
                WHERE "Type" = 0 AND "RelatedTaskId" IS NULL
                  AND ("Title" LIKE 'Announcement: %' OR "Title" LIKE '[URGENT] %' OR "Title" LIKE '[IMPORTANT] %');
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            // Restore the types the previous code understood. SecurityAlert (11) rows are kept as is.
            migrationBuilder.Sql(
                """
                UPDATE "Notifications" SET "Type" = 1
                WHERE "Type" = 4 AND "Title" = 'Task Returned for Rework';
                """);

            migrationBuilder.Sql(
                """
                UPDATE "Notifications" SET "Type" = 0 WHERE "Type" = 10;
                """);

            migrationBuilder.DropIndex(
                name: "IX_Notifications_RecipientId_CreatedAt",
                table: "Notifications");

            migrationBuilder.DropIndex(
                name: "IX_Notifications_RecipientId_Type_CreatedAt",
                table: "Notifications");
        }
    }
}
