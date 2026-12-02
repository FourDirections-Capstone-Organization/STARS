# Implementation Plan: Account Deactivation vs. Archive Lifecycle Separation & User Query Optimization

**Status:** DRAFT — AWAITING FINAL USER APPROVAL TO EXECUTE (Do Not Code Yet)  
**Scope:**
1. **STARS Backend (`backend/**`, `backend/Tests/**`)** — Separate reversible Deactivation from read-only Archiving (`User.IsArchived`, `User.ArchivedAt`, `UserResponseDTO.AccountStatus`, `PATCH /api/User/{id}/archive`), Auth/RBAC guards, SQL scalar projections, composite status index, parallel DMS/FOMS sync, and session cache invalidation.
2. **STARS Frontend (`frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`, `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`, `frontend/src/test/**`)** — **ONLY** the 4 approved call-pattern & status-alignment optimizations (`FE-OPT-1` through `FE-OPT-4`) aligned to the updated backend contract. Zero UI layout redesigns or unrelated frontend edits.
3. **Documentation (`docs/**`)** — Plan archival and final comprehensive report.

**Target Documentation Deliverables:**
- Active Plan: `docs/ACCOUNT_DEACTIVATION_ARCHIVE_SEPARATION_PLAN.md`
- Plan Archive Target (after verification): `docs/archive/plans/account-deactivation-archive-separation.md`
- Comprehensive Final Report (after verification): `docs/reports/ACCOUNT_DEACTIVATION_ARCHIVE_SEPARATION_REPORT.md`

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Point | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-account-deactivation-archive-fix` | `feature/account-deactivation-archive-separation` | `step-1-*` .. `step-7-*` |

---

## 1. Guardrails & Execution Rules

- **Strict Scope Discipline:** Modify **only** `backend/**`, `backend/Tests/**`, the exact 4 approved frontend optimizations (`FE-OPT-1` through `FE-OPT-4`) in `SystemAdmin_Dashboard.tsx` and `EmployeeDetailPanel.tsx` (plus their Vitest tests), and `docs/**`. Zero UI layout redesigns or unrelated frontend edits.
- **Straightforward & Performance-Optimal Code:** Keep changes minimal, cohesive, and directly inside existing `User` / `UserResponseDTO` / `UserService` / `UserController` / `AuthService` / `AppDbContext` / `DatabaseStartupDdl`, `SystemAdmin_Dashboard.tsx`, and `EmployeeDetailPanel.tsx` files. **Zero new NuGet or NPM packages**, no overengineered abstractions, and no unnecessary dependencies.
- **Preserve All Existing Security Controls (`SEC-01` – `SEC-21`):**
  - Keep `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` on `deactivate`, `activate`, and the new `archive` endpoint (`SEC-01`).
  - Continue revoking `RefreshToken`, `RefreshTokenExpiry`, `LastActivityAt`, `ActiveSessionId`, and invalidating `ISessionStateCache` on both `DeactivateAsync` and `ArchiveAsync` (`SEC-08`, `SEC-20`).
  - Maintain uniform anti-enumeration messages in `AuthService.ForgotPasswordAsync` for deactivated and archived accounts (`SEC-09`).
  - Never expose `PasswordHash`, `RefreshToken`, `EmailVerificationToken`, or `PasswordResetToken` in DTOs or logs (`SEC-06`, `SEC-18`).
- **Git Branching Discipline:**
  - Fetch `origin/refactoring/bug-fix` and create/push backup branch `backup/refactoring-bug-fix-before-account-deactivation-archive-fix` before any code edits.
  - Branch `feature/account-deactivation-archive-separation` from `origin/refactoring/bug-fix`.
  - Implement each step on its own `step-N-<short-name>` branch, run regression tests before committing, push step/feature branches to `origin`, and merge into `feature/account-deactivation-archive-separation`.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification, regression, security, and performance gates, and the user approves promotion.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report detailing the errors and root cause, and present it to the user so a dedicated fix session can be opened instead of retrying endlessly.
- **Archival & Final Reporting:** After all phases pass and every checkbox is ticked:
  1. Archive this plan to `docs/archive/plans/account-deactivation-archive-separation.md`.
  2. Write a comprehensive report to `docs/reports/ACCOUNT_DEACTIVATION_ARCHIVE_SEPARATION_REPORT.md` covering created/modified files, root cause resolution, regression test results, performance test results, security audit verification, and QA defect verification.
  3. Push to `origin/refactoring/bug-fix` with the verified backup point in place.

---

## 2. QA Defect & Forensic Root-Cause Investigation

### QA Defect Statement
> *"After logging out of the Manager account to test whether a deactivated account could still be used to log in, I attempted to log in again using the same Manager account to reactivate it. However, the account was already moved to the Archive instead of remaining accessible for reactivation."*

### Exact Root-Cause Chain (Verified in Code)

```mermaid
flowchart TD
    A["1. Manager deactivates employee<br/>PATCH /api/User/{id}/deactivate"] --> B["Backend UserService.DeactivateAsync<br/>Sets IsDeactivated = true, IsActive = false<br/>(No IsArchived column; no AccountStatus in DTO)"]
    B --> C["Frontend sets local React state optimistically:<br/>accountStatus = 'Deactivated' (Activate button visible)"]
    C --> D["2. Manager logs out & tests deactivated login<br/>LoginAsync blocks deactivated user (Expected)"]
    D --> E["3. Manager logs back in -> SystemAdmin_Dashboard<br/>calls GET /api/User"]
    E --> F["Backend returns UserResponseDTO:<br/>isActive: false, isDeactivated: true,<br/>accountStatus: undefined (OMITTED)"]
    F --> G["SystemAdmin_Dashboard.tsx:5394 (from commit 921dc7c):<br/>e.accountStatus || (e.isDeactivated ? 'Archived' : ...)"]
    G --> H["Account coerced to 'Archived'!<br/>EmployeeDetailPanel hides Edit & Quick Actions<br/>(Activate Account button disappears)"]
```

### Detailed Root-Cause Matrix

| ID | Category | Exact File & Line(s) | Root Cause & Functional / Performance Impact |
| :--- | :--- | :--- | :--- |
| **RC-1** | **QA Defect (CRITICAL)** | `backend/Models/User.cs:60-61`, `backend/Models/DTOs/UserResponseDTO.cs:21-22`, `backend/Modules/UserAccountManagement/UserService.cs:992-1032` | `User` only has `IsActive` and `IsDeactivated` (no `IsArchived`/`ArchivedAt`), and `UserResponseDTO` omits `AccountStatus`. When `SystemAdmin_Dashboard.tsx:5394` hydrates employees after re-login, `e.accountStatus` is `undefined`, triggering the fallback `e.isDeactivated ? 'Archived' : ...` (introduced in commit `921dc7c`). Every deactivated user is silently reclassified as `'Archived'`, which hides `Quick Actions` (`Activate Account`) and `Edit Employee` in `EmployeeDetailPanel.tsx:1324,1340,1417,1659`. |
| **RC-2** | **QA Defect (HIGH)** | `backend/Controllers/UserController.cs:141-177`, `backend/Modules/UserAccountManagement/UserService.cs:298-312, 634-813` | No backend distinction exists between reversible **Deactivation** and read-only **Archiving**: there is no `PATCH /api/User/{id}/archive` endpoint, `GetAllAsync` does not handle `status="Archived"` distinctly from `status="Deactivated"`, and `ActivateAsync` / `DeactivateAsync` / `UpdateAsync` / `AuthService.LoginAsync` do not guard against `IsArchived`. |
| **RC-3** | **Perf & Cache Coherence (MEDIUM)** | `backend/Modules/UserAccountManagement/UserService.cs:266-362` | `GetAllAsync`, `GetByIdAsync`, and `GetByEmployeeNumberAsync` load **full `User` entities** (including `PasswordHash`, `RefreshToken`, `EmailVerificationToken`, `PasswordResetToken`) plus `.Include(u => u.Department).Include(u => u.JobPosition)` (full navigation entities), and `GetByIdAsync`/`GetByEmployeeNumberAsync` run with EF Core change tracking enabled despite being read-only. Also, `Users` lacks a composite index on status flags `("IsArchived", "IsDeactivated", "IsActive")` for filtered directory queries. |
| **RC-4** | **Perf & Cache Coherence (MEDIUM)** | `backend/Modules/UserAccountManagement/UserService.cs:665-706, 722-813` | 1. `DeactivateAsync` and `ActivateAsync` execute DMS and FOMS companion-system HTTP sync calls **sequentially**, doubling external network latency when both integrations are enabled.<br/>2. `ActivateAsync` omits `_sessionStateCache?.Invalidate(user.Id)`, allowing stale `SessionCacheEntry(IsActive: false, IsDeactivated: true)` entries to persist in memory cache until TTL expiry after reactivation. |

---

## 3. Performance-Optimal Backend Solution Architecture

### Why a Pure Backend Fix Immediately Solves the QA Defect
All three frontend user-hydration call sites **already check `accountStatus` first** before falling back to boolean flags:
- `SystemAdmin_Dashboard.tsx:5394`: `accountStatus: e.accountStatus || (e.isDeactivated ? 'Archived' : (e.isActive ? 'Active' : 'Inactive'))`
- `SystemAdmin_Dashboard.tsx:1612`: `accountStatus: uData.accountStatus ?? (uData.isDeactivated ? 'Deactivated' : (uData.isActive ? 'Active' : 'Inactive'))`
- `EmployeeDetailPanel.tsx:378`: `accountStatus: uData.accountStatus ?? (uData.isDeactivated ? 'Deactivated' : (uData.isActive ? 'Active' : 'Inactive'))`

By adding `IsArchived` + `ArchivedAt` on `User` and returning explicit `AccountStatus` on `UserResponseDTO`:
- A **deactivated** account (`IsDeactivated = true, IsArchived = false`) returns `"accountStatus": "Deactivated"` on `GET /api/User`, `GET /api/User/{id}`, and `GET /api/User/employee-number/{empNum}`.
- After Manager logout, failed login test on the deactivated account, and Manager re-login, `e.accountStatus` is `"Deactivated"` (truthy), so the frontend **never** falls back to `'Archived'`. The account remains accessible with **Activate Account** and **Edit Employee** intact.
- An explicitly **archived** account (`IsArchived = true, IsDeactivated = true, IsActive = false`) returns `"accountStatus": "Archived"`, stays blocked from login and reactivation, and preserves all historical audit/task records in read-only state.

### Status State Machine

| `IsArchived` | `IsDeactivated` | `IsActive` | Returned `AccountStatus` | Can Log In? | Can Reactivate via `/activate`? |
| :---: | :---: | :---: | :--- | :---: | :---: |
| `false` | `false` | `true` | `"Active"` | Yes (if email verified) | Already active |
| `false` | `false` | `false` | `"Inactive"` | No | Yes |
| `false` | `true` | `false` | `"Deactivated"` | No | **Yes** |
| `true` | `true` | `false` | `"Archived"` | No | **No** (read-only terminal state) |

### Backend Performance Improvements Included
1. **Zero-Tracking SQL Scalar Projections (`GetAllAsync`, `GetByIdAsync`, `GetByEmployeeNumberAsync`):** Project directly from `IQueryable<User>` with `.AsNoTracking()` into a lightweight internal projection / `UserResponseDTO` without fetching `PasswordHash`, tokens, or full `Department`/`JobPosition` entities.
2. **Composite Status Index (`IX_Users_StatusFlags`):** Idempotent index on `"Users" ("IsArchived", "IsDeactivated", "IsActive")` via `DatabaseStartupDdl.cs` and EF Core migration.
3. **Parallel Companion-System Sync (`Task.WhenAll`):** Run DMS and FOMS sync calls concurrently in `DeactivateAsync`, `ActivateAsync`, and `ArchiveAsync` (preserving exact existing error-swallowing/logging semantics and test contracts).
4. **Immediate Session Cache Invalidation:** Invalidate `_sessionStateCache` in `ActivateAsync` and `ArchiveAsync` (matching `DeactivateAsync`).

---

## 4. Approved Frontend Call-Pattern Alignment & Optimizations (`FE-OPT-1` – `FE-OPT-4`)

The following 4 targeted frontend improvements are **approved for inclusion** in Phase 4 (Step 4) to align frontend API calls with the new backend contract (`PATCH /api/User/{id}/archive`, `AccountStatus`, `IsArchived`) and eliminate redundant network round-trips:

| ID | File & Line(s) | Current Frontend Behavior | Approved Alignment & Optimization |
| :--- | :--- | :--- | :--- |
| **FE-OPT-1** | `SystemAdmin_Dashboard.tsx:1723-1725, 1821, 6114`<br/>`EmployeeDetailPanel.tsx:449-451, 1193` | Clicking **Archive** (or setting status to `"Archived"` in Edit modal) calls `PATCH /api/User/{userId}/deactivate`, which only deactivates the user instead of archiving them. | Route explicit **Archive** actions and `form.accountStatus === 'Archived'` to `PATCH /api/User/{userId}/archive`, while keeping **Deactivate** on `PATCH /api/User/{userId}/deactivate`. Update optimistic local state with `isArchived: true` when archived. |
| **FE-OPT-2** | `SystemAdmin_Dashboard.tsx:5377, 5411-5419` | `fetchEmployees` remaps `filters.status === 'Archived'` to `params.status = 'Deactivated'`, and the client-side filter merges `'archived'` and `'deactivated'` together. | Pass `params.status = filters.status` directly to `GET /api/User` and filter exact `statusLower === filterLower` client-side so `"Deactivated"` and `"Archived"` tabs/filters are completely distinct. |
| **FE-OPT-3** | `SystemAdmin_Dashboard.tsx:5394`<br/>`SystemAdmin_Dashboard.tsx:1612`<br/>`EmployeeDetailPanel.tsx:378` | Fallback on line 5394 reads `e.isDeactivated ? 'Archived' : ...` if `accountStatus` is ever missing; edit modals don't check `isArchived` first. | Update all three fallbacks to `e.accountStatus || (e.isArchived ? 'Archived' : (e.isDeactivated ? 'Deactivated' : (e.isActive ? 'Active' : 'Inactive')))` for defense-in-depth consistency. |
| **FE-OPT-4** | `EmployeeDetailPanel.tsx:415, 1073, 1113, 1185`<br/>`SystemAdmin_Dashboard.tsx:1817, 6110` | Fires redundant `GET /api/User/employee-number/{empNum}` network calls to resolve `userId` even when `profile.id` / `employee.id` is already populated from `GET /api/User` (causing 2–3 duplicate HTTP requests on every employee detail open and action). | Reuse `resolveUserId()` (`if (profile.id) return profile.id;`) in `EmployeeDetailPanel.tsx` (`fetchLogs`, `fetchRecommendations`, `doSave`, `showPasswordGate`) and `employee.id ?? lookup` in `SystemAdmin_Dashboard.tsx` archive handlers — eliminating 2–3 redundant API round-trips per interaction. |

---

## 5. Multi-Step Checkable Implementation Plan (Backend + Approved `FE-OPT-1`–`4`)

### Phase 0: Git Safety & Backup Point
- [x] **Step 0: Create Backup Point & Feature Branch**
  - Verify clean base from `origin/refactoring/bug-fix`.
  - Create and push backup branch `backup/refactoring-bug-fix-before-account-deactivation-archive-fix`.
  - Create feature branch `feature/account-deactivation-archive-separation` from `origin/refactoring/bug-fix`.

### Phase 1: Schema, Entity, DTO & Index Hardening
- [x] **Step 1: Add `IsArchived` / `ArchivedAt` to `User`, `AccountStatus` to `UserResponseDTO`, DDL & Index**
  - **Branch:** `step-1-user-archive-schema-and-dto`
  - **Target Files:**
    - `backend/Models/User.cs` — Add `IsArchived` (`bool = false`) and `ArchivedAt` (`DateTime?`).
    - `backend/Models/DTOs/UserResponseDTO.cs` — Add `IsArchived`, `ArchivedAt`, and `AccountStatus` (`string`).
    - `backend/Data/AppDbContext.cs` — Configure composite index `IX_Users_StatusFlags` on `(IsArchived, IsDeactivated, IsActive)`.
    - `backend/Data/DatabaseStartupDdl.cs` — Add idempotent `ALTER TABLE "Users" ADD COLUMN "IsArchived" boolean NOT NULL DEFAULT false`, `ADD COLUMN "ArchivedAt" timestamp with time zone`, and `CREATE INDEX IF NOT EXISTS "IX_Users_StatusFlags"`.
    - `backend/Migrations/*_AddUserArchiveFieldsAndStatusIndex.cs` — Generate EF Core migration matching model snapshot.
  - **Verification:** `dotnet build backend/Backend.csproj --configuration Release` + `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`.

### Phase 2: Account Lifecycle Separation (`Deactivate` vs. `Archive`) & Auth Guards
- [ ] **Step 2: Implement `ArchiveAsync`, Status Filtering, `AccountStatus` Mapping & Auth Guards**
  - **Branch:** `step-2-account-lifecycle-separation`
  - **Target Files:**
    - `backend/Modules/UserAccountManagement/IUserService.cs` — Add `ArchiveAsync(Guid id, Guid? requestUserId = null)`.
    - `backend/Modules/UserAccountManagement/UserService.cs`:
      - Compute `AccountStatus` cleanly (`Archived` / `Deactivated` / `Active` / `Inactive`).
      - Update `GetAllAsync` status filter for `Active`, `Inactive`, `Deactivated` (`IsDeactivated && !IsArchived`), and `Archived` (`IsArchived`).
      - Implement `ArchiveAsync` (self-archive guard, already-archived guard, session/token revocation `SEC-20`, `_sessionStateCache` invalidation, companion-system sync, immutable audit log).
      - Update `DeactivateAsync` (block if already archived; keep `IsArchived = false`), `ActivateAsync` (block if archived; add `_sessionStateCache?.Invalidate(user.Id)`), `UpdateAsync`, `ResendLoginCredentialsAsync`, and `TempChangeVerifiedAccountEmailAsync` to guard `user.IsArchived`.
    - `backend/Controllers/UserController.cs` — Add `[HttpPatch("{id:guid}/archive")]` with `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`.
    - `backend/Modules/AuthenticationAndCredentials/AuthService.cs` — Block `user.IsArchived` in `LoginAsync` (clear message) and `ForgotPasswordAsync` (preserving `SEC-09` anti-enumeration).
  - **Verification:** `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`.

### Phase 3: Backend Query & Companion-Sync Performance Optimization
- [ ] **Step 3: Optimize `UserService` Read Projections & Parallel Companion-System Sync**
  - **Branch:** `step-3-user-service-perf-optimization`
  - **Target Files:**
    - `backend/Modules/UserAccountManagement/UserService.cs`:
      - Refactor `GetAllAsync`, `GetByIdAsync`, and `GetByEmployeeNumberAsync` to use `.AsNoTracking()` + SQL `.Select(...)` scalar projections (eliminating `PasswordHash`/token over-fetching and full `Department`/`JobPosition` entity loads).
      - Run DMS and FOMS sync calls in parallel via `Task.WhenAll` in `DeactivateAsync`, `ActivateAsync`, and `ArchiveAsync` (preserving exact existing logging/error-handling and test expectations).
  - **Verification:** `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`.

### Phase 4: Approved Frontend Call-Pattern Alignment & Optimization (`FE-OPT-1` – `FE-OPT-4`)
- [ ] **Step 4: Apply `FE-OPT-1` through `FE-OPT-4` & Add Vitest Verification**
  - **Branch:** `step-4-frontend-archive-and-call-optimizations`
  - **Target Files:**
    - `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`:
      - `FE-OPT-1`: Call `PATCH /api/User/${userId}/archive` in `handleArchive`, `archiveConfirmEmp` handler, and `EmployeeDetailModal.doSave` when `form.accountStatus === 'Archived'` (keeping `PATCH /api/User/${userId}/deactivate` for `"Deactivated"`).
      - `FE-OPT-2`: Pass `params.status = filters.status` directly in `fetchEmployees` (remove `'Archived' -> 'Deactivated'` remap) and enforce exact `statusLower === filterLower` client-side filtering.
      - `FE-OPT-3`: Update `accountStatus` fallback on lines 5394 & 1612 to check `isArchived` before `isDeactivated` (`isArchived ? 'Archived' : isDeactivated ? 'Deactivated' : isActive ? 'Active' : 'Inactive'`).
      - `FE-OPT-4`: Reuse `employee.id` / `archiveConfirmEmp.id` before falling back to `GET /api/User/employee-number/...`.
    - `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`:
      - `FE-OPT-1`: Call `PATCH /api/User/${userId}/archive` when `action.type === 'archive'` or `EditProfileModal.doSave` sets `form.accountStatus === 'Archived'`.
      - `FE-OPT-3`: Update `EditProfileModal` `accountStatus` fallback (line 378) to check `uData.isArchived` before `uData.isDeactivated`.
      - `FE-OPT-4`: Reuse `resolveUserId()` (`if (profile.id) return profile.id;`) in `fetchLogs`, `fetchRecommendations`, `showPasswordGate`, and `EditProfileModal.doSave` (eliminating 2–3 redundant `GET /api/User/employee-number/{empNum}` calls per view/action).
    - `frontend/src/test/EmployeeArchiveAccount.test.tsx` & `frontend/src/test/ManageEmployeeStatusFilter.test.tsx` (or dedicated `AccountDeactivationArchiveCallOptimizations.test.tsx`):
      - Verify `Archive` calls `PATCH /api/User/{id}/archive` while `Deactivate` calls `PATCH /api/User/{id}/deactivate`.
      - Verify deactivated employee with `isDeactivated: true, isArchived: false` stays `'Deactivated'` (not `'Archived'`) and shows **Activate Account**.
      - Verify `EmployeeDetailPanel` skips redundant `/api/User/employee-number/` lookups when `employee.id` is already provided.
  - **Verification:** `npm --prefix frontend test -- --run` (all suites passing, 0 failures) + `npm --prefix frontend run build`.

### Phase 5: QA Defect Verification, Regression & Performance Unit Tests
- [ ] **Step 5: Add Comprehensive Backend Unit, QA-Repro, Security & Performance Tests**
  - **Branch:** `step-5-verification-and-perf-tests`
  - **Target Files:**
    - `backend/Tests/UserAccountManagement/AccountDeactivationArchiveTests.cs` (new focused test suite):
      - **QA Defect Repro E2E Test:** Manager deactivates employee → deactivated employee login fails (`AuthService.LoginAsync`) → Manager fetches `GetAllAsync`, `GetByIdAsync`, `GetByEmployeeNumberAsync` → all return `AccountStatus == "Deactivated"`, `IsDeactivated == true`, `IsArchived == false` → Manager reactivates via `ActivateAsync` → reactivated employee logs in successfully and session cache is coherent.
      - **Archive Lifecycle Tests:** `ArchiveAsync` sets `IsArchived = true`, `ArchivedAt != null`, `IsDeactivated = true`, `IsActive = false`, revokes `RefreshToken`/`ActiveSessionId`/`LastActivityAt` (`SEC-20`), invalidates session cache, blocks `LoginAsync`, blocks `ActivateAsync`, blocks `UpdateAsync`, blocks self-archiving, and returns `AccountStatus == "Archived"`.
      - **Status Filter Tests:** `GetAllAsync` accurately separates `Active`, `Inactive`, `Deactivated`, and `Archived`.
      - **RBAC / Security Tests:** Verify `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` attribute on `UserController.Archive` (`SEC-01`) and uniform anti-enumeration on `ForgotPasswordAsync` for archived users (`SEC-09`).
      - **Performance Tests:** Verify parallel DMS+FOMS sync completes faster than sequential sum and `GetAllAsync` projection executes cleanly under batch load (100+ users).
  - **Verification:** Full backend regression suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) and frontend regression suite (`npm --prefix frontend test -- --run`) pass 100% with 0 failures.

### Phase 6: Security Audit Scripts & Performance Benchmark Verification
- [ ] **Step 6: Run Security Audit & Performance Benchmark Scripts**
  - **Branch:** `step-6-security-and-perf-audit`
  - **Actions:**
    1. Run security audit script: `node scripts/generate-security-audit-pdf.mjs` — verify 21/21 security domains remain compliant against `docs/SECURITY_AUDIT_REPORT.md` and `docs/STARS_Security_Audit_Report.pdf`.
    2. Run performance test script: `node scripts/perf-test-runner.mjs` (or against local/target API) and compare latency/throughput metrics against `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Test_Report.pdf`, and `docs/STARS_Performance_Comparison_Report.pdf` to confirm zero regression.
    3. Re-run full backend (`dotnet test`) and frontend (`npm test -- --run`) regression suites.

### Phase 7: Final QA Sign-Off, Plan Archival, Report & Production Promotion
- [ ] **Step 7: Archive Plan, Write Final Report & Promote to `origin/refactoring/bug-fix`**
  - **Actions:**
    1. Confirm all checkboxes above are `[x]` and QA defect is verified fixed.
    2. Move/archive this plan to `docs/archive/plans/account-deactivation-archive-separation.md`.
    3. Create comprehensive completion report at `docs/reports/ACCOUNT_DEACTIVATION_ARCHIVE_SEPARATION_REPORT.md` listing all created/modified files, root cause fix, frontend call-pattern optimizations, regression results, performance benchmarks, and security audit results.
    4. Merge `feature/account-deactivation-archive-separation` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix` (with backup branch `backup/refactoring-bug-fix-before-account-deactivation-archive-fix` verified on `origin`).

---

## 6. Risk & Regression Checklist

- **Existing `UserDeactivationSyncTests`:** Preserved 100% — `DeactivateAsync` still syncs `"Deactivated"` to DMS and `"Inactive"` to FOMS, and `ActivateAsync` still syncs `"Active"` to authorized systems.
- **Existing `EmployeeStatusFilterTests` & Frontend `ManageEmployeeStatusFilter.test.tsx` / `EmployeeArchiveAccount.test.tsx`:** Zero breaking changes; existing JSON fields (`isActive`, `isDeactivated`, `presenceStatus`, etc.) remain unchanged while additive fields (`isArchived`, `archivedAt`, `accountStatus`) are introduced.
- **Database Migration Safety:** `DatabaseStartupDdl.cs` applies `IsArchived`, `ArchivedAt`, and `IX_Users_StatusFlags` idempotently on startup, ensuring zero-downtime deployment to Azure PostgreSQL Flexible Server.
