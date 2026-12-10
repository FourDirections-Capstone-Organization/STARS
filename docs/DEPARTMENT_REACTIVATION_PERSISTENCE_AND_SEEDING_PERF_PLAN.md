# Implementation Plan: Department Reactivation Persistence Fix & Startup Seeding Performance Optimization

**Status:** PLANNED (Ready for Execution)  
**Problem Statement:**  
In STARS Organizational Structure (`OrgStructureTab` → **Departments**), when a Manager reactivates an inactive department (or creates a custom department), the department immediately shows as **Active** in the UI. However, after the server runs for a while (e.g., Azure App Service idle recycle / container restart) or after any manual backend server restart, the department **silently reverts back to `Inactive`** — and any employees or job positions assigned to it are silently moved to `"Coordinator & Customer Service Team"` (or a mapped default department).

**Root Cause Summary:**  
On every backend startup, `Program.cs` (L418–419) invokes `DepartmentService.SeedDefaultDepartmentsAsync()` and `SeedDefaultPositionsAsync()`. Inside `SeedDefaultDepartmentsAsync()` (L466–482), a leftover legacy migration loop **unconditionally iterates over every department whose name is not one of the 3 canonical default names** (`Coordinator & Customer Service Team`, `Dispatch Team`, `Forwarding Team`), forcefully sets `dept.IsActive = false`, and migrates all its `Users` and `JobPositions` away. Additionally, L450–456 unconditionally force `existing.IsActive = true` on canonical departments (undoing intentional Manager deactivations), and both startup seeders execute N+1 SQL round-trips (`15 + 2K` queries) and unnecessary `SaveChangesAsync()` calls on every cold start.

**Target Architecture:**  
- **Non-Destructive, Idempotent Startup Seeding:** Refactor `SeedDefaultDepartmentsAsync()` so it only inserts missing default departments, **never deactivates custom or reactivated departments**, **never overrides a Manager's intentional `IsActive` state**, safely avoids duplicate-key dictionary crashes, and only assigns truly orphaned active employees (`DepartmentId == null` or pointing to a missing/inactive department) to an active canonical department.
- **Startup & Service Performance Optimization:** Collapse startup seeding from `15 + 2K` sequential SQL round-trips into **2–4 flat set-based queries with 0 writes when already seeded**, and replace full-entity `Users.FindAsync(managerUserId)` lookups in `DepartmentService.ActivateAsync` and `DeleteAsync` with lightweight SQL `EXISTS` (`AsNoTracking().AnyAsync(...)`) role checks.
- **Connected Frontend Hardening:** Align `OrgStructureTab.tsx` (`DepartmentsView` and `PositionsView`) with `RoleManagementTab.tsx` by wiring `isLoading` state into `ConfirmationModal` during Reactivate/Deactivate actions to prevent double-submit race conditions, and remove the unused legacy `CLIENT_DEPARTMENTS` constant.

**Scope:** Fullstack STARS (`backend/Modules/OrganizationalStructure/**`, `backend/Tests/OrganizationalStructure/**`, `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/**`, `frontend/src/test/**`, `docs/**`). **Zero new NuGet or npm packages. Zero database schema migrations required.**

---

### Repository & Branch Mapping

> [!NOTE]
> Per repository branching rules, **the backup branch and feature branch will branch directly from `origin/main`**, and step branches will branch from the feature branch and merge back into it cleanly.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-dept-reactivation-persistence-fix` | `fix/dept-reactivation-persistence-and-seeding-perf` | `step-1-dept-reactivation-persistence-and-seeding-perf`, `step-2-dept-reactivation-regression-edge-and-perf-tests` |

---

## 1. Root Cause Analysis (Fullstack Audit)

A fullstack audit across `Program.cs`, `DepartmentController.cs`, `DepartmentService.cs`, `IDepartmentService.cs`, `JobPositionService.cs`, `AppDbContext.cs`, `DatabaseStartupDdl.cs`, all `BackgroundService` workers, `OrgStructureTab.tsx`, and `RoleManagementTab.tsx` confirmed **no background worker, timer, or SQL trigger** modifies `Departments.IsActive`. The bug is caused by **4 concrete issues**:

### RC-1 (CRITICAL — Backend): Destructive Unconditional Deactivation in `SeedDefaultDepartmentsAsync()`
- **Where:** `backend/Program.cs` (L417–419), `backend/Modules/OrganizationalStructure/DepartmentService.cs` (L460–482).
- **What Happens:**
  - `PATCH /api/Department/{id}/activate` (`DepartmentService.ActivateAsync`) correctly persists `IsActive = true` to PostgreSQL and writes an audit log entry.
  - However, whenever the backend process restarts — whether manually, during deployment, or after an idle recycle on Azure App Service ("goes for a long time") — `Program.cs` runs `await departmentService.SeedDefaultDepartmentsAsync()`.
  - Lines 466–482 execute:
    ```csharp
    foreach (var dept in allDepts.Where(d => !canonicalDepts.ContainsKey(d.Name)).ToList())
    {
        ...
        dept.IsActive = false; // Silently reverts every reactivated or custom department!
    }
    ```
  - This **silently reverts every reactivated non-canonical department and every newly created custom department back to `IsActive = false`**, and silently moves all of its assigned `Users` and `JobPositions` to `"Coordinator & Customer Service Team"` (or the mapped canonical department) with no audit trail and no `UpdatedAt` update.

### RC-2 (HIGH — Backend): Canonical State Override & Startup Dictionary Crash Hazard
- **Where:** `backend/Modules/OrganizationalStructure/DepartmentService.cs` (L437–465, L485–509).
- **What Happens:**
  - Lines 450–456 unconditionally set `existing.IsActive = true` for the 3 canonical departments, undoing any intentional Manager deactivation on the next server restart.
  - Lines 462–464 call `.ToDictionary(d => d.Name, d => d)`. If two rows share a canonical name (e.g., an old inactive row and a newly created active row), `.ToDictionary` throws `ArgumentException`, aborting the rest of startup seeding (`SeedDefaultPositionsAsync`, `SeedDefaultSettingsAsync`, `KpiDefaultSeeder`).
  - Lines 491–493 index `canonicalEntities["Coordinator & Customer Service Team"]` directly without `TryGetValue`, which throws `KeyNotFoundException` if a canonical department was renamed or deactivated.

### RC-3 (MEDIUM — Backend Performance): Startup N+1 Query Storm & Heavy Entity Hydration on Role Checks
- **Where:** `backend/Modules/OrganizationalStructure/DepartmentService.cs` (L191, L229, L437–555).
- **What Happens:**
  - **Startup N+1 queries:** `SeedDefaultDepartmentsAsync()` runs 3 separate `FirstOrDefaultAsync` lookups + `SaveChangesAsync()` + `ToListAsync()` + `2 * K` sequential queries (`Users.Where(...)` and `JobPositions.Where(...)` for every non-canonical department) + a correlated `EXISTS` query + 2 more `SaveChangesAsync()` calls on **every startup**, even when the database is already seeded.
  - **`SeedDefaultPositionsAsync()` N+1 queries:** Runs `1` query for departments + `9` sequential `JobPositions.AnyAsync(...)` queries inside a `foreach` loop + unconditional `SaveChangesAsync()` on every startup.
  - **Heavy Manager role check:** `ActivateAsync()` (L229) and `DeleteAsync()` (L191) call `_db.Users.FindAsync(managerUserId)`, hydrating the entire `User` row (~30 columns + change-tracker overhead) solely to verify `Role == UserRole.Manager`.

### RC-4 (LOW — Frontend Alignment): Missing Modal Loading Guard & Dead Legacy Constant
- **Where:** `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx` (L111–115, L1781–1825, L2152, L2216–2259).
- **What Happens:**
  - Unlike `RoleManagementTab.tsx` (which passes `isLoading={actionLoading}` to `ConfirmationModal`), `OrgStructureTab.tsx` (`DepartmentsView` and `PositionsView`) does not pass `isLoading` to `ConfirmationModal` during Reactivate/Deactivate actions, allowing rapid double-clicks to dispatch duplicate concurrent `PATCH`/`DELETE` requests.
  - `CLIENT_DEPARTMENTS` (L111) is an unused dead constant left over from the legacy 3-department-only design.

---

## 2. End-to-End Architecture & Performance Summary

### 2.1 Fixed Lifecycle Flow

```mermaid
sequenceDiagram
    participant Mgr as Manager (OrgStructureTab / RoleManagementTab)
    participant API as DepartmentController / DepartmentService
    participant DB as PostgreSQL (Departments)
    participant Boot as Program.cs Startup Seeder

    Note over Mgr,DB: Department Reactivation (with Modal Loading Guard)
    Mgr->>API: PATCH /api/Department/{id}/activate
    API->>DB: AsNoTracking().AnyAsync(Manager check) + Update IsActive = true
    DB-->>API: Saved (IsActive = true, UpdatedAt = UtcNow)
    API-->>Mgr: 200 OK + Audit Log written
    Mgr->>API: Targeted refreshDepartments() (1 GET request)

    Note over Boot,DB: Server Restart / Azure App Service Idle Recycle
    Boot->>DB: SeedDefaultDepartmentsAsync() — 1 read of Departments
    Boot->>Boot: Insert ONLY missing canonical defaults (never touch IsActive of existing rows!)
    Boot->>DB: Assign ONLY truly orphaned active users (DepartmentId == null or inactive dept)
    Boot->>DB: SeedDefaultPositionsAsync() — 1 batch read + insert ONLY missing defaults
    Note over Boot,DB: 0 writes when already seeded; reactivated & custom departments stay Active!
```

### 2.2 Performance Optimization Summary

| Optimization | Before | After | Expected Impact |
| :--- | :--- | :--- | :--- |
| **1. `SeedDefaultDepartmentsAsync()`** | `6 + 2K` sequential SQL queries + 3 unconditional `SaveChangesAsync()` calls on every startup | **1 read** for departments + **1 read** for orphaned users (only if active canonical depts exist) + **0 writes** when already seeded | Eliminates N+1 query storm and reduces cold-start DB round-trips by **70–90%+** |
| **2. `SeedDefaultPositionsAsync()`** | `1 + 9 = 10` sequential SQL queries + unconditional `SaveChangesAsync()` on every startup | **2 reads** (active canonical depts + existing `(DepartmentId, Name)` pairs) + **0 writes** when already seeded | **80% fewer startup queries** for default positions |
| **3. `ActivateAsync()` & `DeleteAsync()` Manager Check** | `_db.Users.FindAsync(managerUserId)` (full `User` entity hydration + EF change tracking) | `_db.Users.AsNoTracking().AnyAsync(u => u.Id == managerUserId && u.Role == UserRole.Manager, ct)` | Translates to SQL `SELECT EXISTS(...)` with zero entity materialization |
| **4. Frontend Modal Double-Submit Guard** | Unprotected async `onConfirm` in `OrgStructureTab` `ConfirmationModal` | `confirmLoading` state disables confirm/cancel while in flight | Eliminates duplicate concurrent `PATCH`/`DELETE` requests |

---

## 3. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and produce a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-dept-reactivation-persistence-fix` directly from `origin/main`.
- [x] **0.3** Create feature branch `fix/dept-reactivation-persistence-and-seeding-perf` directly from `origin/main`.

---

### Phase 1: Fullstack Fix — Non-Destructive Idempotent Seeding, Query Optimization & UI Guard
**Step Branch:** `step-1-dept-reactivation-persistence-and-seeding-perf` (branched from `fix/dept-reactivation-persistence-and-seeding-perf`)

- [x] **1.1 Refactor `DepartmentService.SeedDefaultDepartmentsAsync()` (`backend/Modules/OrganizationalStructure/DepartmentService.cs`)**
  - Load existing departments once via `await _db.Departments.ToListAsync()`.
  - For each of the 3 canonical default departments:
    - Match case-insensitively against the loaded list (`allDepts.FirstOrDefault(d => string.Equals(d.Name, kvp.Key, StringComparison.OrdinalIgnoreCase))`).
    - If missing: add new `Department` with `IsActive = true` and `CreatedAt = DateTime.UtcNow`.
    - If already present: **do NOT overwrite `IsActive`** (respect Manager deactivations); only backfill `Description` if null/empty.
  - **Remove the destructive non-canonical department deactivation & user/position migration loop** so reactivated inactive departments and custom departments remain `IsActive = true` with all their assigned users and positions intact across restarts and idle recycles.
  - Build a safe canonical lookup (`activeCanonicalByName`) using only **active** canonical departments (handling duplicate names safely via `FirstOrDefault` instead of `ToDictionary` crash).
  - For truly orphaned active employees (`u.IsActive && !u.IsDeactivated && (u.DepartmentId == null || !activeDeptIds.Contains(u.DepartmentId.Value))`), assign them to the matching active canonical department by role (with safe fallback to any active canonical department; skip if no active canonical department exists).
  - Call `await _db.SaveChangesAsync()` **only when changes were actually made** (`hasChanges == true`).
- [x] **1.2 Optimize `DepartmentService.SeedDefaultPositionsAsync()` (`backend/Modules/OrganizationalStructure/DepartmentService.cs`)**
  - Query only active canonical departments once (`AsNoTracking().Where(d => d.IsActive && canonicalNames.Contains(d.Name))`). If none exist, return immediately.
  - Fetch existing `(DepartmentId, Name)` pairs for those department IDs in a single `AsNoTracking().Select(...)` query and load into a `HashSet<(Guid, string)>` (case-insensitive on name).
  - Add only missing default positions in memory and call `await _db.SaveChangesAsync()` **only if `toAdd.Count > 0`**.
- [x] **1.3 Optimize Manager Role Check in `ActivateAsync()` & `DeleteAsync()` (`backend/Modules/OrganizationalStructure/DepartmentService.cs`)**
  - Replace `await _db.Users.FindAsync(new object[] { managerUserId }, cancellationToken)` with `await _db.Users.AsNoTracking().AnyAsync(u => u.Id == managerUserId && u.Role == UserRole.Manager, cancellationToken)` in both `ActivateAsync` and `DeleteAsync`.
- [x] **1.4 Align `OrgStructureTab.tsx` (`frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx`)**
  - In `DepartmentsView` and `PositionsView`: add `confirmLoading` state, pass `isLoading={confirmLoading}` to `<ConfirmationModal ... />`, guard `onCancel` while `confirmLoading` is `true`, and wrap `handleDelete` / `handleReactivate` `onConfirm` callbacks in `try { setConfirmLoading(true); ... } finally { setConfirmLoading(false); }`.
  - Remove unused dead constant `CLIENT_DEPARTMENTS` (L111–115).
- [x] **1.5 Build, Quick-Test & Merge Step 1**
  - Run `dotnet build backend/Backend.csproj`, `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~OrganizationalStructure"`, `npx tsc --noEmit`, and `npx vitest run src/test/OrgStructureDeactivatedFilter.test.tsx`.
  - Commit and merge `step-1-dept-reactivation-persistence-and-seeding-perf` into `fix/dept-reactivation-persistence-and-seeding-perf`.

---

### Phase 2: Regression, Edge-Case & Performance Verification
**Step Branch:** `step-2-dept-reactivation-regression-edge-and-perf-tests` (branched from `fix/dept-reactivation-persistence-and-seeding-perf`)

- [ ] **2.1 Backend Unit, Restart-Persistence, Edge-Case & Performance Tests (`backend/Tests/OrganizationalStructure/DepartmentAndJobPositionServiceTests.cs`)**
  - Add tests covering:
    - **Restart persistence after reactivation (core bug):** Reactivate a deactivated legacy department (e.g., `"Accounting Team"` / `"Forwarding and Delivery Team"`) and a deactivated custom department, then invoke `SeedDefaultDepartmentsAsync()` and `SeedDefaultPositionsAsync()` (simulating server restart / Azure App Service recycle) — assert both departments **remain `IsActive = true`** and retain their assigned `Users` and `JobPositions`.
    - **Restart persistence for newly created custom department:** Create a custom department, assign users and positions, run `SeedDefaultDepartmentsAsync()` — assert it remains active and keeps its users and positions.
    - **Canonical department deactivation respected across restart:** Intentionally deactivate a canonical department (0 active users), run `SeedDefaultDepartmentsAsync()` — assert it remains `IsActive = false` (not silently forced back to active).
    - **Duplicate canonical name safety:** Seed an inactive `"Dispatch Team"` and an active `"Dispatch Team"`, run `SeedDefaultDepartmentsAsync()` — assert it does **not** throw `ArgumentException`.
    - **Orphaned active user assignment preserved:** An active user with `DepartmentId == null` or pointing to an inactive department is still assigned to an active canonical department by role on startup, while an active user in an active custom/reactivated department is **not** moved.
    - **Idempotency of `SeedDefaultPositionsAsync()`:** Running `SeedDefaultPositionsAsync()` twice inserts the 9 default positions once and creates zero duplicates on subsequent runs.
    - **Startup Seeding Performance Benchmark (`OrgStructureQueryBenchmarkTests`):** Seed 200 custom/inactive departments + 500 positions + 1,000 users and assert `SeedDefaultDepartmentsAsync()` + `SeedDefaultPositionsAsync()` complete cleanly under `< 100 ms` (verifying elimination of the N+1 startup loop).
- [ ] **2.2 Frontend Component & Edge-Case Tests (`frontend/src/test/OrgStructureDeactivatedFilter.test.tsx`)**
  - Add test verifying that while `PATCH /api/Department/{id}/activate` is in flight, the confirmation button is disabled/loading (`confirmLoading`) and repeated clicks do **not** fire duplicate `PATCH` requests.
- [ ] **2.3 Full Regression Suite**
  - Run full backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj`) — verify 0 regressions.
  - Run full frontend test suite (`npm test`), TypeScript typecheck (`npx tsc --noEmit`), and production build (`npm run build`).
  - Commit and merge `step-2-dept-reactivation-regression-edge-and-perf-tests` into `fix/dept-reactivation-persistence-and-seeding-perf`.

---

### Phase 3: Archival, Comprehensive Report & Production PR
- [ ] **3.1** Verify all Phases 0–2 checklist items are complete and checked off.
- [ ] **3.2** Archive this completed plan from `docs/DEPARTMENT_REACTIVATION_PERSISTENCE_AND_SEEDING_PERF_PLAN.md` to `docs/archived_implementation_plans/DEPARTMENT_REACTIVATION_PERSISTENCE_AND_SEEDING_PERF_PLAN.md`.
- [ ] **3.3** Write a comprehensive implementation & verification report to `docs/reports/DEPARTMENT_REACTIVATION_PERSISTENCE_AND_SEEDING_PERF_REPORT.md` documenting all created/modified files, root causes resolved, regression/edge-case test results, and startup seeding performance benchmarks.
- [ ] **3.4** Push `fix/dept-reactivation-persistence-and-seeding-perf` and open a Pull Request into `origin/main` via `gh pr create` (clean engineering language, **zero** AI/Claude references).

---

## 4. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| EC-1 | Manager reactivates a deactivated legacy department (e.g., `Accounting Team`, `Forwarding and Delivery Team`) and server restarts / recycles | Department stays `IsActive = true`; assigned users and job positions remain attached to it. |
| EC-2 | Manager creates a custom department, assigns employees & job positions, and server restarts / recycles | Custom department stays `IsActive = true`; employees and positions are **not** migrated to `Coordinator & Customer Service Team`. |
| EC-3 | Manager deactivates a custom department, reactivates it, and server restarts multiple times | Department stays `IsActive = true` across every restart; seeding is 100% idempotent. |
| EC-4 | Manager intentionally deactivates one of the 3 canonical departments (with 0 active users) and server restarts | Canonical department stays `IsActive = false` (Manager intent is respected). |
| EC-5 | Fresh / empty database starts up for the first time | All 3 canonical departments and 9 default job positions are seeded with `IsActive = true`. |
| EC-6 | Database contains both an inactive and an active row with the same canonical name | `SeedDefaultDepartmentsAsync()` completes cleanly without throwing `ArgumentException`. |
| EC-7 | Active user has `DepartmentId == null` or references an inactive department on startup | User is safely assigned to an active canonical department matching their role (or fallback active canonical dept). |
| EC-8 | Active user belongs to an active custom or reactivated department on startup | User stays in their assigned department and is **not** reassigned. |
| EC-9 | Manager double-clicks **Reactivate** in `OrgStructureTab` confirmation modal while request is in flight | Confirm button enters loading/disabled state; only **1** `PATCH /api/Department/{id}/activate` request is sent. |
| EC-10 | Non-manager attempts to call `PATCH /api/Department/{id}/activate` | Rejected with `403` / `"Only Managers are allowed to modify department groupings"` via lightweight `AnyAsync` check. |
