# Implementation Plan: Dashboard Data-Loading Performance Optimization (STARS Full-Stack: Backend + Frontend)

**Status:** COMPLETED (All 5 Phases Implemented, Verified & Archived)  
**Target Defect:** Slow dashboard data loading (multiple seconds before charts, metrics, task summaries, biomarker alerts, delivery summaries, and FOMS financial dashboards finish rendering) across STARS role dashboards (`OpAdmin_Dashboard`, `SystemAdmin_Dashboard`, `OpEmployee_Dashboard`, `EmployeeDashboard`, `BiomarkerDashboard`, and `FomsFinancialMetricsView`).  
**Scope:** **STARS Full-Stack** — both **Backend (`backend/**`)** (`BE-1` – `BE-6`) and **Frontend (`frontend/src/**`)** (`FE-1` – `FE-5`), plus unit/regression tests, security & performance verification, and reports.

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-dashboard-optimization` | `feature/dashboard-performance-optimization` | `step-1-*` .. `step-8-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any backend or frontend source code.
- **Keep It Simple & Optimal:** Implement only minimal, straightforward, idiomatic EF Core / PostgreSQL / ASP.NET Core and React/TypeScript optimizations. Avoid new NuGet/NPM dependencies, overengineered caching abstractions, or spaghetti code. Preserve 100% of existing OWASP security controls (SEC-01 through SEC-21) and RBAC/visibility rules (Manager, Coordinator, Dispatcher, Encoder, Courier, Accountant).
- **Backward Compatibility:** Preserve all existing API routes, query parameters, JSON response contracts/DTO shapes, pagination semantics, service constructor/interface compatibility, and UI/UX behavior across all dashboards.
- **Git Branching Discipline:**
  - Always branch cleanly from `origin/refactoring/bug-fix`.
  - Create and push backup point `backup/refactoring-bug-fix-before-dashboard-optimization` before making any changes.
  - Work on `feature/dashboard-performance-optimization`, using one dedicated step branch (`step-N-<short-name>`) per step, merging each step into the feature branch only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all verification phases succeed and the user gives explicit approval.
- **Pre-Commit Testing Rule:**
  - Backend steps (`backend/**`): Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
  - Frontend steps (`frontend/**`): Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, leave the current diff intact, write a failure report detailing the root cause and logs, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** Once all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/dashboard-performance-optimization.md`.
  2. Create a comprehensive report at `docs/reports/DASHBOARD_PERFORMANCE_OPTIMIZATION_REPORT.md` documenting all created/modified backend & frontend files, regression test results, security audit results (21/21 domains), and before-vs-after performance benchmark results.
  3. Push `feature/dashboard-performance-optimization`, verify the backup branch on `origin`, and (upon user approval) merge and push to `origin/refactoring/bug-fix`.

---

## 2. Full-Stack Root Cause Analysis (Confirmed Bottlenecks)

Scanning all STARS dashboards (`OpAdmin_Dashboard`, `SystemAdmin_Dashboard`, `OpEmployee_Dashboard`, `EmployeeDashboard`, `BiomarkerDashboard`, `FomsFinancialMetricsView`) and tracing every API endpoint they invoke revealed **11 compounding bottlenecks** (**6 backend** + **5 frontend**):

```mermaid
flowchart TD
    FE["Frontend Calling Bottlenecks (FE-1 – FE-5)<br/>Oversized pageSize=500/100 task polling every 30s,<br/>400ms ActivityLog delay + double 15s/30s timers,<br/>eager unused report/activity fetches, per-tab /api/Role, redundant /api/Auth/me"]
    BE1["BE-1: DashboardService.cs & DashboardController.cs<br/>2x full-table Tasks queries + Cartesian Include + tracked full User entities<br/>+ unused Coordinator Users.FindAsync()"]
    BE2["BE-2: TaskService.GetAllAsync<br/>5x Include() (Tasks x Assignments x Attachments Cartesian product)<br/>loads full Attachment rows just for .Count & full User entities"]
    BE3["BE-3: AnalyticsBiomarkerController.GetLatestBiomarkerResults<br/>8 sequential DB round-trips (6 separate CountAsync calls)<br/>+ 0 indexes on BiomarkerAlerts"]
    BE4["BE-4: FomsIntegrationService & DmsIntegrationService<br/>Synchronous blocking external HTTP calls (10s–25s timeout)<br/>on EVERY dashboard read with zero cooldown + untracked/duplicate queries"]
    BE5["BE-5: Supporting Dashboard Endpoints<br/>UserService, AuditLogService, HierarchyService, NotificationService,<br/>ReportService missing AsNoTracking() & lightweight projections"]
    BE6["BE-6: Missing PostgreSQL Composite Indexes<br/>No AssignedUserId index on TaskAssignments, 0 indexes on BiomarkerAlerts,<br/>missing (RecipientId, CreatedAt) & (UserId, Timestamp) & active Users indexes"]
    SLOW["Result: Multi-second dashboard load stalls (2–15+ sec)"]

    FE --> BE1 & BE2 & BE3 & BE4 & BE5
    BE1 & BE2 & BE3 & BE5 --> BE6
    BE1 & BE2 & BE3 & BE4 & BE5 & BE6 --> SLOW
```

### 2.1 Backend Bottlenecks (`BE-1` – `BE-6`)

| # | Root Cause | Exact Backend Location | Impact on Dashboard Latency |
| :-: | :--- | :--- | :--- |
| **BE-1** | **Duplicate full-table `Tasks` query, Cartesian `.Include()`, no `AsNoTracking()`, and unused Coordinator DB lookup** | `backend/Modules/TaskManagement/DashboardService.cs` (L31–166, L186–209, L251–279) & `backend/Controllers/DashboardController.cs` (L47–52, L87–92) | **Highest Core Dashboard Impact:** `GetDashboardMetricsAsync` loads **every task in the database** (all statuses) with tracked `AssignedDepartment`, `Assignments`, and full `AssignedUser` entities, and then **re-queries `_db.Tasks` a second time** (`deptWorkloadQuery`) with the exact same filters! `GetWorkloadByDepartmentAsync` and `GetEmployeeAvailabilityAsync` also load tracked full entities. `DashboardController` runs `Users.FindAsync()` for Coordinators even though `requestUserDepartmentId` is unused in `DashboardService`. |
| **BE-2** | **Cartesian explosion (`Assignments × Attachments`) and full entity graph loading on `GET /api/Task`** | `backend/Modules/TaskManagement/TaskService.cs` (L184–305) | **High Impact Across All 4 Dashboards:** `OpAdmin`, `SystemAdmin` (`pageSize=500`→`100` every 30s), `OpEmployee` (`pageSize=200`→`100`), and `EmployeeDashboard` all call `GET /api/Task` on mount. Joining two 1-to-many collections (`Assignments` + `Attachments`) without `.AsSplitQuery()` or projection multiplies rows and loads full `TaskAttachment` & `User` rows just to return `AttachmentCount` and basic assignee fields. |
| **BE-3** | **8 sequential DB round-trips & 0 indexes on `GET /api/analytics/biomarkers/latest`** | `backend/Controllers/AnalyticsBiomarkerController.cs` (L42–108) | **High Impact on Biomarker Dashboard:** Executes 8 sequential `await` queries (`filteredCount`, tracked `paged`, plus 6 separate `unfilteredQuery.CountAsync()` queries) against a completely unindexed `BiomarkerAlerts` table. Collapsing the 6 summary counts into 1 conditional `GroupBy(_ => 1)` SQL query + adding indexes cuts DB round-trips from 8 to 2–3. |
| **BE-4** | **Synchronous blocking external HTTP calls (10s–25s timeout) on every FOMS & DMS dashboard read** | `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (L1052–1138) & `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (L1155–1393) | **Highest Worst-Case Stall (3–25+ sec):** `GetDashboardFinancialSummaryAsync` synchronously calls external FOMS (10s timeout) + writes to PostgreSQL on every request. `GetAllDeliveriesAsync` synchronously calls `GetPendingOrdersAsync()` (external DMS, 25s timeout) on every request, lacks `AsNoTracking()`, and scans `[Pre-Delivery]` tasks twice. Adding a simple 60s `IMemoryCache` sync cooldown + bounded 4s dashboard read timeout + `AsNoTracking()` eliminates repeat multi-second stalls while preserving live sync and graceful local fallback. |
| **BE-5** | **Missing `.AsNoTracking()` & unnecessary full-entity tracking on supporting dashboard endpoints** | `backend/Modules/UserAccountManagement/UserService.cs` (L234–285), `backend/Modules/TaskManagement/AuditLogService.cs` (L85–134), `backend/Modules/OrganizationalStructure/HierarchyService.cs` (L238–268), `backend/Modules/Notifications/NotificationService.cs` (L196–230), `backend/Modules/TaskManagement/ReportService.cs` (L784–802) | **Medium Compounding Impact:** `SystemAdmin_Dashboard` and `OpAdmin_Dashboard` fire `/api/User`, `/api/audit-logs`, `/api/Notification`, `/api/reports/filter-options`, and `/api/Hierarchy/employee/{id}/dashboard` on mount and during polling. Adding `.AsNoTracking()`, lightweight projections, and a `static readonly Regex` in `AuditLogService` reduces memory allocation, change-tracker overhead, and DB payload size. |
| **BE-6** | **Missing high-impact composite & partial PostgreSQL indexes for dashboard access patterns** | `backend/Data/DatabaseStartupDdl.cs` & `backend/Data/AppDbContext.cs` | **Medium-High Impact (scales with data growth):** Missing `IX_TaskAssignments_AssignedUserId_TaskId` (used by every employee/coordinator task & dashboard query), zero indexes on `BiomarkerAlerts` (`ScanDateTime`, `DepartmentId`, `MetricName`, `Severity`), missing `IX_Notifications_RecipientId_CreatedAt`, missing `IX_AuditLogs_UserId_Timestamp`, and missing partial index on active `Users (LastName, FirstName)`. |

### 2.2 Frontend Bottlenecks (`FE-1` – `FE-5`)

| # | Frontend Bottleneck | Exact Frontend Location | Optimal Fix |
| :-: | :--- | :--- | :--- |
| **FE-1** | **Oversized `/api/Task` polling for header notification badges (`pageSize=500` / `pageSize=100` on mount & every 30s)** | `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` (L4841–4913) & `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (L10115–10220) | Replace the unfiltered `pageSize=500`/`100` full-task fetch in `fetchAwaitingReview` with targeted server-filtered parallel requests (`status=2&pageSize=25` for Awaiting Review + `isOverdue=true&pageSize=25` for Overdue), cutting transferred rows and payload size dramatically on mount and every 30s poll. |
| **FE-2** | **Artificial 400ms mount delay + duplicate polling intervals on Activity Logs** | `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` (L4905, L5024–5040) | Fire `fetchActivityLogs(1)` immediately when `activeTab` becomes `'dashboard'` or `'activity_logs'` (apply the 400ms debounce **only** when text/filter inputs change), and remove the duplicate `fetchActivityLogs` call from the 30s interval (keeping one clean 30s polling interval instead of overlapping 15s + 30s timers). |
| **FE-3** | **Eager unused mount fetch (`/api/reports/filter-options`) & redundant `/api/Role` fetch on every tab switch** | `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` (L4949–4963, L5143–5145) | Fetch `/api/Role` once on mount (`[]`) instead of on every `[activeTab]` change; lazy-load `/api/reports/filter-options` only when `activeTab === 'reports'` (cached once loaded via a ref/state guard). |
| **FE-4** | **Unconditional `GET /api/Auth/me` on every dashboard mount & eager unused `fetchActivityLogs` on Employee Dashboard mount** | `OpAdmin_Dashboard.tsx` (L8838–8871), `SystemAdmin_Dashboard.tsx` (L5115–5141), `OpEmployee_Dashboard.tsx` (L2520–2565) | Skip the mount `/api/Auth/me` call when `firstName` and `lastName` (and `email`) are already populated in `localStorage` from the enriched `AuthResponseDTO` login response; in `OpEmployee_Dashboard`, remove the eager `fetchActivityLogs(1)` on initial mount since L2563 already loads it when `activeTab === 'activity_logs'`. |
| **FE-5** | **3 independent unbounded dropdown fetches on `BiomarkerDashboard` mount** | `frontend/src/Pages/EmergingTechAI/BiomarkerDashboard.tsx` (L100–137) | Consolidate the 3 mount dropdown fetches (`/api/Department`, `/api/Team`, `/api/User`) into a single `Promise.allSettled` call with a lightweight module-level TTL cache (e.g., 2 minutes) so switching to/from the Biomarker tab doesn't re-fetch all departments, teams, and users every time. |

---

## 3. Target Full-Stack Architecture (After Optimization)

```mermaid
flowchart LR
    FE["Optimized Frontend Dashboards<br/>Targeted status=2/isOverdue header fetches,<br/>0ms ActivityLog mount + single 30s poll,<br/>lazy reports/activity tabs, 1x /api/Role, cached /api/Auth/me & Biomarker options"]
    D1["/api/Dashboard/*<br/>1 SQL projection query (0 duplicate Tasks query)<br/>AsNoTracking + 0 unused User.FindAsync"]
    D2["/api/Task<br/>Clean base counts query + direct SQL DTO projection<br/>(0 Cartesian Assignments x Attachments join)"]
    D3["/api/analytics/biomarkers/latest<br/>2–3 SQL queries (1 single conditional GroupBy summary)<br/>+ Indexed BiomarkerAlerts"]
    D4["/api/integration/foms/dashboard-summary &<br/>/api/dms-integration/deliveries<br/>60s IMemoryCache external sync cooldown + 4s bounded timeout<br/>+ AsNoTracking local fallback"]
    D5["/api/User, /api/audit-logs, /api/Notification,<br/>/api/Hierarchy/.../dashboard, /api/reports/filter-options<br/>AsNoTracking + targeted projections + 7 Composite PG Indexes"]
    FAST["Fast, Sub-Second Warm Dashboard Loads<br/>(Fewer HTTP calls + lean SQL + zero 10–25s stalls)"]

    FE --> D1 & D2 & D3 & D4 & D5 --> FAST
```

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Branch Setup & Baseline Capture
- [x] **Step 1: Create Backup Point, Feature Branch & Record Pre-Optimization Baselines**
  - **Actions:**
    1. Fetch `origin` and confirm clean base on `origin/refactoring/bug-fix`.
    2. Create and push backup branch `backup/refactoring-bug-fix-before-dashboard-optimization` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/dashboard-performance-optimization` from `origin/refactoring/bug-fix`.
    4. Record baseline test & build results:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm --prefix frontend run build`
    5. Capture pre-optimization dashboard endpoint benchmark baselines (response latency & DB round-trips for `/api/Dashboard/metrics`, `/api/Dashboard/workload/department`, `/api/Dashboard/employee-availability`, `/api/Task`, `/api/analytics/biomarkers/latest`, `/api/User`, `/api/audit-logs`, `/api/Notification`, `/api/integration/foms/dashboard-summary`, `/api/dms-integration/deliveries`).

---

### Phase 2: STARS Backend Optimization Refactoring (One Branch Per Step)

- [x] **Step 2: Optimize `DashboardService` & `DashboardController` (Eliminate Duplicate Full-Table Query & Tracked Entity Loads — BE-1)**
  - **Branch:** `step-1-dashboard-service-projections` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/DashboardService.cs`
    - `[MODIFY] backend/Controllers/DashboardController.cs`
    - `[NEW] backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. In `DashboardService.GetDashboardMetricsAsync`:
       - Remove the completely redundant 2nd `_db.Tasks` query (`deptWorkloadQuery`, L99–129) — derive `DepartmentWorkload` directly from the same filtered active tasks already fetched in query 1.
       - Switch the single `Tasks` query to `.AsNoTracking()` with a lightweight SQL `.Select(...)` projection containing only the fields needed for status counts, overdue checks, employee workload, and department workload (eliminating full `User`, `Department`, and `Task` entity hydration).
       - Preserve 100% of Coordinator scoping (`CreatedById == requestUserId || Assignments.Any(a => a.AssignedUserId == requestUserId)`), date/department/status/employee/scope filters, and `DashboardMetricsDTO` fields (including `User.Department.Name` via SQL projection).
    2. In `DashboardService.GetWorkloadByDepartmentAsync`:
       - Switch to `.AsNoTracking()` and project only `AssignedDepartmentId`, `AssignedDepartment.Name`, `Deadline`, `RevisedDeadline`, and `Assignments.Select(a => a.AssignedUserId)` before grouping/paginating.
    3. In `DashboardService.GetEmployeeAvailabilityAsync`:
       - Switch to `.AsNoTracking()` and project directly to `EmployeeAvailabilityResponseDTO` in SQL (no full `User` entity with `PasswordHash`/`RefreshToken`).
    4. In `DashboardController`:
       - Remove the unused `await _db.Users.FindAsync(requestUserId)` lookup in `GetMetrics` and `GetWorkloadByDepartment` (since `DashboardService` scopes Coordinators by `requestUserId`, not `requestUserDepartmentId`, saving an unnecessary DB round-trip on every Coordinator dashboard load).
  - **Verification:**
    - Add unit tests in `DashboardPerformanceOptimizationTests.cs` verifying identical metrics, employee workload, department workload, coordinator scoping, and employee availability pagination.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-1-dashboard-service-projections` into `feature/dashboard-performance-optimization`.

- [x] **Step 3: Eliminate Cartesian Explosion & Heavy Entity Loads in `TaskService.GetAllAsync` (BE-2)**
  - **Branch:** `step-2-task-list-projection` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/TaskService.cs`
    - `[MODIFY] backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Build the visibility-filtered base query with `_db.Tasks.AsNoTracking()` **without** `.Include()` chains so the `counts` aggregation and `totalCount` queries run lean SQL with zero unnecessary joins.
    2. Replace the 5-`.Include()` Cartesian query (`Assignments × Attachments`) + `foreach MapToResponseDTOAsync` loop with a clean SQL `.Select(...)` projection that computes `AttachmentCount = t.Attachments.Count()` in SQL (without loading `TaskAttachment` rows) and projects only the required `CreatedBy`, `AssignedDepartment`, `Team`, and `Assignees` columns.
    3. Preserve 100% of existing `TaskResponseDTO` fields, `MyCompletionPercentage`, `TaskNumber` fallback (`Id[..8].ToUpper()`), visibility filters (FR-010 to FR-013), and `TaskListResponseDTO` summary counts.
  - **Verification:**
    - Add unit tests verifying `GetAllAsync` returns accurate `AttachmentCount`, `Assignees` (including `Department` and `CompletionPercentage`), `MyCompletionPercentage`, and summary counts for Manager, Coordinator, and Employee roles.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-2-task-list-projection` into `feature/dashboard-performance-optimization`.

- [x] **Step 4: Consolidate `AnalyticsBiomarkerController` 8-Query Waterfall into Single Conditional Aggregation (BE-3)**
  - **Branch:** `step-3-biomarker-single-aggregation` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Controllers/AnalyticsBiomarkerController.cs`
    - `[MODIFY] backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Add `.AsNoTracking()` to `filteredQuery` in `GetLatestBiomarkerResults`.
    2. Replace the 6 sequential `unfilteredQuery.CountAsync(...)` calls (L98–107) with **1 single conditional aggregation query** (`_db.BiomarkerAlerts.AsNoTracking().GroupBy(_ => 1).Select(...)`) computing `TotalViolations`, `TotalSlaBreaches`, `TotalWorkloadOverloads`, `TotalCriticalFlags`, `TotalHighMediumFlags`, and `TotalLowFlags` in one DB round-trip.
    3. When no filters are active, reuse `summary.TotalViolations` as `filteredCount` to save an additional `CountAsync()` round-trip (cutting 8 DB round-trips down to 2 unfiltered / 3 filtered).
  - **Verification:**
    - Add unit tests verifying filtered + unfiltered pagination and exact `BiomarkerSummaryDTO` counts (including empty table edge case).
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-3-biomarker-single-aggregation` into `feature/dashboard-performance-optimization`.

- [x] **Step 5: Add Short Sync Cooldown, Bounded Read Timeout & `AsNoTracking()` to FOMS & DMS Dashboard Endpoints (BE-4)**
  - **Branch:** `step-4-foms-dms-dashboard-cooldown` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/FomsIntegration/FomsIntegrationService.cs`
    - `[MODIFY] backend/Modules/DmsIntegration/DmsIntegrationService.cs`
    - `[MODIFY] backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Inject optional `IMemoryCache? cache = null` into `FomsIntegrationService` and `DmsIntegrationService` (optional parameter preserves 100% backward compatibility with all existing unit test constructors).
    2. In `FomsIntegrationService.GetDashboardFinancialSummaryAsync`:
       - Gate the outbound live HTTP sync to FOMS behind a 60-second `IMemoryCache` cooldown key (and cap the dashboard read HTTP timeout to 4 seconds instead of 10 seconds, falling back cleanly to local `FomsClientFinancialStatuses` on timeout/failure).
       - Add `.AsNoTracking()` to `taskInvoices`, `overdueCollections`, `generalFomsTasks`, and `managedTaskIds` (and to `records` when sync is skipped).
    3. In `DmsIntegrationService.GetAllDeliveriesAsync`:
       - Cache `GetPendingOrdersAsync()` result for 60 seconds in `IMemoryCache` (with a 4-second bounded timeout on the dashboard read path) so repeated Delivery Summary loads don't block on Japan East DMS HTTP calls.
       - Add `.AsNoTracking()` to `TaskDeliveryDetails` query (L1157) and combine the two duplicate `[Pre-Delivery]` `Tasks` queries (L1284 & L1388) into a single query.
  - **Verification:**
    - Add unit tests verifying cooldown caching skips redundant outbound HTTP calls within 60s, falls back cleanly when external service is slow/unavailable, and returns identical dashboard summaries.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-4-foms-dms-dashboard-cooldown` into `feature/dashboard-performance-optimization`.

- [x] **Step 6: Add `.AsNoTracking()` & Lightweight Projections to Supporting Dashboard Services + Composite PostgreSQL Indexes (BE-5 & BE-6)**
  - **Branch:** `step-5-supporting-queries-and-indexes` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/UserAccountManagement/UserService.cs`
    - `[MODIFY] backend/Modules/TaskManagement/AuditLogService.cs`
    - `[MODIFY] backend/Modules/OrganizationalStructure/HierarchyService.cs`
    - `[MODIFY] backend/Modules/Notifications/NotificationService.cs`
    - `[MODIFY] backend/Modules/TaskManagement/ReportService.cs`
    - `[MODIFY] backend/Controllers/ReportController.cs`
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs`
    - `[MODIFY] backend/Data/AppDbContext.cs`
    - `[MODIFY] backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Add `.AsNoTracking()` to:
       - `UserService.GetAllAsync`
       - `AuditLogService.GetAllAsync` (plus hoist `guidRegex` to a `private static readonly Regex` with `RegexOptions.Compiled`, and project `a.User` lightweight fields instead of loading full `User` entities)
       - `HierarchyService.GetEmployeeDashboardAsync` & `ResolveSupervisorAsync`
       - `NotificationService.GetAllAsync`
       - `ReportService.GetReportFilterOptionsAsync` (and replace tracked `_db.Users.FindAsync(requestUserId)` in `ReportController.GetFilterOptions` with `.AsNoTracking().Where(u => u.Id == requestUserId).Select(u => u.DepartmentId).FirstOrDefaultAsync()`).
    2. Add idempotent PostgreSQL composite/partial indexes to `DatabaseStartupDdl.cs` (and matching EF Core `HasIndex` definitions in `AppDbContext.cs`):
       - `IX_TaskAssignments_AssignedUserId_TaskId` on `"TaskAssignments" ("AssignedUserId", "TaskId")`
       - `IX_BiomarkerAlerts_ScanDateTime` on `"BiomarkerAlerts" ("ScanDateTime" DESC)`
       - `IX_BiomarkerAlerts_DepartmentId_ScanDateTime` on `"BiomarkerAlerts" ("DepartmentId", "ScanDateTime" DESC)`
       - `IX_BiomarkerAlerts_MetricName_Severity` on `"BiomarkerAlerts" ("MetricName", "Severity")`
       - `IX_Notifications_RecipientId_CreatedAt` on `"Notifications" ("RecipientId", "CreatedAt" DESC)`
       - `IX_AuditLogs_UserId_Timestamp` on `"AuditLogs" ("UserId", "Timestamp" DESC)`
       - `IX_Users_Active_LastName_FirstName` on `"Users" ("LastName", "FirstName") WHERE "IsActive" = true AND "IsDeactivated" = false`
  - **Verification:**
    - Add unit tests verifying `DatabaseStartupDdl.StartupDdlSql` contains all 7 new dashboard indexes, and verifying `UserService`, `AuditLogService`, `HierarchyService`, `NotificationService`, and `ReportService` return identical DTO results.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-5-supporting-queries-and-indexes` into `feature/dashboard-performance-optimization`.

---

### Phase 3: STARS Frontend Dashboard Calling-Pattern Optimization (One Branch Per Step)

- [x] **Step 7: Optimize `SystemAdmin_Dashboard` Polling, Activity Logs Mount Delay & Lazy Tab Fetches (FE-1, FE-2, FE-3, FE-4)**
  - **Branch:** `step-6-fe-systemadmin-dashboard-optimization` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`
    - `[NEW] frontend/src/test/DashboardLoadOptimization.test.tsx`
  - **Implementation Details:**
    1. **FE-1 (`fetchAwaitingReview`):** Replace `api.get('/api/Task', { pageNumber: 1, pageSize: 500 })` with two lightweight server-filtered parallel requests: `Promise.allSettled([api.get('/api/Task', { pageNumber: 1, pageSize: 25, status: 2 }), api.get('/api/Task', { pageNumber: 1, pageSize: 25, isOverdue: true })])`, preserving exact `awaitingReviewNotifs` and `overdueNotifs` header notification output.
    2. **FE-2 (Activity Logs Mount & Single Polling):**
       - Fire `fetchActivityLogs(1)` immediately (0ms delay) when `activeTab` switches to `'dashboard'` or `'activity_logs'` with empty search/filter inputs; keep the 400ms debounce only when search/filter criteria change.
       - Remove the duplicate `fetchActivityLogs` call from the 30s master polling interval (L4905) and normalize the dedicated activity log polling interval (L5035) to a single 30s interval so it no longer double-polls every 15s + 30s.
    3. **FE-3 (Lazy Reports Filter Options & One-Time Role Fetch):**
       - Change `useEffect(() => { fetchBackendRoles(); }, [activeTab])` to run once on mount (`[]`).
       - Move `api.get('/api/reports/filter-options')` to load lazily only when `activeTab === 'reports'` (and only once per session via a ref guard).
    4. **FE-4 (Skip Redundant `/api/Auth/me` on Mount):**
       - Check if `firstName`, `lastName`, and `email` are already present in `localStorage` (populated by login's enriched `AuthResponseDTO`); only call `api.get('/api/Auth/me')` if missing.
  - **Verification:**
    - Add unit/regression tests in `frontend/src/test/DashboardLoadOptimization.test.tsx` verifying the optimized `SystemAdmin_Dashboard` fetch patterns (server-filtered `status=2`/`isOverdue=true`, single `/api/Role` mount call, lazy `/api/reports/filter-options`, and no duplicate activity log timers).
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
    - Commit and merge `step-6-fe-systemadmin-dashboard-optimization` into `feature/dashboard-performance-optimization`.

- [x] **Step 8: Optimize `OpAdmin_Dashboard`, `OpEmployee_Dashboard` & `BiomarkerDashboard` Mount Fetches (FE-1, FE-4, FE-5)**
  - **Branch:** `step-7-fe-opadmin-opemployee-biomarker-optimization` (from `feature/dashboard-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
    - `[MODIFY] frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`
    - `[MODIFY] frontend/src/Pages/EmergingTechAI/BiomarkerDashboard.tsx`
    - `[MODIFY] frontend/src/test/DashboardLoadOptimization.test.tsx`
  - **Implementation Details:**
    1. **FE-1 (`OpAdmin_Dashboard.fetchAwaitingReview`):** Replace `api.get('/api/Task', { pageNumber: 1, pageSize: 100 })` with targeted parallel server-filtered calls (`status: 2, pageSize: 25` and `isOverdue: true, pageSize: 25`), preserving coordinator scoping and `allTasks` state merging.
    2. **FE-4 (`OpAdmin_Dashboard` & `OpEmployee_Dashboard`):**
       - Skip the mount `api.get('/api/Auth/me')` when `firstName`, `lastName`, and `email` are already present in `localStorage` from login (still hydrating state immediately from `localStorage` and setting `loadingUser = false`).
       - In `OpEmployee_Dashboard`, remove the eager `fetchActivityLogs(1)` on initial mount (L2558) since `useEffect` on L2563 already fetches it when the user opens `activeTab === 'activity_logs'`.
    3. **FE-5 (`BiomarkerDashboard`):**
       - Consolidate the 3 dropdown fetches (`/api/Department`, `/api/Team`, `/api/User`) into `Promise.allSettled` with a simple 2-minute module-level cache so tab-switching back to Biomarker Dashboard renders filter dropdowns instantly with 0 redundant HTTP calls.
  - **Verification:**
    - Extend `frontend/src/test/DashboardLoadOptimization.test.tsx` to cover `OpAdmin_Dashboard`, `OpEmployee_Dashboard`, and `BiomarkerDashboard` optimizations.
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
    - Commit and merge `step-7-fe-opadmin-opemployee-biomarker-optimization` into `feature/dashboard-performance-optimization`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification

- [x] **Step 9: Full Regression Test Suites & Release Builds (Backend + Frontend)**
  - **Branch:** `step-8-regression-security-and-perf-verification` (from `feature/dashboard-performance-optimization`)
  - **Actions:**
    1. Run full backend test suite & Release build:
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors)
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures)
    2. Run full frontend test suite & Vite production build:
       - `npm --prefix frontend test` (100% pass, 0 failures)
       - `npm --prefix frontend run build` (0 errors)

- [x] **Step 10: Security Audit Verification (`scripts/generate-security-audit-pdf.mjs`)**
  - **Actions:**
    1. Execute `node scripts/generate-security-audit-pdf.mjs`.
    2. Verify all **21/21 security domains** remain `COMPLIANT / VERIFIED` with **0 vulnerabilities** (confirming RBAC scoping, BOLA protections, rate limiting, and session revocation remain intact).

- [x] **Step 11: Performance Benchmarks & Before-vs-After Dashboard Speed Verification (`scripts/perf-test-runner.mjs`)**
  - **Actions:**
    1. Execute `node scripts/perf-test-runner.mjs` and compare results against `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Test_Report.pdf`.
    2. Execute a targeted before-vs-after dashboard latency, DB round-trip, and frontend mount HTTP-call benchmark comparing:
       - `GET /api/Dashboard/metrics` (before: 2 full-table tracked queries w/ Cartesian includes → after: 1 lean `AsNoTracking` projection)
       - `GET /api/Task?pageSize=100` (before: 5-include Cartesian `Assignments × Attachments` → after: lean counts + SQL projection)
       - `GET /api/analytics/biomarkers/latest` (before: 8 sequential queries → after: 2–3 queries)
       - `GET /api/integration/foms/dashboard-summary` & `GET /api/dms-integration/deliveries` (before: blocking 10–25s external HTTP on every call → after: cached 60s cooldown + 4s bounded timeout)
       - Frontend mount HTTP request count & payload size on `SystemAdmin_Dashboard`, `OpAdmin_Dashboard`, `OpEmployee_Dashboard`, and `BiomarkerDashboard`
    3. **Verification Success Criterion:** Dashboard endpoints and frontend mount flows are demonstrably faster with fewer HTTP/DB round-trips and lower payload/memory overhead than baseline, with **0 regressions** across all benchmarked endpoints and **0 HTTP 500 errors**.
    4. Merge `step-8-regression-security-and-perf-verification` into `feature/dashboard-performance-optimization`.

---

### Phase 5: Plan Archival, Comprehensive Report & Gated Production Push

- [x] **Step 12: Archive Plan & Generate Comprehensive Report**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan.
    2. Archive this plan to `docs/archive/plans/dashboard-performance-optimization.md`.
    3. Create comprehensive report at `docs/reports/DASHBOARD_PERFORMANCE_OPTIMIZATION_REPORT.md` documenting:
       - Executive summary & full-stack root cause analysis (`BE-1` – `BE-6` + `FE-1` – `FE-5`).
       - Complete list of all created and modified files (backend & frontend).
       - Full backend & frontend regression test and production build results.
       - Security audit verification results (21/21 domains).
       - Before vs. after performance benchmark & dashboard latency/HTTP-call comparison.

- [x] **Step 13: Gated Production Push & Backup Verification**
  - **Actions (ONLY after all verifications succeed and user gives explicit confirmation):**
    1. Confirm `backup/refactoring-bug-fix-before-dashboard-optimization` exists and is pushed to `origin`.
    2. Merge `feature/dashboard-performance-optimization` into `refactoring/bug-fix`.
    3. Push `refactoring/bug-fix` to `origin/refactoring/bug-fix` and push `feature/dashboard-performance-optimization` to `origin`.
