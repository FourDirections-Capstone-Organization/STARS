# Implementation Plan: Deactivated Departments & Job Positions Filter Fix, Reactivation Lifecycle & Query Performance Optimization

**Status:** IN PROGRESS (Phases 0–2 complete)  
**Problem Statement:**  
In STARS Organizational Structure (`OrgStructureTab`) and Role Management (`RoleManagementTab`), deactivating a **Department** or **Job Position** causes the record to disappear completely from the UI:
1. In **Job Positions** (`OrgStructureTab` → `Job Positions`), the **Inactive** KPI card and **Show Deactivated (0)** button always display `0`, and clicking the button shows `"No positions found."` even when deactivated job positions exist. Furthermore, the toggle button currently only switches between *"All"* and *"Deactivated"* instead of acting as a clean **Active / Deactivated** list filter.
2. In **Departments** (`OrgStructureTab` → `Departments` and `RoleManagementTab` → `Departments`), selecting **Inactive** in the status filter never displays deactivated department records because the backend omits all `IsActive == false` rows.
3. Both backend services (`DepartmentService.cs` and `JobPositionService.cs`) also exhibit avoidable EF Core query overhead (redundant `.Include()` on `.Select()` projections, full entity collection hydration for scalar counts and existence checks, missing composite B-tree indexes, and missing `CancellationToken` propagation), while `OrgStructureTab.tsx` triggers a 4-endpoint `fetchAll()` waterfall on every single department or position mutation.

**Target Architecture:**  
- **Backwards-Compatible Backend Filtering & Lifecycle:** Add optional `[FromQuery] bool includeInactive = false` to `GET /api/Department` and `GET /api/job-positions` (matching `TeamController`'s existing convention) so existing dropdowns and non-admin callers keep receiving active-only records with zero breaking changes, while Manager management screens opt in via `includeInactive=true`. Add Manager-only `PATCH /api/Department/{id}/activate` and `PATCH /api/job-positions/{id}/activate` endpoints (matching `UserController`'s `[HttpPatch("{id:guid}/activate")]` convention) so deactivated records can be cleanly restored with full validation and audit logging.
- **Performance-Optimal EF Core & PostgreSQL Data Access:** Strip ignored `.Include()` calls from `.Select()` projections, replace full-collection hydration in `GetByIdAsync` with direct SQL `.Select()` projections, replace in-memory `Users.Any(...)` in `DeleteAsync` with SQL `AnyAsync()` (`SELECT EXISTS(...)`), propagate `CancellationToken` end-to-end, and add PostgreSQL composite B-tree indexes `(IsActive, Name)` on `Departments` and `(IsActive, Name)` + `(DepartmentId, IsActive, Name)` on `JobPositions`.
- **Connected, Race-Free Fullstack UI:** Align `OrgStructureTab.tsx` (`DepartmentsView`, `PositionsView`, `OrgChartView`) and `RoleManagementTab.tsx` to request `includeInactive=true&pageSize=100`, convert the Job Positions filter into an explicit **Active / Deactivated** filter toggle with accurate counts, expose deactivated Departments cleanly in the Departments list, wire **Reactivate** actions on inactive rows, and replace 4-call `fetchAll()` reloads with targeted single-endpoint refreshes (`refreshDepartments` / `refreshPositions`) on Department/Position mutations.

**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero new NuGet or npm packages.**

---

### Repository & Branch Mapping

> [!NOTE]
> Per repository branching rules, **all backup, feature, and step branches for this work will branch directly from `origin/main`**.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-org-structure-deactivated-filter-and-perf` | `feature/org-structure-deactivated-filter-and-perf` | `step-1-backend-org-inactive-filter-activate-and-perf`, `step-2-frontend-org-deactivated-filters-and-targeted-refresh`, `step-3-org-structure-regression-edge-and-perf-verification` |

---

## 1. Root Cause Analysis (Fullstack Audit)

A fullstack audit across `DepartmentController.cs`, `DepartmentService.cs`, `IDepartmentService.cs`, `JobPositionController.cs`, `JobPositionService.cs`, `IJobPositionService.cs`, `AppDbContext.cs`, `OrgStructureTab.tsx`, and `RoleManagementTab.tsx` identified **4 interacting root causes**:

### RC-1 (CRITICAL — Backend): Hardcoded `.Where(...IsActive)` Blocks All Deactivated Records
- **Where:** `backend/Modules/OrganizationalStructure/DepartmentService.cs` (L33–34), `backend/Modules/OrganizationalStructure/JobPositionService.cs` (L22–23, L61–62), `backend/Controllers/DepartmentController.cs` (L23–30), `backend/Controllers/JobPositionController.cs` (L21–35).
- **What Happens:**
  - `DepartmentService.GetAllAsync` hardcodes `.Where(d => d.IsActive)` with no `includeInactive` parameter.
  - `JobPositionService.GetAllAsync` and `JobPositionService.GetByDepartmentAsync` hardcode `.Where(jp => jp.IsActive)` with no `includeInactive` parameter.
  - When a Manager soft-deletes a Department or Job Position (`IsActive = false`), subsequent `GET` requests exclude it completely. The UI therefore receives `0` inactive records, causing both **Job Positions** (`Show Deactivated (0)`) and **Departments** (`Status: Inactive`) to appear permanently empty.

### RC-2 (HIGH — Backend Performance): Redundant `.Include()`, Full-Collection Hydration, Missing Composite Indexes & Missing `CancellationToken`
- **Where:** `DepartmentService.cs` (L33–54, L67–89, L187–222), `JobPositionService.cs` (L22–43, L61–82, L95–117, L215–239), `AppDbContext.cs` (L54–85).
- **What Happens:**
  - **Ignored `.Include()` on projections:** `GetAllAsync` and `GetByDepartmentAsync` chain `.Include(d => d.Users).Include(d => d.JobPositions)` (and `.Include(jp => jp.Department).Include(jp => jp.Users)`) before `.Select(...)`, which EF Core ignores during projection translation while adding unnecessary expression-tree overhead.
  - **O(N) entity hydration for scalar checks:**
    - `GetByIdAsync` in both services eager-loads entire `Users` and `JobPositions` collections into memory just to call `.Count(...)` in C#.
    - `DeleteAsync` in both services eager-loads the entire `Users` collection (`.Include(d => d.Users)` / `.Include(jp => jp.Users)`) just to execute `.Any(u => u.IsActive && !u.IsDeactivated)` in C# instead of a short-circuiting SQL `EXISTS` query.
  - **Unindexed filter + sort:** `Departments` has no index on `(IsActive, Name)` and `JobPositions` has no index on `(IsActive, Name)` or `(DepartmentId, IsActive, Name)`, causing full table scans and explicit sorts in PostgreSQL.
  - **No `CancellationToken` propagation:** Neither controller nor service forwards `CancellationToken` to EF Core async operations.

### RC-3 (HIGH — Fullstack Lifecycle Gap): No Backend Reactivation Endpoint & Mismatched Actions on Inactive Rows
- **Where:** `DepartmentController.cs`, `JobPositionController.cs`, `OrgStructureTab.tsx` (L1884–1897, L2215–2219), `RoleManagementTab.tsx` (L1133–1135, L1265–1267).
- **What Happens:**
  - `RoleManagementTab.tsx` already has an Activate confirmation flow that fails with `"Activation requires backend support."`.
  - In `OrgStructureTab.tsx`, inactive Departments and Job Positions would still render **Edit** (which returns `404` because `UpdateAsync` filters `&& IsActive`) and **Deactivate** (which returns `400` because it is already inactive) instead of a clean **Reactivate** action.

### RC-4 (HIGH — Frontend Alignment & Network Waterfall): Missing `includeInactive=true`, Pagination Truncation, Mixed Active/Inactive List & 4-Endpoint Reloads
- **Where:** `OrgStructureTab.tsx` (L617, L1766–1811, L2086–2220, L2688–2705), `RoleManagementTab.tsx` (L654, L688).
- **What Happens:**
  - `OrgStructureTab.tsx` calls `api.get('/api/Department')` without `pageSize=100` (silently truncating at default `pageSize=10`!) and without `includeInactive=true`.
  - `PositionsView` uses `if (showDeactivatedOnly && p.isActive) return false;` — meaning once inactive rows are returned, the default view (`showDeactivatedOnly === false`) would mix active and deactivated positions together instead of cleanly filtering **Active** vs **Deactivated**.
  - `OrgChartView` (`positions.length`) and `PositionsView` (`departments.length`) count raw array lengths instead of active operational items.
  - Every Department or Job Position mutation calls `onRefresh()` → `fetchAll()`, re-fetching **4 endpoints** (`/api/Department`, `/api/job-positions`, `/api/user`, `/api/Team`) instead of just the 1 mutated resource.

---

## 2. Standards & Credible Source Justification for Every Finding, Parameter & Fix

Every backend optimization, index design, HTTP contract, and frontend pattern in this plan is grounded in official authoritative documentation — **zero invented values**:

| Finding / Parameter | Concrete STARS Fix / Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-1: Opt-in `?includeInactive=false` Query Filter** | Add `[FromQuery] bool includeInactive = false` to `GET /api/Department` and `GET /api/job-positions` (mirroring `TeamController.GetAll`). Default `false` preserves 100% backwards compatibility for all existing dropdowns and non-admin callers. | **IETF RFC 9110 (HTTP Semantics)** & existing STARS `TeamController` convention: non-destructive `GET` collection filtering via optional query parameters with safe backwards-compatible defaults prevents breaking existing API consumers. | [IETF RFC 9110 §9.3.1 (GET)](https://datatracker.ietf.org/doc/html/rfc9110#section-9.3.1) |
| **RC-2: Direct `.Select()` Projections Without `.Include()`** | Remove `.Include(...)` from all `.Select(...)` projection queries (`GetAllAsync`, `GetByDepartmentAsync`) and refactor `GetByIdAsync` to project directly into `DepartmentResponseDTO` / `JobPositionResponseDTO` via `.Select(...)`. | **Microsoft Learn (EF Core Efficient Querying)** explicitly states that projecting only needed properties via `.Select()` reduces database I/O and memory, automatically skips change tracking for non-entity DTOs, and ignores preceding `.Include()` calls. | [Microsoft Learn: EF Core Efficient Querying — Project only properties you need](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying#project-only-properties-you-need) |
| **RC-2: SQL `AnyAsync()` vs `.Include()` + In-Memory `Any()`** | Replace `_db.Departments.Include(d => d.Users)` + `department.Users.Any(...)` in `DeleteAsync` (both services) with `await _db.Users.AnyAsync(...)`. | **Microsoft Learn (EF Core Efficient Querying)** recommends `AnyAsync()` for existence checks because it translates directly to SQL `EXISTS`, short-circuiting on the first matching row instead of hydrating full entity collections. | [Microsoft Learn: EF Core Efficient Querying — Existence checks](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying) |
| **RC-2: PostgreSQL Composite B-Tree Indexes** | Add EF Core migration `AddOrgStructureActiveStatusIndexes` creating B-tree indexes: `Departments (IsActive, Name)`, `JobPositions (IsActive, Name)`, and `JobPositions (DepartmentId, IsActive, Name)`. | **PostgreSQL Official Documentation (Multicolumn Indexes & Indexes and `ORDER BY`)** documents that placing equality filter columns (`IsActive` or `DepartmentId, IsActive`) before the `ORDER BY` column (`Name`) allows a single B-tree index scan to satisfy both filtering and sorting without an explicit sort step. | [PostgreSQL Docs: Multicolumn Indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html) · [PostgreSQL Docs: Indexes and ORDER BY](https://www.postgresql.org/docs/current/indexes-ordering.html) |
| **RC-2: Cooperative `CancellationToken` Propagation** | Accept `CancellationToken cancellationToken = default` in `DepartmentController`, `JobPositionController`, `IDepartmentService`, and `IJobPositionService`, forwarding it to all EF Core `*Async` calls. | **Microsoft Learn (ASP.NET Core & EF Core)** recommends binding `CancellationToken` in controller actions and forwarding it to EF Core async methods so aborted client requests cancel pending SQL commands immediately, freeing DB connections and threads. | [Microsoft Learn: Cancellation in Managed Threads](https://learn.microsoft.com/en-us/dotnet/standard/threading/cancellation-in-managed-threads) · [Microsoft Learn: EF Core Asynchronous Programming](https://learn.microsoft.com/en-us/ef/core/miscellaneous/async) |
| **RC-3: `PATCH /{id}/activate` State Transition** | Add `[HttpPatch("{id:guid}/activate")]` (`ManagerOnly`) on `DepartmentController` and `JobPositionController`, matching `UserController.Activate`. | **IETF RFC 5789 (PATCH Method for HTTP)** defines `PATCH` for partial state modifications on an existing resource (such as toggling `IsActive: false -> true`), aligning directly with STARS's existing `PATCH /api/User/{id}/activate` endpoint. | [IETF RFC 5789 (HTTP PATCH)](https://datatracker.ietf.org/doc/html/rfc5789) |
| **RC-4: Targeted Frontend Refresh (Avoid Premature Micro-Optimization)** | Replace 4-endpoint `fetchAll()` calls after Department/Position mutations with targeted `refreshDepartments()` / `refreshPositions()` (1 request instead of 4), keeping list filtering straightforward without unnecessary wrapper complexity. | **React Official Documentation (`useMemo`)** advises focusing optimization on measurable bottlenecks (such as eliminating redundant network waterfalls) rather than over-memoizing trivial small-array renders. | [React Docs: `useMemo` — Should you add `useMemo` everywhere?](https://react.dev/reference/react/useMemo#should-you-add-usememo-everywhere) |

---

## 3. End-to-End Architecture & Performance Summary

### 3.1 Connected Fullstack Request Flow

```mermaid
sequenceDiagram
    participant UI as OrgStructureTab / RoleManagementTab
    participant DeptAPI as DepartmentController (/api/Department)
    participant PosAPI as JobPositionController (/api/job-positions)
    participant DB as PostgreSQL (Indexed Departments & JobPositions)

    Note over UI,DB: Initial Manager Load (Parallel)
    UI->>DeptAPI: GET /api/Department?pageNumber=1&pageSize=100&includeInactive=true
    UI->>PosAPI: GET /api/job-positions?pageNumber=1&pageSize=100&includeInactive=true
    DeptAPI->>DB: Indexed scan (IsActive, Name) + SQL COUNT subqueries (no Include)
    PosAPI->>DB: Indexed scan (IsActive, Name) + SQL COUNT subqueries (no Include)
    DB-->>UI: Active + Deactivated records (IsActive = true/false)

    Note over UI,DB: Client-Side Filter & Mutation Flow
    UI->>UI: Job Positions: Active / Deactivated filter toggle (clean separation)<br/>Departments: All / Active / Deactivated filter
    UI->>PosAPI: DELETE /api/job-positions/{id} (or PATCH /{id}/activate)
    PosAPI->>DB: SQL EXISTS check (AnyAsync) -> Update IsActive -> SaveChangesAsync
    PosAPI-->>UI: 200 OK
    UI->>PosAPI: Targeted refreshPositions() (1 request instead of 4-endpoint fetchAll)
```

### 3.2 Performance Optimization Summary

| Optimization | Before | After | Expected Impact |
| :--- | :--- | :--- | :--- |
| **1. Projection-Only Read Queries** | `.Include(Users).Include(JobPositions)` on `GetAllAsync` / `GetByDepartmentAsync`, and full entity hydration in `GetByIdAsync` | Direct `.Select(...)` DTO projection with zero `.Include()` | Eliminates unnecessary expression overhead and removes `O(N)` entity hydration in `GetByIdAsync` |
| **2. Short-Circuiting `DeleteAsync` Existence Check** | `.Include(Users).FirstOrDefaultAsync(...)` + in-memory `Users.Any(...)` | Entity lookup without `.Include()` + `await _db.Users.AnyAsync(...)` | Translates to SQL `SELECT EXISTS(...)` — `O(1)` short-circuit, zero User row materialization |
| **3. Composite PostgreSQL B-Tree Indexes** | Full table scan + filesort on `Departments` and `JobPositions` | Indexes on `(IsActive, Name)` and `(DepartmentId, IsActive, Name)` | Single index scan satisfies both `WHERE` equality and `ORDER BY Name` |
| **4. `CancellationToken` Propagation** | No cancellation token forwarded to EF Core | `CancellationToken` forwarded from controllers to all EF Core `*Async` calls | Aborted requests immediately cancel in-flight DB commands |
| **5. Targeted Frontend Mutation Refresh** | Every Department/Position create/edit/deactivate calls `fetchAll()` (**4 API requests**, including `/api/user` and `/api/Team`) | Targeted `refreshDepartments()` / `refreshPositions()` (**1 API request**) | **75% fewer network requests** per Department/Position mutation in `OrgStructureTab` |

---

## 4. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and produce a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-org-structure-deactivated-filter-and-perf` directly from `origin/main`.
- [x] **0.3** Create feature branch `feature/org-structure-deactivated-filter-and-perf` directly from `origin/main`.

---

### Phase 1: Backend — `includeInactive` Filtering, Reactivation Endpoints, EF Core Query Optimization & Composite Indexes
**Step Branch:** `step-1-backend-org-inactive-filter-activate-and-perf` (branched from `feature/org-structure-deactivated-filter-and-perf`)

- [x] **1.1 Update `IDepartmentService` & `DepartmentService.cs`**
  - Update `GetAllAsync(int pageNumber = 1, int pageSize = 10, bool includeInactive = false, CancellationToken cancellationToken = default)`:
    - Apply `.Where(d => d.IsActive)` only when `!includeInactive`.
    - Remove ignored `.Include(d => d.Users).Include(d => d.JobPositions)` and use clean `.AsNoTracking()` + direct `.Select(d => new DepartmentResponseDTO { ... })` projection.
    - Order consistently (`OrderByDescending(d => d.IsActive).ThenBy(d => d.Name)` when `includeInactive` is `true`, or `OrderBy(d => d.Name)` when `false`).
  - Optimize `GetByIdAsync(Guid id, CancellationToken cancellationToken = default)`:
    - Replace `.Include(d => d.Users).Include(d => d.JobPositions)` entity hydration with direct `.Select(d => new DepartmentResponseDTO { ... }).FirstOrDefaultAsync(cancellationToken)`.
  - Optimize `DeleteAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default)`:
    - Remove `.Include(d => d.Users)` and replace in-memory `department.Users.Any(...)` with `await _db.Users.AnyAsync(u => u.DepartmentId == id && u.IsActive && !u.IsDeactivated, cancellationToken)`.
  - Add `ActivateAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default)`:
    - Verify Manager role, verify department exists, verify it is currently inactive (`"Department is already active"` if already active), verify no other **active** department has the same case-insensitive name, set `IsActive = true`, `UpdatedAt = DateTime.UtcNow`, save, and write an `AuditActionType.Update` audit log entry.
- [x] **1.2 Update `IJobPositionService` & `JobPositionService.cs`**
  - Update `GetAllAsync(int pageNumber = 1, int pageSize = 10, bool includeInactive = false, CancellationToken cancellationToken = default)` and `GetByDepartmentAsync(Guid departmentId, int pageNumber = 1, int pageSize = 10, bool includeInactive = false, CancellationToken cancellationToken = default)`:
    - Apply `jp.IsActive` filter only when `!includeInactive`.
    - Remove ignored `.Include(jp => jp.Department).Include(jp => jp.Users)` and project directly into `JobPositionResponseDTO`.
  - Optimize `GetByIdAsync(Guid id, CancellationToken cancellationToken = default)` to use direct `.Select(...)` projection without `.Include(...)`.
  - Optimize `DeleteAsync(Guid id, CancellationToken cancellationToken = default)` to replace `.Include(jp => jp.Users)` + in-memory `.Any(...)` with `await _db.Users.AnyAsync(u => u.JobPositionId == id && u.IsActive && !u.IsDeactivated, cancellationToken)`.
  - Add `ActivateAsync(Guid id, CancellationToken cancellationToken = default)`:
    - Verify position exists, verify it is currently inactive, verify its parent department exists and is **active** (`"Cannot activate job position because its parent department is inactive. Activate the department first."`), verify no active position with the same case-insensitive name exists in that department, set `IsActive = true`, `UpdatedAt = DateTime.UtcNow`, and save.
- [x] **1.3 Align `DepartmentController.cs` & `JobPositionController.cs`**
  - Add `[FromQuery] bool includeInactive = false` and `CancellationToken cancellationToken = default` to `DepartmentController.GetAll` and `JobPositionController.GetAll`.
  - Add `[HttpPatch("{id:guid}/activate")]` (`[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`) to both `DepartmentController` and `JobPositionController`, returning `404 NotFound` when missing, `400 BadRequest` on business-rule violation, and `200 OK` on success.
- [x] **1.4 Add Composite Indexes in `AppDbContext.cs` & Generate EF Core Migration**
  - In `AppDbContext.OnModelCreating`:
    - `Department`: `entity.HasIndex(e => new { e.IsActive, e.Name });`
    - `JobPosition`: `entity.HasIndex(e => new { e.IsActive, e.Name });` and `entity.HasIndex(e => new { e.DepartmentId, e.IsActive, e.Name });`
  - Generate migration `AddOrgStructureActiveStatusIndexes` via `dotnet ef migrations add AddOrgStructureActiveStatusIndexes --project backend/Backend.csproj`.
- [x] **1.5 Build, Test & Merge Step 1**
  - Run `dotnet build backend/Backend.csproj` and `dotnet test backend/Tests/Backend.Tests.csproj` to confirm zero build errors and zero regressions; commit and merge `step-1-backend-org-inactive-filter-activate-and-perf` into `feature/org-structure-deactivated-filter-and-perf`.

---

### Phase 2: Frontend — Deactivated Filters, Active/Deactivated Toggle, Reactivation UI & Targeted Refresh
**Step Branch:** `step-2-frontend-org-deactivated-filters-and-targeted-refresh` (branched from `feature/org-structure-deactivated-filter-and-perf`)

- [x] **2.1 Update Data Fetching & Targeted Refresh in `OrgStructureTab.tsx`**
  - In `fetchAll()`:
    - When Manager view (`!isCoordinatorView`), fetch `/api/Department?pageNumber=1&pageSize=100&includeInactive=true` and `/api/job-positions?pageNumber=1&pageSize=100&includeInactive=true`.
    - When Coordinator Org Chart view (`isCoordinatorView`), keep active-only (`/api/Department?pageNumber=1&pageSize=100` and `/api/job-positions?pageNumber=1&pageSize=100`).
  - Add lightweight `refreshDepartments()` and `refreshPositions()` helpers so Department/Position create/edit/deactivate/reactivate actions only re-fetch their own endpoint (1 request instead of 4), while `DepartmentAssignmentModal` / `TransfersView` / `HierarchyMappingView` keep calling `fetchAll()`.
- [x] **2.2 Fix `PositionsView` (Job Positions Tab) in `OrgStructureTab.tsx`**
  - Replace the mixed-list `showDeactivatedOnly` boolean with an explicit **`statusFilter: 'active' | 'deactivated'`** (default `'active'`), so:
    - Active view shows **only active** job positions.
    - Clicking the **Active / Deactivated** filter button (`data-testid="positions-show-deactivated-btn"`) cleanly switches to show **only deactivated** job positions (displaying accurate counts for both Active and Deactivated).
  - Fix the `Departments` KPI card to count active departments (`departments.filter(d => d.isActive).length`).
  - Update row actions:
    - Active position: `View Members`, `Edit`, `Deactivate`.
    - Deactivated position: `View Members`, `Reactivate` (calls `PATCH /api/job-positions/${p.id}/activate` with confirmation modal and surfaces backend error if parent department is inactive).
- [x] **2.3 Fix `DepartmentsView` & `OrgChartView` in `OrgStructureTab.tsx`**
  - In `DepartmentsView`:
    - Ensure the status filter (`All` / `Active` / `Deactivated`) cleanly filters active and deactivated departments, and display an accurate inactive count indicator (e.g., subtext on `Active Departments` card or quick toggle badge showing deactivated count).
    - Update selected department header actions: for inactive departments, hide `Edit` / `Assign` / `Deactivate` and show a **Reactivate** button calling `PATCH /api/Department/${selectedDept.id}/activate` with confirmation modal.
    - In `DepartmentsView` KPI cards, display active operational positions count (`positions.filter(p => p.isActive).length`) so inactive positions don't inflate operational totals.
  - In `OrgChartView`:
    - Count only active positions (`positions.filter(p => p.isActive).length`) in the `Total Positions` KPI card.
- [x] **2.4 Align `RoleManagementTab.tsx` (Connected Fullstack Consistency)**
  - Update `fetchDepartments()` to pass `includeInactive: true` (`{ pageNumber: 1, pageSize: 100, includeInactive: true }`) and `fetchPositions()` to call `/api/job-positions?pageNumber=1&pageSize=100&includeInactive=true`.
  - Wire `confirmToggleDeptStatus` and `confirmTogglePosStatus` activation branches (replacing the `'Activation requires backend support.'` placeholder toast) to `api.patch('/api/Department/${dept.departmentId}/activate')` and `api.patch('/api/job-positions/${pos.jobPositionId}/activate')`.
  - Update `posFilter` button in `RoleManagementTab.tsx` so toggling between Active and Deactivated works cleanly and matches `OrgStructureTab`.
- [x] **2.5 Typecheck, Build & Merge Step 2**
  - Run `npx tsc --noEmit`, `npm run build`, and `npx vitest run src/test/OrgStructureNavigation.test.tsx`; commit and merge `step-2-frontend-org-deactivated-filters-and-targeted-refresh` into `feature/org-structure-deactivated-filter-and-perf`.

---

### Phase 3: Regression, Edge-Case & Performance Verification
**Step Branch:** `step-3-org-structure-regression-edge-and-perf-verification` (branched from `feature/org-structure-deactivated-filter-and-perf`)

- [ ] **3.1 Backend Unit, Edge-Case & Performance Tests (`backend/Tests/OrganizationalStructure/`)**
  - Create `DepartmentAndJobPositionServiceTests.cs` covering:
    - `GetAllAsync` default (`includeInactive = false`) excludes inactive Departments and Job Positions (preserving dropdown backwards compatibility).
    - `GetAllAsync` with `includeInactive = true` returns both active and deactivated Departments and Job Positions (including `GetByDepartmentAsync` with `includeInactive = true`).
    - `DeleteAsync` blocks deactivation when active users exist, succeeds when only deactivated users exist, and rejects already-inactive records.
    - `ActivateAsync` restores inactive Department (with audit log) and inactive Job Position, blocks duplicate active name collisions, and blocks activating a Job Position whose parent Department is inactive.
    - `GetByIdAsync` direct projection returns accurate `UserCount` and `PositionCount` without hydrating entity collections.
    - **Performance Benchmark Test:** Seed 500 Departments / 1,000 Job Positions / 2,000 Users in test DB context and assert `GetAllAsync(includeInactive: true)` and `DeleteAsync` (`AnyAsync` check) complete well within latency thresholds (`< 100 ms` per query) with exact counts.
- [ ] **3.2 Frontend Unit & Component Tests (`frontend/src/test/`)**
  - Create `OrgStructureDeactivatedFilter.test.tsx` covering:
    - Manager `OrgStructureTab` requests `includeInactive=true&pageSize=100` for both Departments and Job Positions; Coordinator view does NOT request `includeInactive=true`.
    - **Job Positions tab:** defaults to Active-only list (hides deactivated rows from Active view), displays accurate `Active` and `Inactive` KPI counts, and toggling the Active/Deactivated filter button displays **only** deactivated records.
    - **Departments tab:** status filter (`All` / `Active` / `Inactive`) displays deactivated departments when `Inactive` is selected, and renders `Reactivate` action instead of `Deactivate` for inactive departments.
    - **Reactivation & Targeted Refresh:** clicking `Reactivate` calls `PATCH /api/Department/{id}/activate` or `PATCH /api/job-positions/{id}/activate` and triggers only 1 targeted refresh request (not `/api/user` or `/api/Team`).
    - **Error edge case:** attempting to reactivate a Job Position whose parent Department is inactive surfaces the backend error toast gracefully.
- [ ] **3.3 Full Regression Suite**
  - Run full backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj`) — verify 0 regressions across all existing modules.
  - Run full frontend test suite (`npm test`), TypeScript check (`npx tsc --noEmit`), and production build (`npm run build`).
  - Commit and merge `step-3-org-structure-regression-edge-and-perf-verification` into `feature/org-structure-deactivated-filter-and-perf`.

---

### Phase 4: Archival, Comprehensive Report & Production PR
- [ ] **4.1** Verify all Phases 0–3 checklist items are complete and checked off.
- [ ] **4.2** Archive this completed plan from `docs/ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_PLAN.md` to `docs/archived_implementation_plans/ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_PLAN.md`.
- [ ] **4.3** Write a comprehensive verification & implementation report to `docs/reports/ORG_STRUCTURE_DEACTIVATED_FILTER_AND_PERF_REPORT.md` documenting all created/modified files, root causes resolved, test results, edge-case coverage, and performance benchmarks.
- [ ] **4.4** Push `feature/org-structure-deactivated-filter-and-perf` and create a Pull Request into `origin/main` using `gh pr create` (with clean engineering language and **zero** AI/Claude attribution).

---

## 5. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| EC-1 | Non-admin / dropdown caller calls `GET /api/Department` or `GET /api/job-positions` without `includeInactive` | Defaults to `includeInactive = false`; returns **only active** records (100% backwards compatible across `SystemAdmin_Dashboard`, `OpAdmin_Dashboard`, `EmployeeDetailPanel`, `AIAssignmentView`, `TaskTemplatesTab`, `BiomarkerDashboard`). |
| EC-2 | Manager opens **Job Positions** tab when deactivated positions exist | Default view shows **Active** positions only; KPI cards show accurate `Total`, `Active`, `Inactive`, and active `Departments` counts; clicking the filter button switches cleanly to **Deactivated** positions only. |
| EC-3 | Manager opens **Departments** tab and filters by **Inactive / Deactivated** | Displays all deactivated departments; selecting one shows `Inactive` badge and a **Reactivate** button (and hides `Edit`, `Assign`, `Deactivate`). |
| EC-4 | Manager deactivates a Department or Job Position that has active users | Blocked by both frontend confirmation warning and backend SQL `AnyAsync` check (`400 Bad Request`); record stays active. |
| EC-5 | Manager deactivates a Department or Job Position that has ONLY deactivated/archived users (0 active users) | Allowed; sets `IsActive = false`, immediately appears under the Deactivated filter after targeted 1-request refresh. |
| EC-6 | Manager reactivates a deactivated Department | `PATCH /api/Department/{id}/activate` sets `IsActive = true`, logs audit trail, and moves it back to Active list. |
| EC-7 | Manager attempts to reactivate a Job Position whose parent Department is currently inactive | Backend returns `400 Bad Request` (`"Cannot activate job position because its parent department is inactive. Activate the department first."`); frontend displays toast error and keeps position inactive. |
| EC-8 | Manager creates a new Department/Position with the same name as a deactivated one, then tries to reactivate the old deactivated record | Backend detects active name conflict (case-insensitive) and returns `400 Bad Request` rather than creating duplicate active names. |
| EC-9 | Manager has >10 Departments (active + deactivated combined) | `OrgStructureTab` requests `pageNumber=1&pageSize=100&includeInactive=true`, preventing silent truncation at the default `pageSize=10`. |
| EC-10 | Coordinator views `OrgStructureTab` (Org Chart only) | Continues fetching active-only departments/positions and shows only operational counts in KPI cards. |
