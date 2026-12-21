using Microsoft.EntityFrameworkCore;

namespace Backend.Data;

/// <summary>
/// Provides idempotent DDL scripts and helpers executed during startup to ensure
/// all required tables, columns, indexes, and migration history entries exist.
/// </summary>
public static class DatabaseStartupDdl
{
    public const string StartupDdlSql = @"
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='Tasks' AND column_name='TaskNumber') THEN
                ALTER TABLE ""Tasks"" ADD COLUMN ""TaskNumber"" character varying(32);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='SenderAddress') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""SenderAddress"" character varying(500);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='SpecialInstructions') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""SpecialInstructions"" character varying(1000);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='CourierFullName') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""CourierFullName"" character varying(200);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='TaskType') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""TaskType"" character varying(100);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='PackageType') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""PackageType"" character varying(100);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='Weight') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""Weight"" character varying(50);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskDeliveryDetails' AND column_name='ItemCount') THEN
                ALTER TABLE ""TaskDeliveryDetails"" ADD COLUMN ""ItemCount"" integer;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='DmsDeliveryPerformances' AND column_name='DriverName') THEN
                ALTER TABLE ""DmsDeliveryPerformances"" ADD COLUMN ""DriverName"" character varying(200);
            END IF;
            IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='TaskAttachments' AND column_name='FilePath' AND data_type <> 'text') THEN
                ALTER TABLE ""TaskAttachments"" ALTER COLUMN ""FilePath"" TYPE text;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='Announcements' AND column_name='IsArchived') THEN
                ALTER TABLE ""Announcements"" ADD COLUMN ""IsArchived"" boolean NOT NULL DEFAULT false;
            END IF;
            IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='Announcements' AND column_name='ArchivedAt') THEN
                ALTER TABLE ""Announcements"" ADD COLUMN ""ArchivedAt"" timestamp with time zone;
            END IF;
        END $$;

        CREATE INDEX IF NOT EXISTS ""IX_DmsDeliveryPerformances_StarsTaskId"" ON ""DmsDeliveryPerformances"" (""StarsTaskId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskDeliveryDetails_CourierEmployeeId"" ON ""TaskDeliveryDetails"" (""CourierEmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskAttachments_TaskId_CreatedAt"" ON ""TaskAttachments"" (""TaskId"", ""CreatedAt"");

        CREATE TABLE IF NOT EXISTS ""FomsClientFinancialStatuses"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""ClientAccountId"" character varying(100) NOT NULL,
            ""ClientName"" character varying(200) NOT NULL,
            ""InvoiceNumber"" character varying(100) NOT NULL,
            ""CurrentStatus"" character varying(50) NOT NULL,
            ""TotalAmount"" numeric(18,2) NOT NULL,
            ""AmountPaid"" numeric(18,2) NOT NULL,
            ""OutstandingBalance"" numeric(18,2) NOT NULL,
            ""NextDueDate"" timestamp with time zone NULL,
            ""LastPaymentDate"" timestamp with time zone NULL,
            ""LastUpdatedFromFoms"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_FomsClientFinancialStatuses_InvoiceNumber"" ON ""FomsClientFinancialStatuses"" (""InvoiceNumber"");
        CREATE INDEX IF NOT EXISTS ""IX_FomsClientFinancialStatuses_ClientAccountId"" ON ""FomsClientFinancialStatuses"" (""ClientAccountId"");

        CREATE TABLE IF NOT EXISTS ""TaskFomsInvoiceDetails"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TaskId"" uuid NOT NULL REFERENCES ""Tasks"" (""Id"") ON DELETE CASCADE,
            ""InvoiceNumber"" character varying(100) NOT NULL,
            ""ClientName"" character varying(200) NOT NULL,
            ""ClientAddress"" character varying(500) NULL,
            ""ClientContactPerson"" character varying(150) NULL,
            ""ClientContactNumber"" character varying(50) NULL,
            ""ClientEmail"" character varying(150) NULL,
            ""InvoiceAmount"" numeric(18,2) NOT NULL,
            ""BillingDate"" timestamp with time zone NULL,
            ""DueDate"" timestamp with time zone NULL,
            ""InvoiceDocumentUrl"" character varying(1000) NULL,
            ""SignedReceivingCopyUrl"" character varying(1000) NULL,
            ""ActualReceivedDate"" timestamp with time zone NULL,
            ""DeliveryRemarks"" character varying(1000) NULL,
            ""EndorsementStatus"" character varying(50) NOT NULL,
            ""FomsSyncStatus"" character varying(50) NOT NULL,
            ""LastSyncedAt"" timestamp with time zone NULL,
            ""LastSyncError"" character varying(500) NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TaskFomsInvoiceDetails_TaskId"" ON ""TaskFomsInvoiceDetails"" (""TaskId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskFomsInvoiceDetails_InvoiceNumber"" ON ""TaskFomsInvoiceDetails"" (""InvoiceNumber"");

        CREATE TABLE IF NOT EXISTS ""TaskFomsCollectionDetails"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TaskId"" uuid NOT NULL REFERENCES ""Tasks"" (""Id"") ON DELETE CASCADE,
            ""InvoiceNumber"" character varying(100) NOT NULL,
            ""ClientAccountId"" character varying(100) NOT NULL,
            ""ClientName"" character varying(200) NOT NULL,
            ""AmountDue"" numeric(18,2) NOT NULL,
            ""DaysOverdue"" integer NOT NULL,
            ""AgingStatus"" character varying(50) NOT NULL,
            ""DueDate"" timestamp with time zone NULL,
            ""ClientContactPerson"" character varying(150) NULL,
            ""ClientContactNumber"" character varying(50) NULL,
            ""ClientAddress"" character varying(500) NULL,
            ""RoutedAt"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TaskFomsCollectionDetails_TaskId"" ON ""TaskFomsCollectionDetails"" (""TaskId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskFomsCollectionDetails_InvoiceNumber"" ON ""TaskFomsCollectionDetails"" (""InvoiceNumber"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskFomsCollectionDetails_ClientAccountId"" ON ""TaskFomsCollectionDetails"" (""ClientAccountId"");

        CREATE TABLE IF NOT EXISTS ""FomsClientAccounts"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""ClientAccountId"" character varying(100) NOT NULL,
            ""ClientName"" character varying(200) NOT NULL,
            ""ContactPerson"" character varying(150) NULL,
            ""ContactNumber"" character varying(50) NULL,
            ""Email"" character varying(150) NULL,
            ""Address"" character varying(500) NULL,
            ""AccountHandlerEmployeeNumber"" character varying(50) NULL,
            ""AccountHandlerUserId"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""Status"" character varying(50) NOT NULL DEFAULT 'Active',
            ""AssignedCoordinatorId"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""LastSyncedAt"" timestamp with time zone NOT NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_FomsClientAccounts_ClientAccountId"" ON ""FomsClientAccounts"" (""ClientAccountId"");
        CREATE INDEX IF NOT EXISTS ""IX_FomsClientAccounts_AssignedCoordinatorId"" ON ""FomsClientAccounts"" (""AssignedCoordinatorId"");
        CREATE INDEX IF NOT EXISTS ""IX_FomsClientAccounts_Status"" ON ""FomsClientAccounts"" (""Status"");

        CREATE TABLE IF NOT EXISTS ""TaskFomsLiquidationDetails"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TaskId"" uuid NOT NULL REFERENCES ""Tasks"" (""Id"") ON DELETE CASCADE,
            ""RequestId"" character varying(100) NOT NULL,
            ""LiquidationId"" integer NULL,
            ""Requester"" character varying(200) NOT NULL,
            ""RequesterEmployeeId"" character varying(50) NULL,
            ""DeliveryReference"" character varying(100) NULL,
            ""LiquidationStatus"" character varying(50) NOT NULL,
            ""CorrectionReason"" character varying(1000) NOT NULL,
            ""DueDate"" timestamp with time zone NULL,
            ""Amount"" numeric(18,2) NULL,
            ""CorrectionStatus"" character varying(50) NOT NULL DEFAULT 'PendingCorrection',
            ""CorrectedReceiptsUrl"" character varying(1000) NULL,
            ""ResolutionRemarks"" character varying(1000) NULL,
            ""FomsSyncStatus"" character varying(50) NOT NULL DEFAULT 'Pending',
            ""LastSyncedAt"" timestamp with time zone NULL,
            ""LastSyncError"" character varying(500) NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TaskFomsLiquidationDetails_TaskId"" ON ""TaskFomsLiquidationDetails"" (""TaskId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskFomsLiquidationDetails_RequestId"" ON ""TaskFomsLiquidationDetails"" (""RequestId"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskFomsLiquidationDetails_LiquidationStatus"" ON ""TaskFomsLiquidationDetails"" (""LiquidationStatus"");

        CREATE TABLE IF NOT EXISTS ""__EFMigrationsHistory"" (
            ""MigrationId"" character varying(150) NOT NULL PRIMARY KEY,
            ""ProductVersion"" character varying(32) NOT NULL
        );

        INSERT INTO ""__EFMigrationsHistory"" (""MigrationId"", ""ProductVersion"")
        VALUES ('20261016061728_AddTaskFomsIntegrationModels', '9.0.0')
        ON CONFLICT (""MigrationId"") DO NOTHING;

        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""AllowedSystems"" character varying(100) NOT NULL DEFAULT 'STARS';
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""DmsRole"" character varying(50) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""DmsAreas"" character varying(250) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""FomsRole"" character varying(50) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""ActiveSessionId"" uuid NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""IsArchived"" boolean NOT NULL DEFAULT false;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""ArchivedAt"" timestamp with time zone NULL;
        ALTER TABLE ""Teams"" ADD COLUMN IF NOT EXISTS ""TeamLeaderId"" uuid NULL;
        ALTER TABLE ""FomsClientAccounts"" ADD COLUMN IF NOT EXISTS ""TinId"" character varying(50) NULL;

        CREATE TABLE IF NOT EXISTS ""KpiConfigurations"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""Title"" character varying(150) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""TargetRole"" character varying(50) NULL,
            ""DepartmentId"" uuid NULL REFERENCES ""Departments"" (""Id"") ON DELETE SET NULL,
            ""EffectiveStartDate"" timestamp with time zone NOT NULL,
            ""EffectiveEndDate"" timestamp with time zone NULL,
            ""IsActive"" boolean NOT NULL DEFAULT true,
            ""OverallGreenThreshold"" double precision NOT NULL DEFAULT 85.0,
            ""OverallAmberThreshold"" double precision NOT NULL DEFAULT 70.0,
            ""OverallRedThreshold"" double precision NOT NULL DEFAULT 60.0,
            ""VersionNumber"" integer NOT NULL DEFAULT 1,
            ""ParentConfigurationId"" uuid NULL,
            ""OnTimeGraceWindowMinutes"" integer NOT NULL DEFAULT 0,
            ""ExcludeOnHoldTime"" boolean NOT NULL DEFAULT true,
            ""ExcludeCancelledTasks"" boolean NOT NULL DEFAULT true,
            ""ExcludeCustomerCausedFailures"" boolean NOT NULL DEFAULT true,
            ""ReportingPeriodType"" character varying(20) NOT NULL DEFAULT 'Monthly',
            ""CalendarType"" character varying(20) NOT NULL DEFAULT 'Calendar',
            ""FiscalYearStartMonth"" integer NOT NULL DEFAULT 1,
            ""MinimumTaskCount"" integer NOT NULL DEFAULT 0,
            ""NewHireGraceDays"" integer NOT NULL DEFAULT 0,
            ""CreatedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );

        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""OverallGreenThreshold"" double precision NOT NULL DEFAULT 85.0;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""OverallAmberThreshold"" double precision NOT NULL DEFAULT 70.0;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""OverallRedThreshold"" double precision NOT NULL DEFAULT 60.0;

        CREATE INDEX IF NOT EXISTS ""IX_KpiConfigurations_IsActive_EffectiveStartDate_EffectiveEndDate"" ON ""KpiConfigurations"" (""IsActive"", ""EffectiveStartDate"", ""EffectiveEndDate"");
        CREATE INDEX IF NOT EXISTS ""IX_KpiConfigurations_DepartmentId"" ON ""KpiConfigurations"" (""DepartmentId"");
        CREATE INDEX IF NOT EXISTS ""IX_KpiConfigurations_TargetRole"" ON ""KpiConfigurations"" (""TargetRole"");

        -- Role-Based KPI Versioning & Calculation Parameters (20261204183947_AddRoleBasedKpiVersioningAndCalcParams)
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""VersionNumber"" integer NOT NULL DEFAULT 1;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""ParentConfigurationId"" uuid NULL;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""OnTimeGraceWindowMinutes"" integer NOT NULL DEFAULT 0;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""ExcludeOnHoldTime"" boolean NOT NULL DEFAULT true;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""ExcludeCancelledTasks"" boolean NOT NULL DEFAULT true;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""ExcludeCustomerCausedFailures"" boolean NOT NULL DEFAULT true;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""ReportingPeriodType"" character varying(20) NOT NULL DEFAULT 'Monthly';
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""CalendarType"" character varying(20) NOT NULL DEFAULT 'Calendar';
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""FiscalYearStartMonth"" integer NOT NULL DEFAULT 1;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""MinimumTaskCount"" integer NOT NULL DEFAULT 0;
        ALTER TABLE ""KpiConfigurations"" ADD COLUMN IF NOT EXISTS ""NewHireGraceDays"" integer NOT NULL DEFAULT 0;
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId') THEN
                ALTER TABLE ""KpiConfigurations""
                    ADD CONSTRAINT ""FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId""
                    FOREIGN KEY (""ParentConfigurationId"") REFERENCES ""KpiConfigurations"" (""Id"") ON DELETE SET NULL;
            END IF;
        END $$;
        CREATE INDEX IF NOT EXISTS ""IX_KpiConfigurations_ParentConfigurationId"" ON ""KpiConfigurations"" (""ParentConfigurationId"");
        CREATE INDEX IF NOT EXISTS ""IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate"" ON ""KpiConfigurations"" (""TargetRole"", ""IsActive"", ""EffectiveStartDate"");

        CREATE TABLE IF NOT EXISTS ""KpiItems"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""KpiConfigurationId"" uuid NOT NULL REFERENCES ""KpiConfigurations"" (""Id"") ON DELETE CASCADE,
            ""Name"" character varying(100) NOT NULL,
            ""MetricCode"" character varying(50) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""Weight"" double precision NOT NULL,
            ""Unit"" character varying(20) NOT NULL,
            ""TargetValue"" double precision NOT NULL,
            ""GreenThreshold"" double precision NOT NULL,
            ""AmberThreshold"" double precision NOT NULL,
            ""RedThreshold"" double precision NOT NULL,
            ""IsLowerBetter"" boolean NOT NULL DEFAULT false,
            ""IsCustomFormula"" boolean NOT NULL DEFAULT false,
            ""CustomFormula"" character varying(1000) NULL,
            ""Order"" integer NOT NULL DEFAULT 1,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_KpiItems_KpiConfigurationId"" ON ""KpiItems"" (""KpiConfigurationId"");
        CREATE INDEX IF NOT EXISTS ""IX_KpiItems_MetricCode"" ON ""KpiItems"" (""MetricCode"");

        CREATE INDEX IF NOT EXISTS ""IX_AuditLogs_TargetEntity_TargetEntityId_ActionType_Timestamp"" ON ""AuditLogs"" (""TargetEntity"", ""TargetEntityId"", ""ActionType"", ""Timestamp"");
        CREATE TABLE IF NOT EXISTS ""EvaluationTemplates"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""Title"" character varying(150) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""TargetRole"" character varying(50) NULL,
            ""DepartmentId"" uuid NULL REFERENCES ""Departments"" (""Id"") ON DELETE SET NULL,
            ""IsActive"" boolean NOT NULL DEFAULT true,
            ""IsAiEnabled"" boolean NOT NULL DEFAULT true,
            ""CreatedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationTemplates_DepartmentId"" ON ""EvaluationTemplates"" (""DepartmentId"");
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationTemplates_CreatedById"" ON ""EvaluationTemplates"" (""CreatedById"");
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationTemplates_IsActive"" ON ""EvaluationTemplates"" (""IsActive"");
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationTemplates_TargetRole"" ON ""EvaluationTemplates"" (""TargetRole"");

        CREATE TABLE IF NOT EXISTS ""EvaluationSections"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TemplateId"" uuid NOT NULL REFERENCES ""EvaluationTemplates"" (""Id"") ON DELETE CASCADE,
            ""Title"" character varying(150) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""Weight"" double precision NOT NULL,
            ""Order"" integer NOT NULL DEFAULT 1,
            ""IsKpiSection"" boolean NOT NULL DEFAULT false
        );
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationSections_TemplateId"" ON ""EvaluationSections"" (""TemplateId"");

        CREATE TABLE IF NOT EXISTS ""RatingBands"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TemplateId"" uuid NOT NULL REFERENCES ""EvaluationTemplates"" (""Id"") ON DELETE CASCADE,
            ""Label"" character varying(100) NOT NULL,
            ""MinScore"" double precision NOT NULL,
            ""MaxScore"" double precision NOT NULL,
            ""Color"" character varying(30) NULL,
            ""Description"" character varying(500) NULL,
            ""Order"" integer NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS ""IX_RatingBands_TemplateId"" ON ""RatingBands"" (""TemplateId"");

        CREATE TABLE IF NOT EXISTS ""EvaluationCriteria"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""SectionId"" uuid NOT NULL REFERENCES ""EvaluationSections"" (""Id"") ON DELETE CASCADE,
            ""Title"" character varying(150) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""Weight"" double precision NOT NULL,
            ""CriterionType"" integer NOT NULL DEFAULT 0,
            ""MetricCode"" character varying(50) NULL,
            ""Order"" integer NOT NULL DEFAULT 1
        );
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationCriteria_SectionId"" ON ""EvaluationCriteria"" (""SectionId"");
        CREATE INDEX IF NOT EXISTS ""IX_EvaluationCriteria_MetricCode"" ON ""EvaluationCriteria"" (""MetricCode"");

        CREATE TABLE IF NOT EXISTS ""PerformanceReviews"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""TemplateId"" uuid NOT NULL REFERENCES ""EvaluationTemplates"" (""Id"") ON DELETE RESTRICT,
            ""Title"" character varying(150) NOT NULL,
            ""Description"" character varying(500) NULL,
            ""Scope"" integer NOT NULL DEFAULT 0,
            ""Status"" integer NOT NULL DEFAULT 0,
            ""PeriodStart"" timestamp with time zone NOT NULL,
            ""PeriodEnd"" timestamp with time zone NOT NULL,
            ""DepartmentId"" uuid NULL REFERENCES ""Departments"" (""Id"") ON DELETE SET NULL,
            ""TeamId"" uuid NULL REFERENCES ""Teams"" (""Id"") ON DELETE SET NULL,
            ""EmployeeId"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""ReviewerId"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""CreatedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""FinalizedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""FinalizedAt"" timestamp with time zone NULL,
            ""FrozenScoresJson"" text NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_TemplateId"" ON ""PerformanceReviews"" (""TemplateId"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_DepartmentId"" ON ""PerformanceReviews"" (""DepartmentId"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_TeamId"" ON ""PerformanceReviews"" (""TeamId"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_EmployeeId"" ON ""PerformanceReviews"" (""EmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_ReviewerId"" ON ""PerformanceReviews"" (""ReviewerId"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_CreatedById"" ON ""PerformanceReviews"" (""CreatedById"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_FinalizedById"" ON ""PerformanceReviews"" (""FinalizedById"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_Status"" ON ""PerformanceReviews"" (""Status"");
        CREATE INDEX IF NOT EXISTS ""IX_PerformanceReviews_PeriodStart_PeriodEnd"" ON ""PerformanceReviews"" (""PeriodStart"", ""PeriodEnd"");

        CREATE TABLE IF NOT EXISTS ""CriterionRatings"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""ReviewId"" uuid NOT NULL REFERENCES ""PerformanceReviews"" (""Id"") ON DELETE CASCADE,
            ""EmployeeId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE RESTRICT,
            ""CriterionId"" uuid NOT NULL REFERENCES ""EvaluationCriteria"" (""Id"") ON DELETE CASCADE,
            ""SelfScore"" double precision NULL,
            ""ManagerScore"" double precision NULL,
            ""SelfComment"" character varying(1000) NULL,
            ""ManagerComment"" character varying(1000) NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_CriterionRatings_ReviewId_EmployeeId_CriterionId"" ON ""CriterionRatings"" (""ReviewId"", ""EmployeeId"", ""CriterionId"");
        CREATE INDEX IF NOT EXISTS ""IX_CriterionRatings_EmployeeId"" ON ""CriterionRatings"" (""EmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_CriterionRatings_CriterionId"" ON ""CriterionRatings"" (""CriterionId"");

        CREATE TABLE IF NOT EXISTS ""AiRecommendations"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""ReviewId"" uuid NOT NULL REFERENCES ""PerformanceReviews"" (""Id"") ON DELETE CASCADE,
            ""EmployeeId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE RESTRICT,
            ""Status"" integer NOT NULL DEFAULT 0,
            ""Summary"" text NULL,
            ""StrengthsJson"" text NULL,
            ""ImprovementAreasJson"" text NULL,
            ""ActionItemsJson"" text NULL,
            ""TrainingTopicsJson"" text NULL,
            ""RawResponseJson"" text NULL,
            ""ManualNotes"" character varying(2000) NULL,
            ""ReviewedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""ReviewedAt"" timestamp with time zone NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_AiRecommendations_ReviewId_EmployeeId"" ON ""AiRecommendations"" (""ReviewId"", ""EmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_AiRecommendations_EmployeeId"" ON ""AiRecommendations"" (""EmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_AiRecommendations_ReviewedById"" ON ""AiRecommendations"" (""ReviewedById"");
        CREATE INDEX IF NOT EXISTS ""IX_AiRecommendations_Status"" ON ""AiRecommendations"" (""Status"");

        CREATE TABLE IF NOT EXISTS ""DevelopmentPlanItems"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""ReviewId"" uuid NOT NULL REFERENCES ""PerformanceReviews"" (""Id"") ON DELETE CASCADE,
            ""EmployeeId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE RESTRICT,
            ""Description"" character varying(500) NOT NULL,
            ""SuccessMeasure"" character varying(500) NULL,
            ""Timeframe"" character varying(100) NULL,
            ""TargetCompletionDate"" timestamp with time zone NULL,
            ""IsCompleted"" boolean NOT NULL DEFAULT false,
            ""CompletedAt"" timestamp with time zone NULL,
            ""CompletedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""CreatedById"" uuid NULL REFERENCES ""Users"" (""Id"") ON DELETE SET NULL,
            ""ManagerNotes"" character varying(1000) NULL,
            ""EmployeeNotes"" character varying(1000) NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""UpdatedAt"" timestamp with time zone NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_DevelopmentPlanItems_ReviewId"" ON ""DevelopmentPlanItems"" (""ReviewId"");
        CREATE INDEX IF NOT EXISTS ""IX_DevelopmentPlanItems_EmployeeId"" ON ""DevelopmentPlanItems"" (""EmployeeId"");
        CREATE INDEX IF NOT EXISTS ""IX_DevelopmentPlanItems_CompletedById"" ON ""DevelopmentPlanItems"" (""CompletedById"");
        CREATE INDEX IF NOT EXISTS ""IX_DevelopmentPlanItems_CreatedById"" ON ""DevelopmentPlanItems"" (""CreatedById"");
        CREATE INDEX IF NOT EXISTS ""IX_DevelopmentPlanItems_IsCompleted"" ON ""DevelopmentPlanItems"" (""IsCompleted"");

        -- Performance Optimization Composite Indexes
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_Status_AssignedDepartmentId_Deadline"" ON ""Tasks"" (""Status"", ""AssignedDepartmentId"", ""Deadline"");
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_CreatedAt"" ON ""Tasks"" (""CreatedAt"");
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_CreatedById_Status"" ON ""Tasks"" (""CreatedById"", ""Status"");
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_TaskNumber"" ON ""Tasks"" (""TaskNumber"");
        CREATE INDEX IF NOT EXISTS ""IX_TaskDeliveryDetails_DmsOrderId"" ON ""TaskDeliveryDetails"" (""DmsOrderId"");

        -- Reports & KPI Performance Composite Indexes (BE-4)
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_UpdatedAt"" ON ""Tasks"" (""UpdatedAt"");
        CREATE INDEX IF NOT EXISTS ""IX_Tasks_Status_UpdatedAt"" ON ""Tasks"" (""Status"", ""UpdatedAt"");
        CREATE INDEX IF NOT EXISTS ""IX_DmsDeliveryPerformances_CompletedAt"" ON ""DmsDeliveryPerformances"" (""CompletedAt"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_DmsDeliveryPerformances_DriverId_CompletedAt"" ON ""DmsDeliveryPerformances"" (""DriverId"", ""CompletedAt"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_TaskDeliveryDetails_Waybill_Status"" ON ""TaskDeliveryDetails"" (""DmsStatus"") WHERE ""DmsWaybillNo"" IS NOT NULL;

        -- Authentication & Login Functional / Partial Indexes (BE-2)
        CREATE INDEX IF NOT EXISTS ""IX_Users_Lower_EmployeeNumber"" ON ""Users"" (LOWER(""EmployeeNumber""));
        CREATE INDEX IF NOT EXISTS ""IX_Users_Lower_Email"" ON ""Users"" (LOWER(""Email""));
        CREATE INDEX IF NOT EXISTS ""IX_Users_Lower_Username"" ON ""Users"" (LOWER(""Username"")) WHERE ""Username"" IS NOT NULL;
        CREATE INDEX IF NOT EXISTS ""IX_Users_RefreshToken"" ON ""Users"" (""RefreshToken"") WHERE ""RefreshToken"" IS NOT NULL;
        CREATE INDEX IF NOT EXISTS ""IX_Users_StatusFlags"" ON ""Users"" (""IsArchived"", ""IsDeactivated"", ""IsActive"");

        -- Dashboard performance composite & partial indexes
        CREATE INDEX IF NOT EXISTS ""IX_TaskAssignments_AssignedUserId_TaskId"" ON ""TaskAssignments"" (""AssignedUserId"", ""TaskId"");
        CREATE INDEX IF NOT EXISTS ""IX_BiomarkerAlerts_ScanDateTime"" ON ""BiomarkerAlerts"" (""ScanDateTime"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_BiomarkerAlerts_DepartmentId_ScanDateTime"" ON ""BiomarkerAlerts"" (""DepartmentId"", ""ScanDateTime"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_BiomarkerAlerts_MetricName_Severity"" ON ""BiomarkerAlerts"" (""MetricName"", ""Severity"");
        CREATE INDEX IF NOT EXISTS ""IX_Notifications_RecipientId_CreatedAt"" ON ""Notifications"" (""RecipientId"", ""CreatedAt"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_AuditLogs_UserId_Timestamp"" ON ""AuditLogs"" (""UserId"", ""Timestamp"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_AuditLogs_UserId_Module_Timestamp"" ON ""AuditLogs"" (""UserId"", ""Module"", ""Timestamp"" DESC);
        CREATE INDEX IF NOT EXISTS ""IX_Users_Active_LastName_FirstName"" ON ""Users"" (""LastName"", ""FirstName"") WHERE ""IsActive"" = true AND ""IsDeactivated"" = false;

        -- Multi-Session & Device Login Approval Tables
        CREATE TABLE IF NOT EXISTS ""UserSessions"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""UserId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE CASCADE,
            ""RefreshTokenHash"" character varying(128) NOT NULL,
            ""RefreshTokenExpiry"" timestamp with time zone NOT NULL,
            ""DeviceName"" character varying(120) NOT NULL,
            ""DeviceType"" character varying(30) NOT NULL,
            ""Browser"" character varying(60) NOT NULL,
            ""OperatingSystem"" character varying(60) NOT NULL,
            ""IpAddress"" character varying(64) NULL,
            ""Location"" character varying(160) NOT NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""LastActivityAt"" timestamp with time zone NOT NULL,
            ""RevokedAt"" timestamp with time zone NULL,
            ""RevokedReason"" character varying(60) NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_UserSessions_UserId_RevokedAt"" ON ""UserSessions"" (""UserId"", ""RevokedAt"");
        CREATE INDEX IF NOT EXISTS ""IX_UserSessions_RefreshTokenHash"" ON ""UserSessions"" (""RefreshTokenHash"");

        -- Email OTP MFA (20261206120100_ReplaceLoginApprovalWithMfaOtp): replaces device login approval
        DROP TABLE IF EXISTS ""LoginApprovalRequests"";

        CREATE TABLE IF NOT EXISTS ""MfaChallenges"" (
            ""Id"" uuid NOT NULL PRIMARY KEY,
            ""UserId"" uuid NOT NULL REFERENCES ""Users"" (""Id"") ON DELETE CASCADE,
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
            ""VerifiedSessionId"" uuid NULL
        );
        CREATE INDEX IF NOT EXISTS ""IX_MfaChallenges_UserId_Status_ExpiresAt"" ON ""MfaChallenges"" (""UserId"", ""Status"", ""ExpiresAt"");

        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""MfaConsecutiveFailedAttempts"" integer NOT NULL DEFAULT 0;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""MfaLockedUntil"" timestamp with time zone NULL;

        -- Authenticator app MFA (20261206143413_AddTotpAuthenticatorMfa): RFC 6238 TOTP + deferred email dispatch
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""IsTotpEnabled"" boolean NOT NULL DEFAULT FALSE;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpSecretEncrypted"" character varying(256) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpPendingSecretEncrypted"" character varying(256) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpEnrolledAt"" timestamp with time zone NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TotpLastUsedTimeStep"" bigint NULL;
        ALTER TABLE ""MfaChallenges"" ADD COLUMN IF NOT EXISTS ""EmailOtpSentAt"" timestamp with time zone NULL;
        ALTER TABLE ""MfaChallenges"" ADD COLUMN IF NOT EXISTS ""VerifiedMethod"" character varying(20) NULL;

        -- Liquidation Structured Details & Priority (20261203095610_AddLiquidationStructuredDetailsAndPriority)
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""VoucherReference"" character varying(100) NULL;
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""LeftoverCashReturned"" numeric(18,2) NULL;
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""ReimbursementDue"" numeric(18,2) NULL;
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""ExpenseSummary"" character varying(1000) NULL;
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""SupportingNotes"" character varying(1000) NULL;
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""Priority"" character varying(30) NULL;

        -- Liquidation Purpose (distinct from ExpenseSummary)
        ALTER TABLE ""TaskFomsLiquidationDetails"" ADD COLUMN IF NOT EXISTS ""Purpose"" character varying(500) NULL;

        -- User Lockout Fields (20261203105039_AddUserLockoutFields)
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""FailedLoginAttempts"" integer NOT NULL DEFAULT 0;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockedOutAt"" timestamp with time zone NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockoutReason"" character varying(100) NULL;

        -- Progressive login lockout (20261207090000_AddIncrementalLoginLockoutFields): 15 / 30 / 60 min tiers
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockoutEndUtc"" timestamp with time zone NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LockoutTier"" integer NOT NULL DEFAULT 0;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""LastFailedLoginAt"" timestamp with time zone NULL;

        -- Temporary password expiry (20261210014854_AddTempPasswordExpiresAtUtc). Every User query selects this
        -- column, so if MigrateAsync fails and it is missing, every login returns HTTP 500.
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""TempPasswordExpiresAtUtc"" timestamp with time zone NULL;

        -- Verify-before-switch email change (AddPendingEmailChange): the verified Email stays active until
        -- the PendingEmail address is proven. The partial index holds only rows with a change in flight.
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""PendingEmail"" character varying(100) NULL;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""PendingEmailRequestedAt"" timestamp with time zone NULL;
        CREATE INDEX IF NOT EXISTS ""IX_Users_PendingEmail"" ON ""Users"" (LOWER(""PendingEmail"")) WHERE ""PendingEmail"" IS NOT NULL;

        -- Email notification opt-in (20261218101839_AddUserEmailNotificationPreferences). Every User query
        -- selects these columns, so if they are missing every login returns HTTP 500.
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""EmailNotificationsEnabled"" boolean NOT NULL DEFAULT FALSE;
        ALTER TABLE ""Users"" ADD COLUMN IF NOT EXISTS ""EmailNotificationsPrompted"" boolean NOT NULL DEFAULT FALSE;

        -- Collection outcome FOMS sync result (20261221064611_AddCollectionOutcomeFomsSyncStatus). Every collection
        -- detail query selects these columns, so they must exist even if MigrateAsync fails.
        ALTER TABLE ""TaskFomsCollectionDetails"" ADD COLUMN IF NOT EXISTS ""FomsSyncStatus"" character varying(50) NULL;
        ALTER TABLE ""TaskFomsCollectionDetails"" ADD COLUMN IF NOT EXISTS ""LastSyncError"" character varying(500) NULL;
        ALTER TABLE ""TaskFomsCollectionDetails"" ADD COLUMN IF NOT EXISTS ""LastSyncedAt"" timestamp with time zone NULL;

        -- MFA trusted devices (20261207120000_AddTrustedDevices): split-token ""Remember this device""
        CREATE TABLE IF NOT EXISTS ""TrustedDevices"" (
            ""Id"" uuid NOT NULL CONSTRAINT ""PK_TrustedDevices"" PRIMARY KEY,
            ""UserId"" uuid NOT NULL CONSTRAINT ""FK_TrustedDevices_Users_UserId"" REFERENCES ""Users"" (""Id"") ON DELETE CASCADE,
            ""Selector"" character varying(64) NOT NULL,
            ""ValidatorHash"" character varying(128) NOT NULL,
            ""PreviousValidatorHash"" character varying(128) NULL,
            ""PreviousValidatorExpiresAt"" timestamp with time zone NULL,
            ""DeviceName"" character varying(120) NOT NULL,
            ""DeviceType"" character varying(30) NOT NULL,
            ""Browser"" character varying(60) NOT NULL,
            ""OperatingSystem"" character varying(60) NOT NULL,
            ""IpAddress"" character varying(64) NULL,
            ""Location"" character varying(160) NOT NULL,
            ""CreatedAt"" timestamp with time zone NOT NULL,
            ""LastUsedAt"" timestamp with time zone NOT NULL,
            ""ExpiresAt"" timestamp with time zone NOT NULL,
            ""RevokedAt"" timestamp with time zone NULL,
            ""RevokedReason"" character varying(60) NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ""IX_TrustedDevices_Selector"" ON ""TrustedDevices"" (""Selector"");
        CREATE INDEX IF NOT EXISTS ""IX_TrustedDevices_UserId_RevokedAt_ExpiresAt"" ON ""TrustedDevices"" (""UserId"", ""RevokedAt"", ""ExpiresAt"");

        -- Trusted device rotation grace window (20261207180000_AddTrustedDeviceRotationGrace)
        ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorHash"" character varying(128) NULL;
        ALTER TABLE ""TrustedDevices"" ADD COLUMN IF NOT EXISTS ""PreviousValidatorExpiresAt"" timestamp with time zone NULL;

        -- Session to trusted device link (AddUserSessionTrustedDeviceId): resolves ""Current Device"" on
        -- origins that never receive the host-locked trust cookie (Speedex Portal SSO)
        ALTER TABLE ""UserSessions"" ADD COLUMN IF NOT EXISTS ""TrustedDeviceId"" uuid NULL;

        -- Notification categories (20261208051149_AddNotificationCategoryIndexes). The category filter is
        -- type-based, so legacy rows must be retyped even if MigrateAsync fails: rework notices were stored as
        -- TaskUpdated (1) and announcements as TaskAssigned (0) with no task. Only legacy rows match, so after
        -- the first run both UPDATEs touch nothing.
        CREATE INDEX IF NOT EXISTS ""IX_Notifications_RecipientId_Type_CreatedAt"" ON ""Notifications"" (""RecipientId"", ""Type"", ""CreatedAt"" DESC);
        UPDATE ""Notifications"" SET ""Type"" = 4
        WHERE ""Type"" = 1 AND ""Title"" = 'Task Returned for Rework';
        UPDATE ""Notifications"" SET ""Type"" = 10
        WHERE ""Type"" = 0 AND ""RelatedTaskId"" IS NULL
          AND (""Title"" LIKE 'Announcement: %' OR ""Title"" LIKE '[URGENT] %' OR ""Title"" LIKE '[IMPORTANT] %');

        INSERT INTO ""__EFMigrationsHistory"" (""MigrationId"", ""ProductVersion"")
        VALUES 
            ('20261029101146_AddKpiConfigurationAndItems', '9.0.0'),
            ('20261029111153_AddOverallThresholdsToKpiConfiguration', '9.0.0'),
            ('20261030052606_AddPerformanceEvaluation', '9.0.0'),
            ('20261114031305_AddDeliveryLogisticsAndCourierFullName', '9.0.0'),
            ('20261203095610_AddLiquidationStructuredDetailsAndPriority', '9.0.0'),
            ('20261203105039_AddUserLockoutFields', '9.0.0'),
            ('20261204153323_AddLiquidationPurpose', '9.0.0'),
            ('20261204183947_AddRoleBasedKpiVersioningAndCalcParams', '9.0.0')
        ON CONFLICT (""MigrationId"") DO NOTHING;
    ";

    /// <summary>
    /// Columns added to KpiConfigurations by 20261204183947_AddRoleBasedKpiVersioningAndCalcParams.
    /// </summary>
    public static readonly string[] KpiVersioningAndCalcParamColumns =
    {
        "VersionNumber",
        "ParentConfigurationId",
        "OnTimeGraceWindowMinutes",
        "ExcludeOnHoldTime",
        "ExcludeCancelledTasks",
        "ExcludeCustomerCausedFailures",
        "ReportingPeriodType",
        "CalendarType",
        "FiscalYearStartMonth",
        "MinimumTaskCount",
        "NewHireGraceDays",
    };

    public static async Task ApplyStartupDdlAsync(AppDbContext db)
    {
        await db.Database.ExecuteSqlRawAsync(StartupDdlSql);
    }

    /// <summary>
    /// Validates that a DDL script contains all required threshold columns in both
    /// CREATE TABLE and ALTER TABLE statements, as well as migration history registrations.
    /// Returns a list of validation failure descriptions, or an empty list if valid.
    /// </summary>
    public static List<string> ValidateKpiDdl(string ddlSql)
    {
        var errors = new List<string>();

        if (string.IsNullOrWhiteSpace(ddlSql))
        {
            errors.Add("DDL script is empty.");
            return errors;
        }

        // Check CREATE TABLE columns
        if (!ddlSql.Contains("\"OverallGreenThreshold\" double precision NOT NULL DEFAULT 85.0", StringComparison.OrdinalIgnoreCase) &&
            !ddlSql.Contains("\"OverallGreenThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing OverallGreenThreshold column in KpiConfigurations table definition.");
        }

        if (!ddlSql.Contains("\"OverallAmberThreshold\" double precision NOT NULL DEFAULT 70.0", StringComparison.OrdinalIgnoreCase) &&
            !ddlSql.Contains("\"OverallAmberThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing OverallAmberThreshold column in KpiConfigurations table definition.");
        }

        if (!ddlSql.Contains("\"OverallRedThreshold\" double precision NOT NULL DEFAULT 60.0", StringComparison.OrdinalIgnoreCase) &&
            !ddlSql.Contains("\"OverallRedThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing OverallRedThreshold column in KpiConfigurations table definition.");
        }

        // Check ALTER TABLE statements (for backwards-compatibility on existing databases)
        if (!ddlSql.Contains("ALTER TABLE \"KpiConfigurations\" ADD COLUMN IF NOT EXISTS \"OverallGreenThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing ALTER TABLE idempotent addition for OverallGreenThreshold.");
        }

        if (!ddlSql.Contains("ALTER TABLE \"KpiConfigurations\" ADD COLUMN IF NOT EXISTS \"OverallAmberThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing ALTER TABLE idempotent addition for OverallAmberThreshold.");
        }

        if (!ddlSql.Contains("ALTER TABLE \"KpiConfigurations\" ADD COLUMN IF NOT EXISTS \"OverallRedThreshold\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing ALTER TABLE idempotent addition for OverallRedThreshold.");
        }

        // Check migration history entries
        if (!ddlSql.Contains("20261029101146_AddKpiConfigurationAndItems", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing migration history entry for 20261029101146_AddKpiConfigurationAndItems.");
        }

        if (!ddlSql.Contains("20261029111153_AddOverallThresholdsToKpiConfiguration", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing migration history entry for 20261029111153_AddOverallThresholdsToKpiConfiguration.");
        }

        // Role-based KPI versioning & shared calculation parameters (FR-061, FR-062)
        foreach (var column in KpiVersioningAndCalcParamColumns)
        {
            if (!ddlSql.Contains($"ALTER TABLE \"KpiConfigurations\" ADD COLUMN IF NOT EXISTS \"{column}\"", StringComparison.OrdinalIgnoreCase))
            {
                errors.Add($"Missing ALTER TABLE idempotent addition for {column}.");
            }
        }

        if (!ddlSql.Contains("\"IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing index IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate.");
        }

        if (!ddlSql.Contains("\"FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId\"", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing self-referencing foreign key FK_KpiConfigurations_KpiConfigurations_ParentConfigurationId.");
        }

        if (!ddlSql.Contains("20261204183947_AddRoleBasedKpiVersioningAndCalcParams", StringComparison.OrdinalIgnoreCase))
        {
            errors.Add("Missing migration history entry for 20261204183947_AddRoleBasedKpiVersioningAndCalcParams.");
        }

        return errors;
    }
}
