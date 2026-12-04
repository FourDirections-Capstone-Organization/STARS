using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddRoleBasedKpiVersioningAndCalcParams : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "CalendarType",
                table: "KpiConfigurations",
                type: "character varying(20)",
                maxLength: 20,
                nullable: false,
                defaultValue: "Calendar");

            migrationBuilder.AddColumn<bool>(
                name: "ExcludeCancelledTasks",
                table: "KpiConfigurations",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "ExcludeCustomerCausedFailures",
                table: "KpiConfigurations",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "ExcludeOnHoldTime",
                table: "KpiConfigurations",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<int>(
                name: "FiscalYearStartMonth",
                table: "KpiConfigurations",
                type: "integer",
                nullable: false,
                defaultValue: 1);

            migrationBuilder.AddColumn<int>(
                name: "MinimumTaskCount",
                table: "KpiConfigurations",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<int>(
                name: "NewHireGraceDays",
                table: "KpiConfigurations",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<int>(
                name: "OnTimeGraceWindowMinutes",
                table: "KpiConfigurations",
                type: "integer",
                nullable: false,
                defaultValue: 0);

            migrationBuilder.AddColumn<Guid>(
                name: "ParentConfigurationId",
                table: "KpiConfigurations",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ReportingPeriodType",
                table: "KpiConfigurations",
                type: "character varying(20)",
                maxLength: 20,
                nullable: false,
                defaultValue: "Monthly");

            migrationBuilder.AddColumn<int>(
                name: "VersionNumber",
                table: "KpiConfigurations",
                type: "integer",
                nullable: false,
                defaultValue: 1);

            migrationBuilder.CreateIndex(
                name: "IX_KpiConfigurations_ParentConfigurationId",
                table: "KpiConfigurations",
                column: "ParentConfigurationId");

            migrationBuilder.CreateIndex(
                name: "IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate",
                table: "KpiConfigurations",
                columns: new[] { "TargetRole", "IsActive", "EffectiveStartDate" });

            migrationBuilder.AddForeignKey(
                name: "FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId",
                table: "KpiConfigurations",
                column: "ParentConfigurationId",
                principalTable: "KpiConfigurations",
                principalColumn: "Id",
                onDelete: ReferentialAction.SetNull);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId",
                table: "KpiConfigurations");

            migrationBuilder.DropIndex(
                name: "IX_KpiConfigurations_ParentConfigurationId",
                table: "KpiConfigurations");

            migrationBuilder.DropIndex(
                name: "IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "CalendarType",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "ExcludeCancelledTasks",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "ExcludeCustomerCausedFailures",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "ExcludeOnHoldTime",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "FiscalYearStartMonth",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "MinimumTaskCount",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "NewHireGraceDays",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "OnTimeGraceWindowMinutes",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "ParentConfigurationId",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "ReportingPeriodType",
                table: "KpiConfigurations");

            migrationBuilder.DropColumn(
                name: "VersionNumber",
                table: "KpiConfigurations");
        }
    }
}
