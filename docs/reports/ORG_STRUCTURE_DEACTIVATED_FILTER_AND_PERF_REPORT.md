# Completion Report: Deactivated Departments & Job Positions Filter, Reactivation Lifecycle & Query Performance

> **Feature Branch:** `feature/org-structure-deactivated-filter-and-perf`  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-org-structure-deactivated-filter-and-perf`  
> **Step Branches:** `step-1-backend-org-inactive-filter-activate-and-perf`, `step-2-frontend-org-deactivated-filters-and-targeted-refresh`, `step-3-org-structure-regression-edge-and-perf-verification`  
> **Archived Plan:** [ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_PLAN.md](../archived_implementation_plans/ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_PLAN.md)  
> **Date:** 2026-12-09  

---

## 1. Executive Summary

Deactivated Departments and Job Positions used to disappear from the UI. The backend list endpoints hard-filtered `IsActive == true`, so the **Inactive** KPI and the **Show Deactivated (0)** button always read zero, and the Departments **Inactive** filter was always empty. There was also no way to restore a deactivated record.

This work:
- adds an opt-in `includeInactive` filter (default `false`, so existing callers are unchanged);
- adds Manager-only `PATCH …/{id}/activate` endpoints;
- rebuilds the Organizational Structure and Role Management screens around clean **Active / Deactivated** views with **Reactivate** actions;
- removes avoidable EF Core and network overhead.

No new NuGet or npm packages were added.

---

## 2. Root Causes & Fixes

### RC-1: Hardcoded `IsActive` filter hid every deactivated record (backend)
- **Fix:** `GET /api/Department` and `GET /api/job-positions` accept `[FromQuery] bool includeInactive = false`, following the `TeamController` convention. When it is `true`, active records sort first and then by name. `JobPositionService.GetByDepartmentAsync` gained the same flag.
- **Compatibility:** Dropdown and non-admin callers omit the flag, so they still receive active-only data (EC-1).

### RC-2: Query overhead (backend performance)
- Removed `.Include()` calls that EF Core ignores under `.Select()` projections.
- `GetByIdAsync` (both services) now projects straight to the DTO. User and position counts are SQL `COUNT` subqueries, and no collections are loaded into memory.
- `DeleteAsync` (both services) replaced `.Include(Users)` plus an in-memory `.Any()` with `_db.Users.AnyAsync(...)`, which runs as SQL `EXISTS`.
- Controllers forward `CancellationToken` to every EF Core async call on the list, get, delete and activate paths.
- Migration `AddOrgStructureActiveStatusIndexes` adds three B-tree indexes: `Departments(IsActive, Name)`, `JobPositions(IsActive, Name)` and `JobPositions(DepartmentId, IsActive, Name)`. The last one replaces the single-column `JobPositions(DepartmentId)` foreign-key index.

### RC-3: No reactivation path (fullstack lifecycle)
- **Backend:** Added `PATCH /api/Department/{id}/activate` and `PATCH /api/job-positions/{id}/activate`, both restricted to `ManagerOnly`. They return `404` when the record is missing, `400` when a business rule is broken and `200` on success. Reactivation is refused when:
  - the record is already active;
  - an active record already uses the same name (case-insensitive; for positions, within the same department);
  - for a position, its parent department is inactive.
  
  Department reactivation writes an `AuditActionType.Update` audit entry.
- **Frontend:** Inactive rows now show **Reactivate** in place of Edit and Deactivate. The API rejects those two actions on inactive records with `404` and `400`.

### RC-4: Frontend alignment and request waterfall
- **`OrgStructureTab.tsx`**
  - **Data loading:**
    - The Manager view requests `?pageNumber=1&pageSize=100&includeInactive=true`. Previously, `/api/Department` was cut off at the default page size of 10.
    - The Coordinator org chart stays active-only.
  - **Job Positions tab:**
    - Uses an explicit `statusFilter: 'active' | 'deactivated'` (default `active`) in place of the old mixed list.
    - The toggle (`positions-show-deactivated-btn`) reads **Show Deactivated (n)** or **Show Active (n)**.
    - The Departments KPI counts active departments only.
    - The department filter lists every department while deactivated positions are shown.
  - **Departments tab:**
    - The status filter shows counts: All / Active / Deactivated.
    - When an inactive department is selected, its header shows only **Roster** and **Reactivate**.
    - The Active Departments card shows how many are deactivated.
    - Total Positions counts active positions only.
  - **Org Chart:** Total Positions counts active positions only.
  - **Targeted refresh:** a department or position mutation re-fetches only its own list (1 request) instead of `fetchAll()` (4 requests). A department rename also refreshes positions, because each position shows its department's name. The Assign, Transfer and Hierarchy flows still call `fetchAll()`.
  - **Coordinator scoping bug fix:** the scoping code read `departmentId` / `jobPositionId` fields that do not exist on the department/position DTOs (the API returns `id`), so the Coordinator view threw an error and fell into the catch branch. It now reads `id`.
- **`RoleManagementTab.tsx`**
  - Loads inactive records.
  - The Activate actions call the new `PATCH` endpoints, replacing the placeholder message *"Activation requires backend support."*
  - The position toggle switches between Active and Deactivated, with Active as the default.
  - Create Team, Edit and Delete are hidden on inactive records.
  - The duplicate-name checks ignore inactive rows, matching the API (EC-8).
  - The team form's department select lists active departments only.

---

## 3. Files Created / Modified

| Step | File | Change |
| :--- | :--- | :--- |
| 1 | `backend/Controllers/DepartmentController.cs` | `includeInactive` and `CancellationToken` on `GetAll`; `PATCH {id}/activate` |
| 1 | `backend/Controllers/JobPositionController.cs` | Same as above |
| 1 | `backend/Modules/OrganizationalStructure/IDepartmentService.cs`, `DepartmentService.cs` | Filter, projections, `AnyAsync`, `ActivateAsync`, cancellation |
| 1 | `backend/Modules/OrganizationalStructure/IJobPositionService.cs`, `JobPositionService.cs` | Filter, projections, `AnyAsync`, `ActivateAsync`, cancellation |
| 1 | `backend/Data/AppDbContext.cs`, `backend/Migrations/*AddOrgStructureActiveStatusIndexes*`, `AppDbContextModelSnapshot.cs` | Composite indexes |
| 2 | `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx` | Filters, reactivation, KPI counts, targeted refresh, coordinator scoping fix |
| 2 | `frontend/src/Pages/SystemAdmin_Dashboard/RoleManagementTab/RoleManagementTab.tsx` | Inactive loading, activation wiring, toggle, action gating, validation |
| 3 | `backend/Tests/OrganizationalStructure/DepartmentAndJobPositionServiceTests.cs` (new) | 19 service/controller tests and 1 benchmark |
| 3 | `frontend/src/test/OrgStructureDeactivatedFilter.test.tsx` (new) | 9 component tests |
| 4 | `docs/archived_implementation_plans/ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_PLAN.md`, this report | Archive and report |

---

## 4. Test Results

| Suite | Command | Result |
| :--- | :--- | :--- |
| Backend, new class | `dotnet test … --filter DepartmentAndJobPositionServiceTests` | **19 / 19 passed** |
| Backend, full | `dotnet test backend/Tests/Backend.Tests.csproj` | **2011 / 2011 passed** |
| Frontend, new file | `npx vitest run src/test/OrgStructureDeactivatedFilter.test.tsx` | **9 / 9 passed** |
| Frontend, existing org test | `npx vitest run src/test/OrgStructureNavigation.test.tsx` | **7 / 7 passed** |
| Frontend, full | `npx vitest run` | **85 files, 904 / 904 passed** |
| TypeScript | `npx tsc --noEmit` | 231 errors before and after; all pre-existing, none added |
| Production build | `npm run build` | Succeeded |

**Escalation note:** One failure occurred, which is under the 3-strike limit. In the first full backend run, the latency benchmark measured 191 ms / 141 ms for the list queries against a 100 ms limit. The cause was CPU contention with the other test classes running in parallel; the same test passed when run alone. The benchmark was moved into its own xUnit collection with `DisableParallelization = true`, the 100 ms threshold was kept, and the next full run passed.

---

## 5. Edge-Case Coverage

| # | Edge Case | Verified By |
| :--- | :--- | :--- |
| EC-1 | Callers without `includeInactive` get active records only | `DepartmentGetAll_Default_ExcludesInactiveDepartments`, `PositionGetAll_DefaultExcludesInactive_IncludeInactiveReturnsBoth` |
| EC-2 | Job Positions defaults to Active, shows accurate KPIs, toggles to Deactivated only | `Job Positions tab defaults to active positions and toggles to deactivated only` |
| EC-3 | Departments Inactive filter shows a Reactivate action and hides Edit / Assign / Deactivate | `Departments tab Inactive filter lists deactivated departments with a Reactivate action` |
| EC-4 | Deactivation blocked while active users exist | `DepartmentDelete_WithActiveUser_IsBlocked`, `PositionDelete_BlocksActiveUsers_…` |
| EC-5 | Deactivation allowed when only deactivated users remain; record appears under includeInactive | `DepartmentDelete_WithOnlyDeactivatedUsers_Succeeds_AndAppearsUnderIncludeInactive` |
| EC-6 | Department reactivation is audited and the record becomes active again | `DepartmentActivate_RestoresInactiveDepartment_AndWritesAuditLog`, frontend `reactivating a department…` |
| EC-7 | Position reactivation blocked while its parent department is inactive; the error is shown in a toast | `PositionActivate_InactiveParentDepartment_IsBlocked`, frontend `surfaces the backend error…` |
| EC-8 | Active name conflict (case-insensitive) blocks reactivation | `DepartmentActivate_ActiveNameConflict_CaseInsensitive_IsBlocked`, `PositionActivate_ActiveNameConflictInSameDepartment_…` |
| EC-9 | No cut-off at the default page size of 10 | `Manager view requests inactive departments and positions with pageSize=100` |
| EC-10 | Coordinator org chart stays active-only | `Coordinator org chart stays active-only` |

The tests also cover:
- `PATCH` activate status mapping, 200 / 400 / 404 (`*Controller_Activate_Returns200_400_404`);
- `GetByIdAsync` projected counts;
- a single targeted refresh after reactivation, with no `/api/user` or `/api/Team` calls.

---

## 6. Performance Results

**Benchmark** (`OrgStructureQueryBenchmarkTests`, EF Core InMemory provider):
- Seed data: 500 departments (20% inactive), 1,000 positions (25% inactive) and 2,000 users.
- Each figure is the best of 3 runs after one warm-up run.

| Query | Latency | Threshold |
| :--- | ---: | ---: |
| `DepartmentService.GetAllAsync(1, 100, includeInactive: true)` | 53.5 ms | < 100 ms |
| `JobPositionService.GetAllAsync(1, 100, includeInactive: true)` | 37.8 ms | < 100 ms |
| `DepartmentService.DeleteAsync`, EXISTS check | 1.9 ms | < 100 ms |
| `JobPositionService.DeleteAsync`, EXISTS check | 2.6 ms | < 100 ms |

The InMemory provider confirms correctness and catches gross regressions, such as accidentally loading whole collections into memory again. It does not model PostgreSQL query plans. On PostgreSQL, the composite indexes let one B-tree scan handle both the `IsActive` / `DepartmentId` filter and `ORDER BY Name`, with no separate sort step.

**Network:** every department or position create, edit, deactivate or reactivate in `OrgStructureTab` now sends **1 request instead of 4**, a 75% reduction. A department rename sends 2.
