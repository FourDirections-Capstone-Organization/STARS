# Implementation Plan: Role-Based KPI Configuration, Calculation Engine Alignment & Fullstack Performance Optimization

> **Status:** Completed — Implemented & Verified
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-role-based-kpi-config`  
> **Feature Branch:** `feature/role-based-kpi-configuration-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/ROLE_BASED_KPI_CONFIGURATION_AND_PERF_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/ROLE_BASED_KPI_CONFIGURATION_AND_PERF_REPORT.md`

---

## 1. Requirements & Architecture Gap Analysis

### Source Documents & FR Traceability
Analysis of **`KPIs Tied to Roles.pdf`** cross-referenced against **`STARS BRD &FR - FR.pdf`** (note: the FR numbers in `KPIs Tied to Roles.pdf` are offset by +6 relative to the master FR table; both IDs are mapped below for traceability):

| Doc FR | Master FR | Requirement Name | Core Specification |
|---|---|---|---|
| FR-062 | **FR-056** | KPI Template Library | 4 fixed-formula standard templates (cannot be edited): **OTIF Rate**, **Order Accuracy Rate**, **Task Completion Rate**, **Average Handling Time**. |
| FR-063 | **FR-057** | Custom KPI Formula Builder | Create custom KPI as ratio of two approved task fields (`× 100`) or an average; validated against allow-list (fields exist, no division by zero), sample preview, saved as a new version. |
| FR-064 | **FR-058** | Role-Based KPI Assignment | Configure KPIs, targets, thresholds, and weights separately per role (**Manager**, **Coordinator**, **Dispatcher**, **Encoder**, **Courier/Driver**). An employee is evaluated **only** on their own role's KPIs; one role's KPI is never applied to another role. |
| FR-065 | **FR-059** | KPI Targets and Thresholds | Per KPI & role: direction (`Higher is better` / `Lower is better`), target (Green), warning (Yellow/Amber), critical (Red). Defaults load from templates and are editable; reject overlapping/illogical threshold orders. |
| FR-066 | **FR-060** | KPI Weights and Performance Score | Per role: weights must sum to **exactly 100%**. Performance Score = weighted sum of KPI results; percentage KPIs use value directly, time-based KPIs use `target ÷ actual` capped at `100%`. |
| FR-067 | **FR-061** | KPI Calculation Parameters | Shared parameters: **On-time grace window (minutes)**, **Exclusions** (On Hold time, cancelled tasks, customer-caused failures), **Reporting period** (daily, weekly, monthly, quarterly, annual, YTD, custom; calendar or fiscal year), **Minimum task count**, **New-hire grace period (days)**. |
| FR-068 | **FR-062** | KPI Configuration Versioning | Changes apply **only from effective date forward**; past evaluations are never recalculated. Reject effective dates in the past. Keep immutable version history, require Manager confirmation before save, and write old/new values to audit log (**FR-070**, **FR-071**). |
| FR-069 | **FR-063** | KPI Configuration Access Restriction | **Manager-only.** Page and menu entry hidden from Coordinators and operational employees. Direct access via URL or API is rejected (`403 Forbidden`) and logged (`AuditActionType.AccessDenied`). |
| — | **FR-064** | KPI Data Integrity | Compute KPIs from immutable records (completed task records, status history, audit logs), never from user-editable fields. |
| — | **FR-065–067** | Scorecard & Export Alignment | Scorecards and exports reflect role-specific KPIs, traffic-light ratings, eligibility states (minimum task count / new-hire grace), and versioned config metadata; exports are audit-logged. |

---

### Current Codebase Audit — Gaps & Defects Found

#### Gap 1 — Artificial Single-KPI Limit Violates Multi-KPI Role Sets (FR-058, FR-060)
- `backend/Modules/Analytics/KpiConfigurationValidator.cs` (lines 75–78), `backend/Models/DTOs/KpiConfigurationDTOs.cs` (lines 197–202), and `frontend/src/Pages/OpAdmin_Dashboard/KpiConfiguration/KpiConfigurationEditor.tsx` (lines 58–68, 186–188) **block saving more than 1 KPI item per configuration** (`"Only one KPI metric can be configured per role."`).
- This breaks the core requirement of choosing multiple KPIs (typically 2–4) per role whose weights sum to exactly 100%.

#### Gap 2 — Forced `DepartmentId` Dependency Breaks Pure Role-Based KPIs (FR-058)
- `KpiConfigurationValidator.cs` (line 36), `KpiConfigurationDTOs.cs` (line 152), `KpiController.cs` (lines 791–811, 925–945), and `KpiConfigurationEditor.tsx` (lines 154–161) require `DepartmentId` and restrict `TargetRole` to inferred department roles.
- Role-based KPI sets must be configurable directly by **Role** (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier`) with `DepartmentId` optional (supporting company-wide role KPI sets cleanly while keeping backward compatibility for optional department-scoped overrides).
- Also fix role isolation in `KpiCalculationEngine.ResolveConfigurationInMemory`: ensure a configuration explicitly assigned to Role A can never be applied to Role B, and prefer the role-specific active version effective for the evaluation period (`EffectiveStartDate <= periodEnd`).

#### Gap 3 — Missing Shared Calculation Parameters (FR-061)
- `backend/Models/KpiConfiguration.cs` lacks all shared calculation parameter fields:
  - `OnTimeGraceWindowMinutes` (`int`, default `0`)
  - `ExcludeOnHoldTime` (`bool`, default `true`)
  - `ExcludeCancelledTasks` (`bool`, default `true`)
  - `ExcludeCustomerCausedFailures` (`bool`, default `true`)
  - `ReportingPeriodType` (`string`, default `"Monthly"` — `Daily`, `Weekly`, `Monthly`, `Quarterly`, `Annual`, `YTD`, `Custom`)
  - `CalendarType` (`string`, default `"Calendar"` — `Calendar`, `Fiscal`)
  - `FiscalYearStartMonth` (`int`, default `1`, range `1–12`)
  - `MinimumTaskCount` (`int`, default `0`)
  - `NewHireGraceDays` (`int`, default `0`)
- `KpiCalculationEngine.cs` does not apply grace window minutes, task exclusions, On-Hold time deduction (from immutable `AuditLogs`), minimum task threshold (`"Insufficient Data"` / unscored), or new-hire grace period (`user.HireDate ?? user.CreatedAt` → `"New-Hire Grace"` / exempt).

#### Gap 4 — Missing Prospective Versioning, Past-Date Rejection, Confirmation & Audit Logging (FR-062, FR-070, FR-071)
- `KpiController.CreateConfiguration` does not pass `requireProspectiveFutureStart: true` to `KpiConfigurationValidator`, allowing past effective dates.
- `KpiController.UpdateConfiguration` (`PUT /api/kpi/configurations/{id}`) **mutates the existing configuration in place and deletes its `KpiItems`**, destroying version history and retroactively altering past evaluations!
  - **Required behavior:** Editing a configuration must **create a new immutable version** (`VersionNumber = previous + 1`, `ParentConfigurationId = previous.Id`) effective from the new `EffectiveStartDate` (>= today UTC), automatically closing the prior version's `EffectiveEndDate` (`newStart.AddTicks(-1)` or `newStart.AddSeconds(-1)`) without modifying the prior version's items or parameters, so historical evaluations remain 100% unchanged.
- `KpiController` does **not** inject `IAuditLogService` and writes **zero audit logs** on create, version update, delete, or export (missing old/new JSON snapshots, user ID, IP address).
- `KpiController.cs` lines 858–864 contain leftover debug logging (`TRACKED ENTRIES: ...`) that throws a raw exception wrapping EF change tracker state.
- `KpiConfigurationEditor.tsx` saves immediately without a **review preview & confirmation step** (Step B8).

#### Gap 5 — Manager-Only Access Violation & Missing Unauthorized Access Audit Logging (FR-063)
- `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (lines 12442–12470) currently exposes the **`KPI Configuration`** sub-tab and renders `<KpiConfigurationTab />` inside the **Coordinator** workspace (`OpAdmin_Dashboard`), violating FR-063 (*"The page and its menu entry shall not be visible to Coordinators or operational employees, and direct access by URL or API shall be rejected and logged"*).
- `backend/Middleware/AuditLogAccessMiddleware.cs` only logs `403` responses for `/api/audit-logs`, not for `/api/kpi/configurations`, `/api/kpi/formula`, `/api/kpi/variables`, `/api/kpi/test-formula`, or `/api/kpi/departments/*/roles`.

#### Gap 6 — Performance Score Formula & Edge Case Alignment (FR-056, FR-060)
- `KpiCalculationEngine.CalculateWeightedScore`:
  - For percentage KPIs (`Unit == "%"` and `!IsLowerBetter`), FR-060 states *"Percentage KPIs use their value directly"* (`clamp(actualValue, 0, 100) / 100.0 * weight`), whereas current code divides by `TargetValue`.
  - For time-based KPIs (`IsLowerBetter`), FR-060 states *"time-based KPIs use target ÷ actual, capped at 100%"*. Current code awards full weight (`item.Weight`) when `actualValue <= 0` even if `completedCount == 0` — an employee with 0 completed tasks should score `0`, not `100%`!
- Standard template formulas must remain immutable (backend rejects `IsCustomFormula == false` items attempting to inject a `CustomFormula`, and enforces fixed formula semantics for `OTIF`, `ORDER_ACCURACY`, `COMPLETION_RATE`/`TASK_COMPLETION_RATE`, `AHT`/`AVERAGE_HANDLING_TIME`).

---

## 2. Proposed Performance-Optimal Fullstack Solution

All backend and frontend changes are designed to be **minimal, direct, strongly aligned, and free of unnecessary abstractions or external dependencies**:

### Backend Architecture & Performance Optimizations
1. **Schema & Idempotent Startup DDL (`KpiConfiguration` + Migration + `DatabaseStartupDdl.cs`):**
   - Add versioning columns (`VersionNumber` default `1`, `ParentConfigurationId` nullable self-FK) and the 9 shared calculation parameter columns directly on `KpiConfiguration`.
   - Add composite index `IX_KpiConfigurations_TargetRole_IsActive_EffectiveStartDate` for instant index-seek resolution per role and version history queries.
   - Keep `AppDbContext`, EF Core migration, and `DatabaseStartupDdl.cs` (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS` + `ValidateKpiDdl`) strictly in sync.
2. **In-Memory Caching with Immediate Write Invalidation (`IMemoryCache`):**
   - Cache active `KpiConfiguration` + `Items` snapshots in `IMemoryCache` (60-second sliding/absolute TTL) using a single shared cache key invalidated immediately on every Manager `POST`/`PUT`/`DELETE` in `KpiController`.
   - Eliminates repeated DB queries for active KPI rules across scorecard, drill-down, and evaluation endpoints (`O(1)` lookup on hot paths).
3. **Eliminate Over-Fetching, Double-Queries & Cartesian Joins:**
   - **`KpiController.GetAllConfigurations` & `GetConfigurationById` & `GetRoleVersionHistory`:** Use `.AsNoTracking().AsSplitQuery()` with direct SQL `.Select(...)` projections so full `User` (password hash/tokens) and `Department` entities are never materialized.
   - **`KpiController.CreateConfiguration` & `UpdateConfiguration`:** Remove the heavy `.Include(d => d.Users).Include(d => d.JobPositions)` department load (use lightweight `AnyAsync` only when optional `DepartmentId` is provided) and remove the redundant post-save reload + leftover `TRACKED ENTRIES` debug code.
   - **`KpiCalculationEngine.CalculateDepartmentKpiAsync` & `CalculateTeamKpiAsync`:** Preload active configurations **once** and pass them into both `EvaluateEmployeesBatchAsync` and `ResolveConfigurationForScopeInMemory`, eliminating the duplicate untracked/tracked `ResolveConfigurationForScopeAsync` DB query.
   - **Single-Pass Immutable `AuditLogs` Query:** Extend the existing indexed `AuditLogs` query in `KpiCalculationEngine` (`IX_AuditLogs_TargetEntity_TargetEntityId_ActionType_Timestamp`) to fetch `StatusChange` records once per evaluation/batch and compute **both** rework detection (`DonePendingReview -> InProgress`) and `OnHold` duration deduction in one pass (zero extra DB round-trips).
4. **Immutable Versioning, Audit Logging & Access Denial Logging:**
   - `PUT /api/kpi/configurations/{id}` creates a **new version** (`VersionNumber + 1`, `ParentConfigurationId = id`, `EffectiveStartDate >= today UTC`), sets `existing.EffectiveEndDate = newEffectiveStartDate.AddSeconds(-1)` (keeping `existing` immutable for past periods), and returns the newly created version.
   - Add `GET /api/kpi/configurations/history?targetRole=...` to fetch immutable version history for a role (Manager-only).
   - Inject `IAuditLogService` into `KpiController` to record `Create`, `Update` (new version with serialized `oldValue` & `newValue`), `Delete`, and `Export` audit entries with user ID and IP address.
   - Extend `AuditLogAccessMiddleware.cs` to intercept `403 Forbidden` on `/api/kpi/configurations`, `/api/kpi/formula`, `/api/kpi/variables`, `/api/kpi/test-formula`, and `/api/kpi/departments` and log `AuditActionType.AccessDenied` (`TargetEntity = "KpiConfiguration"`).

### Frontend Alignment & Performance Optimizations
1. **Strict Manager-Only Access Boundary (`OpAdmin_Dashboard.tsx` & `SystemAdmin_Dashboard.tsx`):**
   - Remove the `kpi_configuration` sub-tab and `<KpiConfigurationTab />` rendering from `OpAdmin_Dashboard.tsx` (Coordinator workspace). If a Coordinator or operational employee attempts direct navigation (e.g., `?tab=kpi_configuration`), redirect to their default dashboard tab and call a lightweight access-denied log / show an access-restricted toast.
   - Keep `KpiConfigurationTab` exclusively inside `SystemAdmin_Dashboard.tsx` (Manager workspace).
2. **Role-First KPI Configuration UI (`KpiConfigurationTab.tsx`, `KpiConfigurationEditor.tsx`, `FormulaBuilderModal.tsx`, `types.ts`):**
   - **Eliminate 2–3 redundant API calls on mount:** Remove the eager `GET /api/Department/rosters`, `GET /api/job-positions`, and per-department `GET /api/kpi/departments/{id}/roles` calls from `KpiConfigurationTab`/`KpiConfigurationEditor` (reducing mount requests from 3–4 down to **1**: `GET /api/kpi/configurations`). Cache `GET /api/kpi/formula/variables` in module memory after first open.
   - **Role-First Selector & Multi-KPI Support:** Allow selecting any of the 5 roles (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier/Driver`) directly (with Department optional), adding **multiple KPIs** from the 4 fixed standard templates or the Custom Formula Builder (Ratio `× 100` / Average mode + expression builder), setting direction, target, Green/Yellow/Red thresholds, and weights with live 100% weight validation.
   - **Shared Calculation Parameters Section:** Add clean inputs for On-Time Grace Window (minutes), Exclusions toggles (On Hold time, Cancelled tasks, Customer-caused failures), Reporting Period + Calendar/Fiscal Year, Minimum Task Count, and New-Hire Grace Days.
   - **Review Preview, Effective Date Guard & Confirmation Modal (Step B7–B8):** Enforce `min={today}` on effective start date, display a clear before/after or summary preview modal requiring explicit Manager confirmation before saving a new version, and show a collapsible **Version History** drawer per role.
   - **Cache Synchronization:** Call `clearKpiScopeCache()` on every successful KPI configuration save/delete so `KpiDrillDownView` immediately reflects updated role KPI sets.
3. **Scorecard & Drill-Down Alignment (`KpiDrillDownView.tsx`, `KpiMetricCards.tsx`, `KpiDrillDown/types.ts`):**
   - Display `scoringStatus` (`"Scored"`, `"InsufficientData"`, `"NewHireGrace"`), `scoringStatusReason`, `configurationVersion`, and role-specific KPI badges cleanly on scorecards and drill-down rows without breaking existing layouts.

---

## 3. Execution Guardrails

- **Minimal & Straightforward:** Modify only the KPI models/migration/DDL, `KpiController`, `KpiCalculationEngine`, `KpiConfigurationValidator`, `AuditLogAccessMiddleware`, KPI frontend components/types, and their tests. No overengineering or new third-party libraries.
- **Fullstack Contract Alignment:** Every backend DTO field (`KpiConfigurationRequestDTO`, `KpiConfigurationResponseDTO`, `EmployeeKpiEvaluationResultDTO`) must match TypeScript interfaces in `KpiConfiguration/types.ts` and `KpiDrillDown/types.ts` 1:1.
- **3-Strike Failure Stop Rule:** If any coding, build, or test step fails **3 consecutive times**, **STOP immediately**, inform the user, and write a concise failure report in `docs/reports/` instead of retrying indefinitely.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety & Branch Setup
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create backup branch from `origin/main`: `backup/main-before-role-based-kpi-config` and push to `origin`.
- [x] **0.3** Create and checkout feature branch from `origin/main`: `feature/role-based-kpi-configuration-and-perf`.
- [x] **0.4** Verify baseline backend (`dotnet test backend/STARS.Tests.csproj` / `dotnet build`) and frontend (`npm test` / `npm run build`) pass cleanly before edits.

### Phase 1 — Database Schema, EF Migration & Startup DDL
- [x] **1.1** Extend `backend/Models/KpiConfiguration.cs` with:
  - Versioning fields: `VersionNumber` (`int`, default `1`), `ParentConfigurationId` (`Guid?`), `ParentConfiguration` nav property.
  - Shared calculation parameters (FR-061): `OnTimeGraceWindowMinutes` (`int`, default `0`), `ExcludeOnHoldTime` (`bool`, default `true`), `ExcludeCancelledTasks` (`bool`, default `true`), `ExcludeCustomerCausedFailures` (`bool`, default `true`), `ReportingPeriodType` (`string`, default `"Monthly"`), `CalendarType` (`string`, default `"Calendar"`), `FiscalYearStartMonth` (`int`, default `1`), `MinimumTaskCount` (`int`, default `0`), `NewHireGraceDays` (`int`, default `0`).
- [x] **1.2** Update `backend/Data/AppDbContext.cs` entity configuration for `KpiConfiguration`:
  - Configure default values, max lengths, self-referencing FK (`ParentConfigurationId` with `DeleteBehavior.SetNull`), and composite index `(TargetRole, IsActive, EffectiveStartDate)`.
- [x] **1.3** Create EF Core migration (`AddRoleBasedKpiVersioningAndCalcParams`) and update `backend/Data/DatabaseStartupDdl.cs` (both `CREATE TABLE`, idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, index creation, migration history insert, and `ValidateKpiDdl`).
- [x] **1.4** Update `backend/Models/DTOs/KpiConfigurationDTOs.cs` and `backend/Models/DTOs/EmployeeKpiEvaluationDTOs.cs`:
  - Add version & calculation parameter fields to `KpiConfigurationRequestDTO` and `KpiConfigurationResponseDTO`.
  - Add `ConfigurationVersion`, `ScoringStatus` (`"Scored"` | `"InsufficientData"` | `"NewHireGrace"`), and `ScoringStatusReason` to `EmployeeKpiEvaluationResultDTO`.

### Phase 2 — Backend Validation, Versioning, RBAC & Audit Logging
- [x] **2.1** Update `backend/Modules/Analytics/KpiConfigurationValidator.cs` and `KpiConfigurationDTOs.cs`:
  - Remove the artificial `Items.Count > 1` single-KPI restriction (allow 1+ KPIs per role, weights summing to exactly `100%`).
  - Make `DepartmentId` optional while keeping `TargetRole` required (validated against `UserRole`).
  - Reject standard template items (`IsCustomFormula == false`) that attempt to supply a `CustomFormula` (FR-056 fixed formulas).
  - Validate strict threshold ordering (`Higher is better`: `Green >= Amber >= Red` and non-overlapping; `Lower is better`: `Green <= Amber <= Red`).
  - Validate calculation parameters (`OnTimeGraceWindowMinutes >= 0`, `MinimumTaskCount >= 0`, `NewHireGraceDays >= 0`, `FiscalYearStartMonth` in `1..12`, valid `ReportingPeriodType` & `CalendarType`).
  - Enforce `EffectiveStartDate >= today UTC` (reject past effective dates) on prospective create/version saves (FR-062).
- [x] **2.2** Refactor `backend/Controllers/KpiController.cs`:
  - Inject `IAuditLogService` and `IMemoryCache` (with safe optional defaults for existing unit tests).
  - Remove leftover `TRACKED ENTRIES` debug code and heavy `.Include(d => d.Users).Include(d => d.JobPositions)` queries.
  - Optimize `GetAllConfigurations` and `GetConfigurationById` with `.AsNoTracking().AsSplitQuery()` and lean SQL `.Select(...)` projections.
  - Update `CreateConfiguration` (`POST /api/kpi/configurations`): enforce prospective effective date, assign `VersionNumber = 1` (or next version for the role if superseding), invalidate KPI config cache, and log `AuditActionType.Create` with serialized new values + IP.
  - Update `UpdateConfiguration` (`PUT /api/kpi/configurations/{id}`): enforce **immutable versioning** — create a new `KpiConfiguration` row (`VersionNumber = existing.VersionNumber + 1`, `ParentConfigurationId = existing.Id`), cap `existing.EffectiveEndDate` before the new start date without mutating `existing.Items`, invalidate cache, and log `AuditActionType.Update` with serialized `oldValue` & `newValue` + IP.
  - Add `GET /api/kpi/configurations/history` (Manager-only) returning version history filtered by `targetRole` (and optional `departmentId`).
  - Log `AuditActionType.Delete` on `DeleteConfiguration` and `AuditActionType.Export` on `ExportEmployeeScorecard` / `ExportHierarchyScope` (FR-067, FR-070).
- [x] **2.3** Extend `backend/Middleware/AuditLogAccessMiddleware.cs`:
  - Log `AuditActionType.AccessDenied` (`TargetEntity = "KpiConfiguration"`) whenever any non-Manager receives `403 Forbidden` on `/api/kpi/configurations`, `/api/kpi/formula`, `/api/kpi/variables`, `/api/kpi/test-formula`, or `/api/kpi/departments` (FR-063).

### Phase 3 — Backend KPI Calculation Engine & Performance Optimizations
- [x] **3.1** Upgrade `backend/Modules/Analytics/KpiCalculationEngine.cs`:
  - Add `IMemoryCache`-backed active config loader (60s TTL, shared cache key constant invalidated by `KpiController`) with `.AsNoTracking().AsSplitQuery()`.
  - Eliminate duplicate config queries in `CalculateDepartmentKpiAsync` and `CalculateTeamKpiAsync` by preloading once and reusing in memory.
  - Enforce strict **role isolation** in `ResolveConfigurationInMemory`: match role-specific config effective for the evaluation period (`EffectiveStartDate <= endDate && (EffectiveEndDate == null || EffectiveEndDate >= startDate)`), preferring exact role match (department override if present → company-wide role set → default fallback) and **never** applying another role's config.
  - Apply **shared calculation parameters (FR-061)** using immutable records (FR-064):
    - `OnTimeGraceWindowMinutes`: `completionTime <= effectiveDeadline.AddMinutes(config.OnTimeGraceWindowMinutes)`.
    - `ExcludeCancelledTasks`: exclude `TaskStatus.Cancelled` from assigned/eligible denominators.
    - `ExcludeCustomerCausedFailures`: exclude tasks with customer-caused cancellation/failure markers when enabled.
    - `ExcludeOnHoldTime`: extract `OnHold` intervals from the **single-pass** `AuditLogs` (`StatusChange`) query and subtract held duration from handling hours (and pause SLA window).
    - `NewHireGraceDays`: check `user.HireDate ?? user.CreatedAt`; if within grace days of `endDate`, return `ScoringStatus = "NewHireGrace"` with reason and unscored result.
    - `MinimumTaskCount`: if eligible task count `< config.MinimumTaskCount`, return `ScoringStatus = "InsufficientData"` with reason.
  - Align `CalculateWeightedScore` with **FR-060**:
    - Percentage higher-is-better KPIs (`Unit == "%"`): `clamp(actualValue, 0, 100) / 100.0 * weight`.
    - Time-based lower-is-better KPIs: if `completedCount == 0`, score `0.0`; else `min(1.0, target / actual) * weight`.
    - Non-percentage custom higher-is-better KPIs: `min(1.0, actual / target) * weight`.

### Phase 4 — Frontend Manager-Only Alignment, Role-Based KPI UI & Call Optimizations
- [x] **4.1** Enforce Manager-only UI boundary (FR-063):
  - Remove `kpi_configuration` sub-tab and `<KpiConfigurationTab />` from `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (Coordinator workspace).
  - Add guard so direct URL/tab attempts to `kpi_configuration` in non-Manager dashboards redirect safely and show an access-restricted notice.
  - Verify `SystemAdmin_Dashboard.tsx` (Manager workspace) remains the sole host of `<KpiConfigurationTab />`.
- [x] **4.2** Update `frontend/src/Pages/OpAdmin_Dashboard/KpiConfiguration/types.ts`:
  - Add version fields (`versionNumber`, `parentConfigurationId`), shared calculation parameter fields, and canonical 5-role constants (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier`).
- [x] **4.3** Upgrade `KpiConfigurationTab.tsx` & `KpiConfigurationEditor.tsx` & `FormulaBuilderModal.tsx`:
  - Remove unnecessary mount fetches (`GET /api/Department/rosters`, `GET /api/job-positions`, `GET /api/kpi/departments/{id}/roles`) → **1 API call on mount** (`GET /api/kpi/configurations`); cache `/api/kpi/formula/variables` in module scope.
  - Enable **Role-First selection** (all 5 roles, optional Department filter/override) and **Multi-KPI selection** (add/remove multiple standard templates + custom KPIs, live 100% weight bar, direction toggle, target & Green/Yellow/Red thresholds with live ordering validation).
  - Enhance `FormulaBuilderModal.tsx` with guided **Ratio (`fieldA / fieldB * 100`)** and **Average (`total_handling_hours / completed_tasks`)** quick-builders using only approved task fields, plus sample data preview.
  - Add **Shared Calculation Parameters** panel (grace window minutes, exclusion checkboxes, reporting period & calendar/fiscal year, minimum task count, new-hire grace days).
  - Enforce `min={today}` on Effective Start Date, add **Preview & Confirmation Modal** before saving a new version (Step B7–B8), add **Version History** modal/drawer per role, and call `clearKpiScopeCache()` after every save/delete.
- [x] **4.4** Align `KpiDrillDown/types.ts`, `KpiDrillDownView.tsx`, and `KpiMetricCards.tsx`:
  - Render `configurationVersion` badge and `scoringStatus` (`Insufficient Data` / `New-Hire Grace`) badges cleanly on employee scorecards and drill-down rows.

### Phase 5 — Comprehensive Verification: Unit, Edge-Case, Regression & Performance Tests
- [x] **5.1** Backend Unit & Edge-Case Tests (`backend/Tests/Analytics/` & `backend/Tests/DatabaseStartupDdlTests.cs`):
  - Update and expand `KpiConfigurationValidationTests.cs`: multi-KPI role sets summing to 100%, weight != 100% rejected, empty KPIs rejected, overlapping/inverted thresholds rejected (higher & lower is better), past effective date rejected, custom formula unapproved field & division-by-zero rejected, fixed standard formula protected.
  - Expand `KpiControllerTests.cs`: Manager-only access, non-Manager `403` logged to `AuditLogs` via middleware, `PUT` creates immutable new version + closes old version + logs old/new values to `AuditLogs`, version history endpoint returns ordered versions, export logs audit event.
  - Expand `KpiCalculationEngineTests.cs`: strict role isolation (Role A config never applied to Role B), prospective versioning (past period uses v1, future period uses v2 without recalculating v1), On-Time grace window, On-Hold time deduction from AuditLogs, cancelled task exclusion, minimum task count (`InsufficientData`), new-hire grace period (`NewHireGrace`), zero completed tasks AHT = 0 score, percentage direct weighting & time-based `target ÷ actual` capped at 100%.
  - Update `DatabaseStartupDdlTests.cs` to validate all new columns & indexes.
- [x] **5.2** Backend Performance & Regression Tests (`KpiPerformanceOptimizationTests.cs` + full backend suite):
  - Benchmark batch evaluation (e.g., 100+ employees across 5 roles with tasks & status-change audit logs) verifying `O(1)` DB query count (no N+1), cache hit behavior + invalidation on write, and sub-threshold latency.
  - Run full backend regression test suite (`dotnet test`).
- [x] **5.3** Frontend Unit, Alignment & Regression Tests (`frontend/src/test/`):
  - Update & expand `KpiConfiguration.test.tsx`: multi-KPI role configuration, 100% weight enforcement, past effective date rejection, calculation parameters, confirmation modal before save, version history view, single mount API call optimization.
  - Verify `KpiDrillDown.test.tsx` and run full frontend test suite (`npm test`) and production build (`npm run build`).
- [x] **5.4** *(3-Strike Guardrail)* If any build, code, or test step fails 3 consecutive times, stop immediately, notify the user, and produce a failure diagnostic report in `docs/reports/`.

### Phase 6 — Archival, Report & Pull Request
- [x] **6.1** Check off all completed phases and archive this plan to `docs/archived_implementation_plans/ROLE_BASED_KPI_CONFIGURATION_AND_PERF_PLAN.md`.
- [x] **6.2** Write comprehensive implementation & verification report to `docs/reports/ROLE_BASED_KPI_CONFIGURATION_AND_PERF_REPORT.md` (files created/modified, schema/API/UI changes, edge-case matrix, regression & performance test results).
- [x] **6.3** Commit changes cleanly on `feature/role-based-kpi-configuration-and-perf`, push to `origin`, and open a Pull Request to `main` via `gh pr create` (no AI attribution in commits or PR description).
