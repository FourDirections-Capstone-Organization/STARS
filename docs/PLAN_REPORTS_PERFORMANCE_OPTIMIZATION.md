# Implementation Plan: Reports Tab Data-Fetching Performance Optimization (STARS Full-Stack: Backend + Frontend)

**Status:** PLANNED (Awaiting User Approval — No Source Code Modified Yet)  
**Target Defect:** Severely slow data fetching (multi-second to 15+ second stalls) when clicking the **Reports** tab and switching between Reports sub-tabs (`KPI Tracking`, `Task Completion`, `Operational Report`, `Performance Report`, `Delivery Analytics`, `Financial Report`) in STARS (`OpAdmin_Dashboard` & `SystemAdmin_Dashboard`).  
**Scope:** **STARS Full-Stack** — both **Backend (`backend/**`)** (`BE-1` – `BE-4`) and **Frontend (`frontend/src/**`)** (`FE-1` – `FE-3`), plus backend/frontend unit & regression tests, security & performance verification, and final reports.

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-reports-optimization` | `feature/reports-performance-optimization` | `step-1-*` .. `step-8-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any backend or frontend source code.
- **Keep It Simple & Optimal:** Implement only minimal, straightforward, idiomatic EF Core 9 / PostgreSQL and React/TypeScript optimizations (batched queries, `.AsNoTracking()`, lean SQL `.Select(...)` projections, idempotent composite indexes, lazy sub-tab loading, request deduplication, and lightweight in-memory query caching). Avoid new NuGet/NPM dependencies, overengineered abstractions, or spaghetti code.
- **Backward Compatibility & Security Integrity:** Preserve 100% of existing API routes, query parameters, JSON response contracts/DTO shapes, `IKpiCalculationEngine` / `IReportService` / `IDmsIntegrationService` interface signatures, UI/UX behavior, audit logging compliance, RBAC scoping (Manager vs. Coordinator department isolation), and all 21 remediated OWASP security domains (`SEC-01` through `SEC-21` in `docs/SECURITY_AUDIT_REPORT.md`).
- **Git Branching Discipline:**
  - Always branch cleanly from `origin/refactoring/bug-fix`.
  - Create and push backup point `backup/refactoring-bug-fix-before-reports-optimization` from `origin/refactoring/bug-fix` before any edits.
  - Work on `feature/reports-performance-optimization`, creating one dedicated step branch (`step-N-<short-name>`) per step and merging into `feature/reports-performance-optimization` only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all verification phases succeed and the user gives explicit approval.
- **Pre-Commit Testing Rule:**
  - Backend steps (`backend/**`): Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
  - Frontend steps (`frontend/**`): Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, leave the current diff intact, write a failure report detailing the root cause and logs, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** Once all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/reports-performance-optimization.md`.
  2. Create a comprehensive report at `docs/reports/REPORTS_PERFORMANCE_OPTIMIZATION_REPORT.md` documenting all created/modified backend & frontend files, regression test results, security audit test results (21/21 domains), and before-vs-after performance benchmark results (including verification that Reports fetching is substantially faster than baseline and that Login/Dashboard performance remains optimal).
  3. Push `feature/reports-performance-optimization`, verify the backup branch on `origin`, and (upon user approval) merge and push to `origin/refactoring/bug-fix`.

---

## 2. Full-Stack Root Cause Analysis (Confirmed Bottlenecks)

Tracing what executes when a Manager or Coordinator clicks the **Reports** tab (`activeTab === 'reports'`) and interacts with its 6 sub-tabs revealed **7 compounding bottlenecks** (**4 backend** + **3 frontend**), led by a catastrophic $O(D + 4N)$ query explosion on the default **KPI Tracking** tab (`GET /api/kpi/scope`) combined with an eager background DMS API waterfall fired on every Reports mount:

```mermaid
flowchart TD
    CLICK["User clicks Reports Tab<br/>(Default sub-tab: KPI Tracking Drilldown)"]
    FE1["FE-1 (CRITICAL): ReportsTab Mount DMS Waterfall<br/>Unconditionally calls /api/integration/dms/performance-summary -> /api/dms-integration/deliveries<br/>(+ up to 20 sequential /delivery-details fallback calls) even when viewing KPI Tracking"]
    FE2["FE-2 (HIGH): SystemAdmin_Dashboard + ReportsTab Duplicate Calls<br/>Calls /api/reports/filter-options TWICE + re-fetches fetchManagerTasks() & fetchManagerTeamMembers()"]
    FE3["FE-3 (MEDIUM): KpiDrillDownView Uncached Back-Navigation<br/>Re-fetches /api/kpi/scope on every breadcrumb back-click & tab re-entry"]
    BE1["BE-1 (CRITICAL): KpiCalculationEngine.cs<br/>CalculateHierarchicalScopeAsync -> foreach Dept -> foreach User:<br/>4+ sequential DB queries PER EMPLOYEE + Cartesian Tasks x Assignments x Attachments<br/>(~200+ sequential Azure PostgreSQL round-trips for 50 users = 7–15+ sec!)"]
    BE2["BE-2 (HIGH): ReportService.cs (KPI, Performance, Task Completion, Operational)<br/>Missing AsNoTracking() + full tracked entity graphs (User w/ PasswordHash, Task.Description)<br/>+ OperationalSummary loads ALL Departments.Include(Users) just to count active members"]
    BE3["BE-3 (MEDIUM-HIGH): Financial Report & DMS Delivery Performance<br/>GetFinancialReportAsync loads 3 entire FOMS tables tracked w/o SQL projection;<br/>DmsIntegrationService.GetPerformanceSummaryAsync loads full Task + User entities & non-SARGable .ToLower()"]
    BE4["BE-4 (MEDIUM): Missing PostgreSQL Indexes for Report Date/Status Filters<br/>No index on Tasks(UpdatedAt), Tasks(Status, UpdatedAt),<br/>DmsDeliveryPerformances(CompletedAt) / (DriverId, CompletedAt), or TaskDeliveryDetails(DmsStatus)"]
    SLOW["Result: Multi-second to 15+ second Reports tab load stalls"]

    CLICK --> FE1 & FE2 & FE3
    FE3 --> BE1
    FE1 --> BE3
    FE2 --> BE2
    BE1 & BE2 & BE3 --> BE4
    BE1 & BE2 & BE3 & BE4 --> SLOW
```

### 2.1 Backend Bottlenecks (`BE-1` – `BE-4`)

| # | Root Cause | Exact Backend Location | Impact on Reports Latency |
| :-: | :--- | :--- | :--- |
| **BE-1** | **Catastrophic $O(D + 4N)$ N+1 Query Cascade + Cartesian `Tasks × Assignments × Attachments` in Hierarchical KPI Evaluation** | `backend/Modules/Analytics/KpiCalculationEngine.cs` (`CalculateHierarchicalScopeAsync` L308–506, `CalculateDepartmentKpiAsync` L187–244, `CalculateTeamKpiAsync` L246–306, `CalculateEmployeeKpiAsync` L32–95, `ResolveConfigurationAsync` L790–828) | **#1 Primary Root Cause (7–15+ sec on Reports click):** Clicking Reports immediately invokes `GET /api/kpi/scope` (Company level). The engine loops over every active department ($D$) and inside each department loops over **every employee ($N$)** calling `await CalculateEmployeeKpiAsync(user.Id)` sequentially. Each employee triggers **4+ separate tracked DB queries**: (1) re-fetching `Users` with `Department` & `JobPosition`, (2) querying `KpiConfigurations.Include(Items)`, (3) querying `Tasks.Include(Assignments).Include(Attachments)` (Cartesian explosion transferring all `TaskAttachment` rows just to check `Count > 0`), and (4) querying `AuditLogs` for rework IDs. For 6 departments and 50 employees, this fires **~220+ sequential cloud DB round-trips** for a single click! |
| **BE-2** | **Tracked Full Entity Graphs & Unnecessary `.Include(d => d.Users)` across `ReportService.cs`** | `backend/Modules/TaskManagement/ReportService.cs` (`GetKpiTrackingAsync` L24–146, `GeneratePerformanceReportAsync` L148–289, `GetEmployeePerformanceSummaryAsync` L335–404, `GetDepartmentKpiAsync` L679–777, `GetTaskCompletionReportAsync` L812–994, `GetOperationalSummaryAsync` L1040–1221) | **High Impact Across All 4 Core Report Sub-Tabs:** None of these read-only report methods use `.AsNoTracking()`. They hydrate full EF Core change-tracked `Task`, `TaskAssignment`, `User` (including sensitive/wide columns like `PasswordHash`, `RefreshToken`, `Description`), and `Department` entities. Worst of all, `GetOperationalSummaryAsync` (L1094–1097) loads `_db.Departments.Include(d => d.Users)` for every department just to compute `dept.Users.Count(m => m.IsActive && !m.IsDeactivated)`, and `GetEmployeePerformanceSummaryAsync` (L359–362) filters Coordinator department in C# memory *after* fetching from PostgreSQL. |
| **BE-3** | **Full-Table Tracked FOMS Queries & Heavy Entity Hydration in DMS Delivery Performance** | `backend/Modules/TaskManagement/ReportService.cs` (`GetFinancialReportAsync` L1267–1489) & `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (`GetPerformanceSummaryAsync` L1022–1160) | **Medium-High Impact (fires on Financial & Delivery tabs):** `GetFinancialReportAsync` loads 100% of `FomsClientFinancialStatuses`, `TaskFomsInvoiceDetails` (with tracked `Task`, `AssignedDepartment`, `Assignments`), and `TaskFomsCollectionDetails` (with tracked `Task`, `AssignedDepartment`) with zero `.AsNoTracking()` and zero SQL projections. `GetPerformanceSummaryAsync` loads full `TaskDeliveryDetails.Include(Task)` using non-SARGable `d.DmsStatus.ToLower()`, and full `User` rows instead of projecting only `(EmployeeNumber, FirstName, LastName, IsActive, IsDeactivated)`. |
| **BE-4** | **Missing PostgreSQL Composite Indexes for Reporting Date Ranges & DMS Performance** | `backend/Data/DatabaseStartupDdl.cs` & `backend/Data/AppDbContext.cs` | **Medium-High Impact (scales linearly with data growth):** `Tasks.UpdatedAt` has **no index** even though `KpiCalculationEngine`, `GetKpiTrackingAsync`, `GeneratePerformanceReportAsync`, and `GetEmployeePerformanceSummaryAsync` all filter on `UpdatedAt` / `(Status, UpdatedAt)`. `DmsDeliveryPerformances` has no index on `CompletedAt` or `(DriverId, CompletedAt)`, forcing full table sorts on `ORDER BY CompletedAt DESC LIMIT 500`. |

### 2.2 Frontend Bottlenecks (`FE-1` – `FE-3`)

| # | Frontend Bottleneck | Exact Frontend Location | Optimal Fix |
| :-: | :--- | :--- | :--- |
| **FE-1** | **Unconditional Eager DMS Waterfall on Reports Tab Mount (even when viewing KPI Tracking)** | `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (L5754–5756, L5603–5752, L5501–5601) | Gate `fetchDmsPerfData` so it **only** runs when `reportSubTab === 'dms-performance'` (using the existing sub-tab effect at L6452 and removing the unconditional mount `useEffect` at L5754, while still re-fetching when `dmsDriverFilter` changes *on* the `dms-performance` sub-tab). Also skip the redundant `/api/dms-integration/deliveries` call inside `augmentDmsRecords` whenever `performance-summary` already returned resolved `driverName` and valid `starsTaskId` for all records. |
| **FE-2** | **Duplicate `/api/reports/filter-options` & Unnecessary Task/Team Refetches on Manager Reports Tab Click** | `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` (L4018–4023, L4971–4989) & `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (L5420–5432) | Pass `initialDepartments` and `initialEmployees` (from `SystemAdmin_Dashboard`'s already-fetched `/api/reports/filter-options`) into `<ReportsTab />` so `ReportsTab` skips its duplicate `/api/reports/filter-options` call when options are already provided. In `SystemAdmin_Dashboard.tsx`, avoid re-fetching `fetchManagerTasks()` and `fetchManagerTeamMembers()` on `activeTab === 'reports'` when `tmTasks` / `tmTeamMembers` are already populated in state. |
| **FE-3** | **Full Server Re-Fetch on Breadcrumb Back-Navigation & Tab Re-Entry** | `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx` (L87–132) | Add a lightweight 60-second module-level `Map` TTL cache keyed by serialized `/api/kpi/scope` query parameters (bypassed on explicit Refresh button click) so breadcrumb back-navigation and switching away/back to the Reports tab render instantly without waiting on redundant server round-trips. |

---

## 3. Target Full-Stack Architecture (After Optimization)

```mermaid
flowchart LR
    FE["Optimized Frontend Reports Tab<br/>Lazy DMS Delivery Analytics (only on dms-performance tab),<br/>1x /api/reports/filter-options (no duplicate),<br/>0 redundant task/team refetches, 60s KpiDrillDown cache"]
    K1["GET /api/kpi/scope, /department/{id}, /team/{id}<br/>Batched O(1) loading: 5–6 AsNoTracking SQL queries total<br/>(Depts + Users + Teams + Configs + Projected Tasks w/ HasAttachments + Batch Rework AuditLogs)<br/>0 per-employee DB loops, 0 Cartesian Attachments join"]
    R1["GET /api/reports/kpi, /performance, /task-completion,<br/>/operational-summary, /performance-summary/{id}, /kpi/department/{id}<br/>AsNoTracking + lean SQL DTO/anonymous projections<br/>(0 full User/Task entity hydration, SQL member counts)"]
    R2["GET /api/reports/financial & /api/integration/dms/performance-summary<br/>AsNoTracking + lean SQL projections<br/>+ SARGable status/driver predicates"]
    IDX["PostgreSQL Composite Indexes<br/>Tasks(UpdatedAt), Tasks(Status, UpdatedAt),<br/>DmsDeliveryPerformances(CompletedAt), (DriverId, CompletedAt),<br/>TaskDeliveryDetails(DmsStatus) partial index"]
    FAST["Sub-Second Reports Data Fetching<br/>(10x–30x fewer DB queries + zero wasted background waterfalls)"]

    FE --> K1 & R1 & R2 --> IDX --> FAST
```

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Branch Setup & Baseline Capture

- [x] **Step 1: Create Backup Point, Feature Branch & Record Pre-Optimization Baselines**
  - **Actions:**
    1. Fetch `origin` and confirm clean base on `origin/refactoring/bug-fix`.
    2. Create and push backup branch `backup/refactoring-bug-fix-before-reports-optimization` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/reports-performance-optimization` from `origin/refactoring/bug-fix`.
    4. Record baseline test & build results:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm --prefix frontend run build`
    5. Capture pre-optimization baseline metrics (execution time & DB query count for `CalculateHierarchicalScopeAsync` with multi-department / multi-employee data, `ReportService` endpoints, and `DmsIntegrationService.GetPerformanceSummaryAsync`, plus reference metrics from `docs/PERFORMANCE_COMPARISON_REPORT.md` and `docs/performance-test-results.json`).

---

### Phase 2: STARS Backend Optimization Refactoring (One Branch Per Step)

- [x] **Step 2: Eliminate $O(D + 4N)$ Query Explosion & Cartesian Joins in `KpiCalculationEngine` (BE-1)**
  - **Branch:** `step-1-kpi-engine-batch-queries` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/Analytics/KpiCalculationEngine.cs`
    - `[NEW] backend/Tests/Analytics/KpiPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. **Batch-load hierarchical scopes (`CalculateHierarchicalScopeAsync`, `CalculateDepartmentKpiAsync`, `CalculateTeamKpiAsync`):**
       - Replace the nested `foreach (dept)` -> `foreach (user)` -> `await CalculateEmployeeKpiAsync(user.Id)` loop with a single clean batch helper that executes **5–6 flat `.AsNoTracking()` queries total** regardless of employee or department count:
         1. Active/target `Departments` (`.AsNoTracking()`, projected scalar fields).
         2. Scoped `Users` (filtered by department/team + optional `roleFilter`, `.AsNoTracking()`, projected with `DepartmentName` & `JobPositionName`).
         3. Scoped `Teams` + `TeamLeader` name + `Members` user IDs & roles (`.AsNoTracking()`).
         4. Active `KpiConfigurations` + `Items` (loaded **once** via `.AsNoTracking()`, then resolved in-memory per user / department / company using the exact existing precedence rules).
         5. All relevant `Tasks` for the scoped `userIds` within `[normalizedStart, normalizedEnd]` using a **lean SQL projection** (`TaskId`, `Status`, `CreatedAt`, `UpdatedAt`, `Deadline`, `RevisedDeadline`, `PushBackComment`, `HasAttachments = t.Attachments.Any()`, `Assignments = t.Assignments.Where(a => userIdSet.Contains(a.AssignedUserId)).Select(a => new { a.AssignedUserId, a.AssignedAt })`) — eliminating the `Tasks × Assignments × Attachments` Cartesian product and avoiding full `Task` / `TaskAttachment` entity hydration.
         6. Batch rework `AuditLogs` query executed **once** for all completed task IDs across all scoped employees.
       - Compute per-employee, per-team, per-department, and company metrics in memory using the exact same `EvaluateMetrics` and rounding logic so output DTOs are 100% numerically identical.
    2. **Optimize single-employee `CalculateEmployeeKpiAsync`:**
       - Add `.AsNoTracking()` to User, Configuration, Task, and AuditLog queries.
       - Replace `.Include(t => t.Attachments)` with `HasAttachments = t.Attachments.Any()` in a lean projection.
    3. **Keep `IKpiCalculationEngine` and `CalculateFromTasks` / `AggregateDepartmentEvaluation` / `AggregateTeamEvaluation` signatures 100% unchanged.**
    4. **Tests:** Add `KpiPerformanceOptimizationTests.cs` verifying exact numerical parity (Company, Department, Team, Employee scopes, custom formulas, rework detection, role filters, empty scopes) and bounded DB query count ($\le 8$ queries instead of $150+$). Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).

- [x] **Step 3: Optimize `ReportService` Core Report Queries with `.AsNoTracking()` & Lean SQL Projections (BE-2)**
  - **Branch:** `step-2-report-service-projections` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/ReportService.cs`
    - `[NEW] backend/Tests/Reporting/ReportServiceOptimizationTests.cs`
  - **Implementation Details:**
    1. **`GetKpiTrackingAsync`:** Add `.AsNoTracking()` and project only required task/assignment/creator scalar fields — eliminating full tracked `User` & `Task` hydration.
    2. **`GeneratePerformanceReportAsync`:** Add `.AsNoTracking()`, project only required task/assignment/user fields, and use `.AsNoTracking()` on the optional `deptName` / `empName` lookups.
    3. **`GetTaskCompletionReportAsync`:** Add `.AsNoTracking()` and project only required task, department, and assignee scalar fields.
    4. **`GetOperationalSummaryAsync`:** Add `.AsNoTracking()` + lean projection on `Tasks`, and replace `_db.Departments.Include(d => d.Users).Where(d => d.IsActive)` with a direct SQL projection:
       ```csharp
       .Select(d => new { d.Id, d.Name, ActiveMemberCount = d.Users.Count(m => m.IsActive && !m.IsDeactivated) })
       ```
       eliminating loading every `User` row in the database just to count members.
    5. **`GetDepartmentKpiAsync` & `GetEmployeePerformanceSummaryAsync`:** Add `.AsNoTracking()`, lean SQL projections, push Coordinator department filter into SQL in `GetEmployeePerformanceSummaryAsync`, and replace the $O(E \times T)$ nested loop in `GetDepartmentKpiAsync` with an $O(E + T)$ dictionary grouping by `AssignedUserId`.
    6. **Preserve audit log calls (`_auditLogService.LogAsync`)** and all RBAC Coordinator department scoping rules.
    7. **Tests:** Add `ReportServiceOptimizationTests.cs` verifying output parity, Coordinator RBAC isolation, and edge cases. Run `dotnet test` (0 failures).

- [x] **Step 4: Optimize Financial Report (`GetFinancialReportAsync`) & DMS Delivery Performance (`GetPerformanceSummaryAsync`) (BE-3)**
  - **Branch:** `step-3-financial-dms-report-optimization` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/ReportService.cs`
    - `[MODIFY] backend/Modules/DmsIntegration/DmsIntegrationService.cs`
    - `[MODIFY] backend/Tests/Reporting/ReportServiceOptimizationTests.cs`
  - **Implementation Details:**
    1. **`ReportService.GetFinancialReportAsync`:**
       - Add `.AsNoTracking()` and lean `.Select(...)` projections on `FomsClientFinancialStatuses`, `TaskFomsInvoiceDetails`, and `TaskFomsCollectionDetails` (avoiding full tracked `Task` and `Task.Assignments` entity hydration).
       - Apply `departmentId` filter in SQL on `TaskFomsCollectionDetails` when set, matching `TaskFomsInvoiceDetails` scoping.
    2. **`DmsIntegrationService.GetPerformanceSummaryAsync`:**
       - Replace `.Include(d => d.Task)` on `TaskDeliveryDetails` with a lean `.Select(...)` projection (only required scalar fields + `TaskDeadline`, `TaskRevisedDeadline`).
       - Replace non-SARGable `d.DmsStatus.ToLower() == "delivered"` with clean SARGable comparison compatible with both PostgreSQL and EF InMemory tests.
       - Project `driverUsers` to `(EmployeeNumber, FirstName, LastName, IsActive, IsDeactivated)` instead of loading full `User` rows.
    3. **Tests:** Verify Financial report and DMS performance summary parity, driver name resolution, and RBAC scoping. Run `dotnet test` (0 failures).

- [x] **Step 5: Add Targeted PostgreSQL Composite Indexes for Reporting Queries (BE-4)**
  - **Branch:** `step-4-reports-composite-indexes` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs`
    - `[MODIFY] backend/Data/AppDbContext.cs`
    - `[MODIFY] backend/Tests/Analytics/KpiPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Add idempotent `CREATE INDEX IF NOT EXISTS` statements in `DatabaseStartupDdl.cs` (and mirror in `AppDbContext.OnModelCreating`):
       - `IX_Tasks_UpdatedAt` on `"Tasks" ("UpdatedAt")`
       - `IX_Tasks_Status_UpdatedAt` on `"Tasks" ("Status", "UpdatedAt")`
       - `IX_DmsDeliveryPerformances_CompletedAt` on `"DmsDeliveryPerformances" ("CompletedAt" DESC)`
       - `IX_DmsDeliveryPerformances_DriverId_CompletedAt` on `"DmsDeliveryPerformances" ("DriverId", "CompletedAt" DESC)`
       - `IX_TaskDeliveryDetails_Waybill_Status` partial index on `"TaskDeliveryDetails" ("DmsStatus")` `WHERE "DmsWaybillNo" IS NOT NULL`
    2. Verify `DatabaseStartupDdl.ValidateKpiDdl(DatabaseStartupDdl.StartupDdlSql)` still passes with zero errors and add a unit test asserting all 5 new reporting indexes are present in `StartupDdlSql`.
    3. Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).

---

### Phase 3: STARS Frontend Optimization Refactoring (One Branch Per Step)

- [x] **Step 6: Lazy-Load DMS Delivery Analytics & Skip Redundant Deliveries Call in `ReportsTab` (FE-1)**
  - **Branch:** `step-5-fe-reports-dms-lazy-load` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
    - `[NEW] frontend/src/test/ReportsTabPerformanceOptimization.test.tsx`
  - **Implementation Details:**
    1. Remove the unconditional mount `useEffect` at L5754 (`useEffect(() => { fetchDmsPerfData(dmsDriverFilter); }, [dmsDriverFilter, fetchDmsPerfData])`) that fires DMS requests on every Reports tab mount and every `tasks` refresh.
    2. Gate `fetchDmsPerfData` so it runs **only** when `reportSubTab === 'dms-performance'` (including when `dmsDriverFilter` changes while on `dms-performance`).
    3. Inside `augmentDmsRecords` (L5501–5512), check whether every record from `/api/integration/dms/performance-summary` already has a resolved `driverName` (not empty / not equal to raw `driverId` / not `'unassigned'`) and a valid `starsTaskId`; if so, skip the extra `/api/dms-integration/deliveries` HTTP round-trip completely.
    4. **Tests:** Add Vitest assertions in `ReportsTabPerformanceOptimization.test.tsx` verifying zero DMS API calls on Reports tab mount (when on default `kpi-tracking`), lazy fetch when switching to `dms-performance`, and skipped `/api/dms-integration/deliveries` when records are already enriched. Run `npm --prefix frontend test` and `npm --prefix frontend run build` (0 failures / 0 errors).

- [x] **Step 7: Deduplicate `/api/reports/filter-options` & Skip Redundant Task/Team Refetches on Manager Reports Click (FE-2)**
  - **Branch:** `step-6-fe-reports-filter-dedup` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
    - `[MODIFY] frontend/src/test/ReportsTabPerformanceOptimization.test.tsx`
  - **Implementation Details:**
    1. Store both `departments` and `employees` from `SystemAdmin_Dashboard.tsx`'s lazy `/api/reports/filter-options` call (L4971–4989) and pass them as optional `initialDepartments` / `initialEmployees` props to `<ReportsTab />`.
    2. In `ReportsTab` (`OpAdmin_Dashboard.tsx` L5420–5432), initialize state from `initialDepartments` / `initialEmployees` when provided and skip firing a second `/api/reports/filter-options` request if both are already populated (keeping full standalone fallback for `OpAdmin_Dashboard` and existing tests!).
    3. In `SystemAdmin_Dashboard.tsx` (L4018–4023), when `activeTab === 'reports'`, only call `fetchManagerTasks()` if `tmTasks.length === 0` and only call `fetchManagerTeamMembers()` if `tmTeamMembers.length === 0`, eliminating redundant full task & team reloads on every click to Reports.
    4. **Tests:** Add Vitest assertions confirming `/api/reports/filter-options` is called only once on Manager Reports click and existing `ManagerReportsTab.test.tsx` / `DashboardLoadOptimization.test.tsx` / `KpiDrillDown.test.tsx` all pass. Run `npm --prefix frontend test` and `npm --prefix frontend run build`.

- [x] **Step 8: Add Lightweight 60-Second Query Cache to `KpiDrillDownView` (FE-3)**
  - **Branch:** `step-7-fe-kpi-drilldown-cache` (from `feature/reports-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx`
    - `[MODIFY] frontend/src/test/ReportsTabPerformanceOptimization.test.tsx`
  - **Implementation Details:**
    1. Add a minimal module-level `Map<string, { data: KpiHierarchyScopeResultDTO; ts: number }>` cache with a `60_000 ms` TTL keyed by the serialized `/api/kpi/scope` query parameters (plus a small helper `clearKpiScopeCache()` exported for unit test isolation).
    2. In `fetchScopeData(currentFilters, bypassCache = false)`: return cached data immediately when valid and `!bypassCache`; pass `bypassCache = true` from the manual Refresh button handler so users can always force a live reload.
    3. **Tests:** Add Vitest assertions verifying cache hit on breadcrumb back-navigation / remount and cache bypass on Refresh click. Run `npm --prefix frontend test` and `npm --prefix frontend run build`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification

- [x] **Step 9: Run Full Regression Tests, Security Audit Tests & Performance Benchmarks**
  - **Branch:** `step-8-reports-regression-and-perf-tests` (from `feature/reports-performance-optimization`)
  - **Actions:**
    1. **Backend Build & Full Regression Suite:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors)
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures across all existing + new tests, including all `Analytics\*`, `Reporting\*`, `DmsIntegration\*`, `TaskManagement\*`, and `AuthenticationAndCredentials\*` tests).
    2. **Frontend Build & Full Regression Suite:**
       - `npm --prefix frontend test` (0 failures across all suites including `KpiDrillDown.test.tsx`, `ManagerReportsTab.test.tsx`, `DeliveryAnalytics*.test.tsx`, `DashboardLoadOptimization.test.tsx`, `ReportsTabPerformanceOptimization.test.tsx`).
       - `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    3. **Security Audit Verification (All 21 Domains):**
       - Run all security test suites (`SecurityHeadersMiddlewareTests`, `SessionRevocationSecurityTests`, `AntiEnumerationSecurityTests`, `TokenHashingSecurityTests`, `AttachmentSecurityTests`, `TaskCommentSecurityTests`, `UserSecurityTests`) and verify Coordinator vs. Manager RBAC isolation on all `/api/reports/*` and `/api/kpi/*` endpoints.
       - Reference and confirm zero regression against `docs/SECURITY_AUDIT_REPORT.md` and `docs/STARS_Security_Audit_Report.pdf`.
    4. **Performance Verification (Before vs. After):**
       - Run targeted Reports & KPI benchmark tests comparing pre-optimization vs. post-optimization latency and DB query counts (verifying $\ge 85\%$ reduction in DB round-trips on `GET /api/kpi/scope` and measurable speedup across all report endpoints, plus elimination of eager DMS/duplicate frontend requests on Reports mount).
       - Run `node scripts/perf-test-runner.mjs` and compare against `docs/PERFORMANCE_TEST_REPORT.md`, `docs/PERFORMANCE_COMPARISON_REPORT.md`, `docs/PERFORMANCE_BENCHMARK_REPORT.md`, and `docs/performance-test-results.json` — explicitly verifying that **Reports fetching is substantially faster and optimal** AND that **Login (`/api/auth/login`), Health, Task, and Webhook performance remain fast with zero regressions**.
       - Regenerate PDF reports via `scripts/` if benchmark baselines are updated.

---

### Phase 5: Archival, Comprehensive Report & Gated Production Promotion

- [ ] **Step 10: Archive Plan, Generate Comprehensive Report & Promote to `origin/refactoring/bug-fix`**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan and archive it to `docs/archive/plans/reports-performance-optimization.md`.
    2. Create a comprehensive final report at `docs/reports/REPORTS_PERFORMANCE_OPTIMIZATION_REPORT.md` detailing:
       - Executive summary & full-stack root cause resolution (`BE-1` – `BE-4` + `FE-1` – `FE-3`).
       - Complete list of all created and modified backend & frontend files.
       - Regression test results (Backend `dotnet test` + Frontend `npm test` & `npm run build`).
       - Security audit verification results (21/21 domains).
       - Before vs. after performance benchmark metrics (DB query counts, frontend request counts on Reports tab mount, latency p50/p95/p99, login/dashboard non-regression confirmation).
    3. Push `feature/reports-performance-optimization` to `origin` and confirm backup branch `backup/refactoring-bug-fix-before-reports-optimization` exists on `origin`.
    4. **Gated Promotion:** Upon explicit user approval after reviewing verification results, merge `feature/reports-performance-optimization` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix`.
