using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddCollectionOutcomeFomsSyncStatus : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Defect #99: FOMS sync result of the recorded collection outcome, so a failed callback stays visible.
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(
                """
                ALTER TABLE "TaskFomsCollectionDetails" ADD COLUMN IF NOT EXISTS "FomsSyncStatus" character varying(50) NULL;
                ALTER TABLE "TaskFomsCollectionDetails" ADD COLUMN IF NOT EXISTS "LastSyncError" character varying(500) NULL;
                ALTER TABLE "TaskFomsCollectionDetails" ADD COLUMN IF NOT EXISTS "LastSyncedAt" timestamp with time zone NULL;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "FomsSyncStatus",
                table: "TaskFomsCollectionDetails");

            migrationBuilder.DropColumn(
                name: "LastSyncError",
                table: "TaskFomsCollectionDetails");

            migrationBuilder.DropColumn(
                name: "LastSyncedAt",
                table: "TaskFomsCollectionDetails");
        }
    }
}
