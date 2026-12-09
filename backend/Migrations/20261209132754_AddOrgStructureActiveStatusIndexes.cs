using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddOrgStructureActiveStatusIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_JobPositions_DepartmentId",
                table: "JobPositions");

            migrationBuilder.CreateIndex(
                name: "IX_JobPositions_DepartmentId_IsActive_Name",
                table: "JobPositions",
                columns: new[] { "DepartmentId", "IsActive", "Name" });

            migrationBuilder.CreateIndex(
                name: "IX_JobPositions_IsActive_Name",
                table: "JobPositions",
                columns: new[] { "IsActive", "Name" });

            migrationBuilder.CreateIndex(
                name: "IX_Departments_IsActive_Name",
                table: "Departments",
                columns: new[] { "IsActive", "Name" });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_JobPositions_DepartmentId_IsActive_Name",
                table: "JobPositions");

            migrationBuilder.DropIndex(
                name: "IX_JobPositions_IsActive_Name",
                table: "JobPositions");

            migrationBuilder.DropIndex(
                name: "IX_Departments_IsActive_Name",
                table: "Departments");

            migrationBuilder.CreateIndex(
                name: "IX_JobPositions_DepartmentId",
                table: "JobPositions",
                column: "DepartmentId");
        }
    }
}
