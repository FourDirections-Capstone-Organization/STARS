using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Backend.Migrations
{
    /// <inheritdoc />
    public partial class ReplaceLoginApprovalWithMfaOtp : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            // Idempotent: DatabaseStartupDdl applies the same schema before MigrateAsync() runs.
            migrationBuilder.Sql(@"
                DROP TABLE IF EXISTS ""LoginApprovalRequests"";

                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""MfaConsecutiveFailedAttempts"" integer NOT NULL DEFAULT 0;
                ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""MfaLockedUntil"" timestamp with time zone NULL;

                CREATE TABLE IF NOT EXISTS ""MfaChallenges"" (
                    ""Id"" uuid NOT NULL,
                    ""UserId"" uuid NOT NULL,
                    ""ChallengeTokenHash"" character varying(128) NOT NULL,
                    ""OtpCodeHash"" character varying(128) NOT NULL,
                    ""Status"" character varying(20) NOT NULL,
                    ""DeviceName"" character varying(120) NOT NULL,
                    ""DeviceType"" character varying(30) NOT NULL,
                    ""Browser"" character varying(60) NOT NULL,
                    ""OperatingSystem"" character varying(60) NOT NULL,
                    ""IpAddress"" character varying(64) NULL,
                    ""Location"" character varying(160) NOT NULL,
                    ""CreatedAt"" timestamp with time zone NOT NULL,
                    ""ExpiresAt"" timestamp with time zone NOT NULL,
                    ""ConsumedAt"" timestamp with time zone NULL,
                    ""ResendCount"" integer NOT NULL DEFAULT 0,
                    ""LastSentAt"" timestamp with time zone NOT NULL,
                    ""ResendAvailableAt"" timestamp with time zone NOT NULL,
                    ""VerifiedSessionId"" uuid NULL,
                    CONSTRAINT ""PK_MfaChallenges"" PRIMARY KEY (""Id""),
                    CONSTRAINT ""FK_MfaChallenges_Users_UserId"" FOREIGN KEY (""UserId"") REFERENCES ""Users"" (""Id"") ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS ""IX_MfaChallenges_UserId_Status_ExpiresAt"" ON ""MfaChallenges"" (""UserId"", ""Status"", ""ExpiresAt"");
            ");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "MfaChallenges");

            migrationBuilder.DropColumn(
                name: "MfaConsecutiveFailedAttempts",
                table: "Users");

            migrationBuilder.DropColumn(
                name: "MfaLockedUntil",
                table: "Users");

            migrationBuilder.CreateTable(
                name: "LoginApprovalRequests",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    UserId = table.Column<Guid>(type: "uuid", nullable: false),
                    ApprovalTokenHash = table.Column<string>(type: "character varying(128)", maxLength: 128, nullable: false),
                    ApprovedSessionId = table.Column<Guid>(type: "uuid", nullable: true),
                    Browser = table.Column<string>(type: "character varying(60)", maxLength: 60, nullable: false),
                    CreatedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    DeviceName = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    DeviceType = table.Column<string>(type: "character varying(30)", maxLength: 30, nullable: false),
                    ExpiresAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    IpAddress = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: true),
                    Location = table.Column<string>(type: "character varying(160)", maxLength: 160, nullable: false),
                    OperatingSystem = table.Column<string>(type: "character varying(60)", maxLength: 60, nullable: false),
                    RespondedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    RespondedBySessionId = table.Column<Guid>(type: "uuid", nullable: true),
                    Status = table.Column<string>(type: "character varying(20)", maxLength: 20, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_LoginApprovalRequests", x => x.Id);
                    table.ForeignKey(
                        name: "FK_LoginApprovalRequests_Users_UserId",
                        column: x => x.UserId,
                        principalTable: "Users",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "IX_LoginApprovalRequests_UserId_Status_ExpiresAt",
                table: "LoginApprovalRequests",
                columns: new[] { "UserId", "Status", "ExpiresAt" });
        }
    }
}
