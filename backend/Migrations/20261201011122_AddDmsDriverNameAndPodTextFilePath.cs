using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class AddDmsDriverNameAndPodTextFilePath : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_Tasks_CreatedById",
                table: "Tasks");

            migrationBuilder.DropIndex(
                name: "IX_TaskAttachments_TaskId",
                table: "TaskAttachments");

            migrationBuilder.AddColumn<Guid>(
                name: "ActiveSessionId",
                table: "Users",
                type: "uuid",
                nullable: true);

            migrationBuilder.AlterColumn<string>(
                name: "FilePath",
                table: "TaskAttachments",
                type: "text",
                nullable: false,
                oldClrType: typeof(string),
                oldType: "character varying(500)",
                oldMaxLength: 500);

            migrationBuilder.AddColumn<string>(
                name: "DriverName",
                table: "DmsDeliveryPerformances",
                type: "character varying(200)",
                maxLength: 200,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "FomsClientAccounts",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    ClientAccountId = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    ClientName = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    ContactPerson = table.Column<string>(type: "character varying(150)", maxLength: 150, nullable: true),
                    ContactNumber = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    Email = table.Column<string>(type: "character varying(150)", maxLength: 150, nullable: true),
                    Address = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: true),
                    AccountHandlerEmployeeNumber = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    AccountHandlerUserId = table.Column<Guid>(type: "uuid", nullable: true),
                    Status = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    AssignedCoordinatorId = table.Column<Guid>(type: "uuid", nullable: true),
                    LastSyncedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_FomsClientAccounts", x => x.Id);
                    table.ForeignKey(
                        name: "FK_FomsClientAccounts_Users_AccountHandlerUserId",
                        column: x => x.AccountHandlerUserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                    table.ForeignKey(
                        name: "FK_FomsClientAccounts_Users_AssignedCoordinatorId",
                        column: x => x.AssignedCoordinatorId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.SetNull);
                });

            migrationBuilder.CreateTable(
                name: "TaskFomsLiquidationDetails",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    TaskId = table.Column<Guid>(type: "uuid", nullable: false),
                    RequestId = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: false),
                    LiquidationId = table.Column<int>(type: "integer", nullable: true),
                    Requester = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    RequesterEmployeeId = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: true),
                    DeliveryReference = table.Column<string>(type: "character varying(100)", maxLength: 100, nullable: true),
                    LiquidationStatus = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    CorrectionReason = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: false),
                    DueDate = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    Amount = table.Column<decimal>(type: "numeric(18,2)", nullable: true),
                    CorrectionStatus = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    CorrectedReceiptsUrl = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true),
                    ResolutionRemarks = table.Column<string>(type: "character varying(1000)", maxLength: 1000, nullable: true),
                    FomsSyncStatus = table.Column<string>(type: "character varying(50)", maxLength: 50, nullable: false),
                    LastSyncedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    LastSyncError = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: true),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    UpdatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_TaskFomsLiquidationDetails", x => x.Id);
                    table.ForeignKey(
                        name: "FK_TaskFomsLiquidationDetails_Tasks_TaskId",
                        column: x => x.TaskId,
                        principalTable: "Tasks",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Tasks_CreatedAt",
                table: "Tasks",
                column: "CreatedAt");

            migrationBuilder.CreateIndex(
                name: "IX_Tasks_CreatedById_Status",
                table: "Tasks",
                columns: new[] { "CreatedById", "Status" });

            migrationBuilder.CreateIndex(
                name: "IX_Tasks_Status_AssignedDepartmentId_Deadline",
                table: "Tasks",
                columns: new[] { "Status", "AssignedDepartmentId", "Deadline" });

            migrationBuilder.CreateIndex(
                name: "IX_Tasks_TaskNumber",
                table: "Tasks",
                column: "TaskNumber");

            migrationBuilder.CreateIndex(
                name: "IX_TaskDeliveryDetails_CourierEmployeeId",
                table: "TaskDeliveryDetails",
                column: "CourierEmployeeId");

            migrationBuilder.CreateIndex(
                name: "IX_TaskDeliveryDetails_DmsOrderId",
                table: "TaskDeliveryDetails",
                column: "DmsOrderId");

            migrationBuilder.CreateIndex(
                name: "IX_TaskAttachments_TaskId_CreatedAt",
                table: "TaskAttachments",
                columns: new[] { "TaskId", "CreatedAt" });

            migrationBuilder.CreateIndex(
                name: "IX_DmsDeliveryPerformances_StarsTaskId",
                table: "DmsDeliveryPerformances",
                column: "StarsTaskId");

            migrationBuilder.CreateIndex(
                name: "IX_FomsClientAccounts_AccountHandlerUserId",
                table: "FomsClientAccounts",
                column: "AccountHandlerUserId");

            migrationBuilder.CreateIndex(
                name: "IX_FomsClientAccounts_AssignedCoordinatorId",
                table: "FomsClientAccounts",
                column: "AssignedCoordinatorId");

            migrationBuilder.CreateIndex(
                name: "IX_FomsClientAccounts_ClientAccountId",
                table: "FomsClientAccounts",
                column: "ClientAccountId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_FomsClientAccounts_Status",
                table: "FomsClientAccounts",
                column: "Status");

            migrationBuilder.CreateIndex(
                name: "IX_TaskFomsLiquidationDetails_LiquidationStatus",
                table: "TaskFomsLiquidationDetails",
                column: "LiquidationStatus");

            migrationBuilder.CreateIndex(
                name: "IX_TaskFomsLiquidationDetails_RequestId",
                table: "TaskFomsLiquidationDetails",
                column: "RequestId");

            migrationBuilder.CreateIndex(
                name: "IX_TaskFomsLiquidationDetails_TaskId",
                table: "TaskFomsLiquidationDetails",
                column: "TaskId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "FomsClientAccounts");

            migrationBuilder.DropTable(
                name: "TaskFomsLiquidationDetails");

            migrationBuilder.DropIndex(
                name: "IX_Tasks_CreatedAt",
                table: "Tasks");

            migrationBuilder.DropIndex(
                name: "IX_Tasks_CreatedById_Status",
                table: "Tasks");

            migrationBuilder.DropIndex(
                name: "IX_Tasks_Status_AssignedDepartmentId_Deadline",
                table: "Tasks");

            migrationBuilder.DropIndex(
                name: "IX_Tasks_TaskNumber",
                table: "Tasks");

            migrationBuilder.DropIndex(
                name: "IX_TaskDeliveryDetails_CourierEmployeeId",
                table: "TaskDeliveryDetails");

            migrationBuilder.DropIndex(
                name: "IX_TaskDeliveryDetails_DmsOrderId",
                table: "TaskDeliveryDetails");

            migrationBuilder.DropIndex(
                name: "IX_TaskAttachments_TaskId_CreatedAt",
                table: "TaskAttachments");

            migrationBuilder.DropIndex(
                name: "IX_DmsDeliveryPerformances_StarsTaskId",
                table: "DmsDeliveryPerformances");

            migrationBuilder.DropColumn(
                name: "ActiveSessionId",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "DriverName",
                table: "DmsDeliveryPerformances");

            migrationBuilder.AlterColumn<string>(
                name: "FilePath",
                table: "TaskAttachments",
                type: "character varying(500)",
                maxLength: 500,
                nullable: false,
                oldClrType: typeof(string),
                oldType: "text");

            migrationBuilder.CreateIndex(
                name: "IX_Tasks_CreatedById",
                table: "Tasks",
                column: "CreatedById");

            migrationBuilder.CreateIndex(
                name: "IX_TaskAttachments_TaskId",
                table: "TaskAttachments",
                column: "TaskId");
        }
    }
}
