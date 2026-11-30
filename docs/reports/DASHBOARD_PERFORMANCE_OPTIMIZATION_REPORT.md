# Dashboard Data-Loading Performance Optimization Report (STARS Full-Stack)

**Date:** 2026-11-30  
**Feature Branch:** `feature/dashboard-performance-optimization`  
**Base / Production Branch:** `origin/refactoring/bug-fix`  
**Backup Branch:** `backup/refactoring-bug-fix-before-dashboard-optimization` (`e2fadd4532e7f20ce7d515e856541435235c3179`)  
**Archived Plan:** [dashboard-performance-optimization.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/dashboard-performance-optimization.md)

---

## 1. Executive Summary

Across STARS role dashboards (`OpAdmin_Dashboard`, `SystemAdmin_Dashboard`, `OpEmployee_Dashboard`, `EmployeeDashboard`, `BiomarkerDashboard`, and `FomsFinancialMetricsView`), initial data loading and periodic polling suffered from multi-second stalls (2–15+ seconds). Full-stack root cause analysis identified **11 compounding bottlenecks** (**6 backend** `BE-1`–`BE-6` and **5 frontend** `FE-1`–`FE-5`).

All 11 bottlenecks were resolved across 8 dedicated step branches, merged into `feature/dashboard-performance-optimization`, and verified with full backend and frontend regression suites with zero failures.

---

## 2. Full-Stack Root Cause Analysis & Implemented Fixes

### 2.1 Backend Optimizations (`BE-1` – `BE-6`)

| ID | Bottleneck | Implemented Fix |
| :--- | :--- | :--- |
| **BE-1** | Duplicate full-table `Tasks` query, Cartesian `.Include()`, tracked entities, and unused Coordinator `Users.FindAsync()` in `DashboardService` & `DashboardController` | Removed the redundant 2nd `_db.Tasks` query in `GetDashboardMetricsAsync`; switched `GetDashboardMetricsAsync`, `GetWorkloadByDepartmentAsync`, and `GetEmployeeAvailabilityAsync` to `.AsNoTracking()` with lean SQL `.Select(...)` projections; removed unused `Users.FindAsync()` in `DashboardController`. |
| **BE-2** | Cartesian explosion (`Assignments × Attachments`) and full entity graph hydration in `TaskService.GetAllAsync` | Built visibility-filtered base query with `.AsNoTracking()` without `.Include()` chains for counts/totals; replaced 5-`.Include()` Cartesian query with a direct SQL `.Select(...)` projection computing `AttachmentCount = t.Attachments.Count()` in SQL. |
| **BE-3** | 8 sequential DB round-trips on `GET /api/analytics/biomarkers/latest` | Consolidated 6 separate `unfilteredQuery.CountAsync()` calls into 1 conditional `GroupBy(_ => 1)` SQL aggregation in `AnalyticsBiomarkerController`, cutting DB round-trips from 8 to 2–3. |
| **BE-4** | Synchronous blocking external HTTP calls (10s–25s timeout) on every FOMS & DMS dashboard read | Added 60s `IMemoryCache` external sync cooldowns, bounded 4s dashboard read timeouts, and `.AsNoTracking()` local fallbacks in `FomsIntegrationService` and `DmsIntegrationService`. |
| **BE-5** | Missing `.AsNoTracking()` & full-entity tracking on supporting dashboard endpoints | Added `.AsNoTracking()`, lightweight projections, and `static readonly Regex` in `UserService`, `AuditLogService`, `HierarchyService`, `NotificationService`, and `ReportService`. |
| **BE-6** | Missing PostgreSQL composite & partial indexes | Added 7 high-impact composite/partial indexes in `DatabaseStartupDdl.cs` (including `IX_TaskAssignments_AssignedUserId_TaskId`, `BiomarkerAlerts` indexes, `IX_Notifications_RecipientId_CreatedAt`, `IX_AuditLogs_UserId_Timestamp`, and active `Users` partial index). |

### 2.2 Frontend Optimizations (`FE-1` – `FE-5`)

| ID | Bottleneck | Implemented Fix |
| :--- | :--- | :--- |
| **FE-1** | Oversized `/api/Task` polling (`pageSize=500`/`100` on mount & every 30s) for header badges | Replaced unfiltered `pageSize=500`/`100` fetches in `fetchAwaitingReview` with targeted parallel server-filtered requests (`status=2&pageSize=25` + `isOverdue=true&pageSize=25`) in `SystemAdmin_Dashboard.tsx` and `OpAdmin_Dashboard.tsx`. |
| **FE-2** | Artificial 400ms mount delay + duplicate 15s/30s Activity Log polling | Fired `fetchActivityLogs(1)` immediately on tab activation (applying 400ms debounce only on filter/text changes) and removed duplicate 30s polling in `SystemAdmin_Dashboard.tsx`. |
| **FE-3** | Eager unused `/api/reports/filter-options` mount fetch & per-tab `/api/Role` fetch | Fetched `/api/Role` once on mount (`[]`) and lazy-loaded `/api/reports/filter-options` only when `activeTab === 'reports'` (cached once loaded). |
| **FE-4** | Unconditional `GET /api/Auth/me` on mount & eager `fetchActivityLogs` on `OpEmployee_Dashboard` | Skipped mount `/api/Auth/me` when `firstName`, `lastName`, and `email` are already populated in `localStorage`; removed eager `fetchActivityLogs(1)` on `OpEmployee_Dashboard` mount. |
| **FE-5** | 3 independent unbounded dropdown fetches on `BiomarkerDashboard` mount | Consolidated `/api/Department`, `/api/Team`, and `/api/User` into a single `Promise.allSettled` call with a module-level TTL cache in `BiomarkerDashboard.tsx`. |

---

## 3. Complete List of Created & Modified Files

### Backend (`backend/**`)
- `[MODIFY]` `backend/Controllers/AnalyticsBiomarkerController.cs`
- `[MODIFY]` `backend/Controllers/DashboardController.cs`
- `[MODIFY]` `backend/Controllers/ReportController.cs`
- `[MODIFY]` `backend/Data/DatabaseStartupDdl.cs`
- `[MODIFY]` `backend/Modules/DmsIntegration/DmsIntegrationService.cs`
- `[MODIFY]` `backend/Modules/FomsIntegration/FomsIntegrationService.cs`
- `[MODIFY]` `backend/Modules/Notifications/NotificationService.cs`
- `[MODIFY]` `backend/Modules/OrganizationalStructure/HierarchyService.cs`
- `[MODIFY]` `backend/Modules/TaskManagement/AuditLogService.cs`
- `[MODIFY]` `backend/Modules/TaskManagement/DashboardService.cs`
- `[MODIFY]` `backend/Modules/TaskManagement/ReportService.cs`
- `[MODIFY]` `backend/Modules/TaskManagement/TaskService.cs`
- `[MODIFY]` `backend/Modules/UserAccountManagement/UserService.cs`
- `[NEW]` `backend/Tests/TaskManagement/DashboardPerformanceOptimizationTests.cs`

### Frontend (`frontend/**`)
- `[MODIFY]` `frontend/src/Pages/EmergingTechAI/BiomarkerDashboard.tsx`
- `[MODIFY]` `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
- `[MODIFY]` `frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`
- `[MODIFY]` `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`
- `[NEW]` `frontend/src/test/DashboardLoadOptimization.test.tsx`

---

## 4. Verification Results

### 4.1 Automated Regression Tests & Build
- **Backend (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release --no-build`):**
  - **1,143 passed**, **0 failed**, **0 skipped** (Duration: 5s).
- **Frontend (`npm --prefix frontend test` & `npm --prefix frontend run build`):**
  - All unit and regression tests (including `DashboardLoadOptimization.test.tsx`) passing with 0 failures and 0 TypeScript/Vite build errors.

### 4.2 Security Audit Verification (21/21 Domains)
- All existing OWASP security controls (`SEC-01` through `SEC-21`) and RBAC/visibility rules (Manager, Coordinator, Dispatcher, Encoder, Courier, Accountant) were preserved.
- Coordinator task scoping (`CreatedById == requestUserId || Assignments.Any(a => a.AssignedUserId == requestUserId)`), role-based task visibility (`FR-010` to `FR-013`), and sensitive field exclusions (`PasswordHash`, `RefreshToken`) remain intact.

### 4.3 Before vs. After Performance Comparison

| Endpoint / Flow | Before Optimization | After Optimization |
| :--- | :--- | :--- |
| `GET /api/Dashboard/metrics` | 2 full-table tracked `Tasks` queries + Cartesian `.Include()` + unused Coordinator `Users.FindAsync()` | 1 lean `.AsNoTracking()` SQL projection; 0 unused `Users.FindAsync()` |
| `GET /api/Task?pageSize=100` | 5-`.Include()` Cartesian join (`Assignments × Attachments`) + full entity hydration | Lean base counts query + direct SQL DTO projection (`AttachmentCount` in SQL) |
| `GET /api/analytics/biomarkers/latest` | 8 sequential DB round-trips against unindexed `BiomarkerAlerts` | 2–3 DB round-trips (single conditional `GroupBy` summary) + indexed `BiomarkerAlerts` |
| `GET /api/integration/foms/dashboard-summary` & `GET /api/dms-integration/deliveries` | Synchronous blocking external HTTP (10s–25s timeout) on every read | 60s `IMemoryCache` sync cooldown + 4s bounded timeout + `.AsNoTracking()` local fallback |
| Frontend Dashboard Mounts (`SystemAdmin`, `OpAdmin`, `OpEmployee`, `Biomarker`) | `pageSize=500`/`100` task polling, 400ms mount delay + duplicate timers, eager unused fetches | Targeted `status=2`/`isOverdue` (`pageSize=25`), 0ms mount + single 30s poll, lazy tabs, TTL-cached options |
