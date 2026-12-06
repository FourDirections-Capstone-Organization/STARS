# Implementation Plan: Coordinator Board View Status Transition Fix & Full-Stack Optimization

**Status:** PLANNED (Awaiting User Approval — No Source Code Modified Yet)  
**Target Defect:** Coordinator role accounts receive **HTTP 400 Bad Request** on `PATCH /api/Task/{id}/status` when dragging and dropping a task card to another status column in **Tasks → Board View** (`TaskManager.tsx` / `OpAdmin_Dashboard.tsx`).  
**Scope:** Full-Stack Fix & Performance Optimization within the STARS repository:
1. **STARS Backend (`backend/**`)** — Fix Coordinator/Manager FSM transitions + BOLA ownership scoping, eliminate per-request allocations & extra DB round-trips, and add comprehensive unit/security tests.
2. **STARS Frontend (`frontend/**`)** — Implement approved `FE-1` through `FE-4` optimizations in `TaskManager.tsx` and `OpAdmin_Dashboard.tsx` (complete column routing, same-column/terminal drop guards, silent background refresh, duplicate FOMS callback removal, backend error message surfacing, and in-flight duplicate-drop lock) + Vitest unit tests.

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Working Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-coordinator-board-status-fix` | `fix/coordinator-board-status-transition` | `step-1-*` .. `step-6-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or editing any source code.
- **Strict Scope Boundaries:** Modify **only** the targeted backend files (`backend/Modules/TaskManagement/TaskWorkflowService.cs`, `backend/Tests/**`), the targeted frontend files (`frontend/src/components/TaskManager/TaskManager.tsx`, `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `frontend/src/test/**`), and `docs/**` for plans/reports.
- **Keep It Simple & Optimal:** Implement minimal, straightforward, idiomatic C# and TypeScript changes with zero new NuGet/NPM dependencies, no overengineered abstractions, and no spaghetti code.
- **Security & FSM Integrity (OWASP API1:2023 / CWE-639):**
  - Preserve strict BOLA/IDOR ownership checks: a `Coordinator` may only transition tasks they **created** (`task.CreatedById == userId`) or are **assigned to** (`task.Assignments.Any(a => a.AssignedUserId == userId)`), matching `TaskService.GetAllAsync` visibility.
  - Preserve strict operational employee FSM rules (`Dispatcher`, `Encoder`, `Courier`, `Accountant` can only advance assigned tasks `NotStarted → InProgress → DonePendingReview`).
  - Preserve terminal/hold guards for **all** roles (`Completed`, `Cancelled`, and `OnHold` tasks cannot be modified via `/status`; rework push-back from `DonePendingReview → InProgress` remains on `PATCH /api/Task/{id}/review` with mandatory remarks).
- **Git Branching Discipline:**
  - Branch cleanly from `origin/refactoring/bug-fix`.
  - Create & push backup branch `backup/refactoring-bug-fix-before-coordinator-board-status-fix` before any merge.
  - Work on `fix/coordinator-board-status-transition` with isolated `step-N-<short-name>` branches (one branch per step).
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification and receive explicit user approval.
- **Pre-Commit Testing:**
  - Backend steps: Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` before every commit.
  - Frontend steps: Run `npm --prefix frontend test` and `npm --prefix frontend run build` before every commit.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, leave the current diff intact, write a failure report detailing the root cause and error logs, and present it to the user so a dedicated fix session can resolve it.
- **Archival & Comprehensive Reporting:** Once all verification gates pass and all steps are checked off:
  1. Archive this plan to `docs/archive/plans/coordinator-board-status-fix.md`.
  2. Write a comprehensive report at `docs/reports/COORDINATOR_BOARD_STATUS_FIX_REPORT.md` documenting all created/modified backend and frontend files, regression test results, security audit results (21/21 domains), and before vs. after performance benchmark comparisons.

---

## 2. Root Cause Analysis

### 2.1 Forensic Trace of the Console Error

From the reported browser console trace:
- **Authenticated User (JWT claims):** `role: "Coordinator"`, `email: "coordinator1@stars.com"`, `EmployeeNumber: "CRD001"`.
- **Request:** `PATCH /api/Task/1b81a317-23da-493a-bb08-b0815b0f974d/status` with `Content-Length: 26`.
- **Payload:** `{"newStatus":"InProgress"}` (**exactly 26 bytes**), sent by `OpAdmin_Dashboard.tsx` (`handleStatusTransition`, L11157) when `TMKanbanBoard.handleDrop` (`TaskManager.tsx`, L206–207) drags a card from **To Do / Backlog (`NotStarted`)** to **In Progress (`InProgress`)**.
  - Similarly, dragging a `NotStarted` or `InProgress` card directly to **Done / Completed** calls `onMarkDone([taskId])` → `{"newStatus":"Completed"}` (25 bytes).
- **Response:** `HTTP/2 400` (`109 B` JSON): `TaskWorkflowService.ValidateTransition` rejects the request and `TaskController.UpdateStatus` returns `BadRequest(result)`.

```mermaid
flowchart TD
    UI["Coordinator Board View (TaskManager.tsx)<br/>Drags NotStarted card -> In Progress (or Done)"]
    FE["OpAdmin_Dashboard.tsx: handleStatusTransition<br/>PATCH /api/Task/{id}/status<br/>Body: {'newStatus':'InProgress'} (26 B)"]
    CTRL["TaskController.UpdateStatus (L169)"]
    SVC["TaskWorkflowService.UpdateStatusAsync (L45)"]
    VAL1["BUG 1: ValidateTransition (L569-589)<br/>allowedTransitions ONLY has (DonePendingReview, Coordinator) -> Completed<br/>Missing (NotStarted, Coordinator) & (InProgress, Coordinator)"]
    VAL2["BUG 2: Assignee-Only Guard (L597-602)<br/>Requires task.Assignments.Any(a => a.AssignedUserId == userId)<br/>Blocks Coordinators managing team-assigned tasks"]
    ERR["HTTP 400 Bad Request (~109 B JSON)<br/>'Invalid status transition from NotStarted for role Coordinator'"]

    UI --> FE --> CTRL --> SVC --> VAL1 --> ERR
    SVC -. "Even after fixing Bug 1" .-> VAL2 -.-> ERR
```

### 2.2 Backend Defect & Performance Findings (`DEF-1`–`DEF-3`, `PERF-1`–`PERF-3`)

| ID | Category | Exact Location | Root Cause & Impact |
| :-: | :--- | :--- | :--- |
| **DEF-1** | **Functional Bug (Primary 400)** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L569–595) | `allowedTransitions` only maps `(DonePendingReview, Coordinator/Manager) -> [Completed]`. Any Coordinator or Manager dragging a `NotStarted` or `InProgress` task to another column fails with `400 Bad Request: "Invalid status transition from {currentStatus} for role Coordinator"`. |
| **DEF-2** | **Functional Bug (Secondary 400) + BOLA Scope** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L597–602) | The assignee check (`task.Assignments.Any(a => a.AssignedUserId == userId)`) runs for **all roles** on `NotStarted`/`InProgress`, rejecting Coordinators who created a task for their team. Fix must enforce **role-appropriate ownership**: Managers have full access; Coordinators must be either `task.CreatedById == userId` or assigned (`task.Assignments.Any(...)`) to prevent horizontal BOLA across coordinators; operational employees remain strictly assignee-only. |
| **DEF-3** | **State Consistency (`IsApproved`) & Idempotency** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L57–75) | When a Coordinator/Manager transitions a task to `Completed` via `/status`, `task.IsApproved` is not set to `true` (unlike `ReviewTaskAsync`). Also, a same-status drop (`currentStatus == newStatus` with no progress/notes change) currently returns HTTP 400 instead of an idempotent no-op after authorization checks. |
| **PERF-1** | **Per-Request Heap Allocation** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L569–583) | `ValidateTransition` allocates a new `Dictionary<(TaskStatus, UserRole), TaskStatus[]>` and arrays on **every single `PATCH /status` call**. Hoisting to `private static readonly Dictionary<...>` eliminates per-request allocations. |
| **PERF-2** | **Tracked Full-Entity User Fetch** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L53) | `_db.Users.FindAsync(userId)` fetches all ~30 columns of `User` with EF Core change tracking solely to inspect `user.Role`. Replacing with `.AsNoTracking().Where(u => u.Id == userId).Select(u => new { u.Id, u.Role }).FirstOrDefaultAsync()` reduces query payload and change-tracker overhead. |
| **PERF-3** | **2 Sequential `SaveChangesAsync()` Round-Trips** | `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L77–88) | `UpdateStatusAsync` calls `await _db.SaveChangesAsync()` for the task update and then `await _auditLogService.LogAsync(...)` which calls `SaveChangesAsync()` a **second time** (2 sequential Azure PostgreSQL network round-trips, ~50–150 ms extra). Using `_auditLogService.StageLog(...)` before the single `await _db.SaveChangesAsync()` commits both atomically in **1 DB round-trip**. |

### 2.3 Frontend Defect & Optimization Findings (`FE-1` – `FE-4` — Approved for Inclusion)

| ID | File & Location | Observed Issue | Approved Solution |
| :-: | :--- | :--- | :--- |
| **FE-1** | `frontend/src/components/TaskManager/TaskManager.tsx` (`TMKanbanBoard.handleDrop`, L190–219) | **Incomplete column routing & missing same-column/terminal guards:** Only `To Do → In Progress`, `In Review → In Progress/To Do` (push-back), and `* → Done` are wired. Dragging `In Progress → In Review` or `In Progress → To Do` falls through to `else { onEdit(taskId); }`. Dropping a card onto its **same column** or dragging a `Done/Completed` card triggers `onEdit` or a redundant `PATCH /status` (400). | Determine `currentColKey` from `task.status`; return early if `currentColKey === colKey` or `currentColKey === 'done'`; keep `In Review → In Progress/To Do` opening `onPushBackRequest`; route `review` (`'Done/Pending Review'`), `in-progress` (`'In Progress'`), and `todo` (`'Not Started'`) drops cleanly through `onStatusChange`. |
| **FE-2** | `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (`handleStatusTransition`, L11166–11168) | **Board loading-spinner flash after optimistic drop:** After `PATCH /status` resolves, `await Promise.all([fetchTasks(), doFetchDashboard()])` calls `fetchTasks()` with `silent = false`, setting `loadingTasks = true` and flashing a spinner over the board before showing the success toast. | Trigger `success('Task status updated successfully.')` immediately after `PATCH /status` resolves, and refresh via `Promise.all([fetchTasks(true), doFetchDashboard()])` (silent background refresh, zero spinner flash). |
| **FE-3** | `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (`handleStatusTransition`, L11161–11162) | **Duplicate FOMS callback on Completed:** Frontend fires `POST /api/foms-integration/tasks/{id}/resend` on every `[FOMS Endorsement]` completion, duplicating the callback already triggered server-side in `TaskWorkflowService.UpdateStatusAsync` (L102–116). | Remove the redundant frontend `/resend` call inside `handleStatusTransition` (manual resend action in the FOMS panel remains untouched for error recovery). |
| **FE-4** | `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (`handleStatusTransition`, L11151–11173) | **Generic error toast & missing duplicate-drop lock:** Catch block displays `err.message` (`"Request failed with status code 400"`) instead of `err.response?.data?.message`. Also lacks an in-flight `Set<string>` guard (unlike `OpEmployee_Dashboard.tsx`) against rapid double-drops. | Add a `useRef<Set<string>>` in-flight lock (`updatingTaskIdsRef`) with `finally` cleanup to prevent duplicate concurrent `PATCH /status` calls per task, and surface `err.response?.data?.message ?? err.message ?? 'Invalid task status transition.'` in the error toast. |

---

## 3. Target End-to-End Architecture (After Fix & Optimization)

### 3.1 Role-Based FSM Transition Matrix (`PATCH /api/Task/{id}/status`)

| Current Status | Operational Roles (`Dispatcher`, `Encoder`, `Courier`, `Accountant`) | `Coordinator` (Creator or Assignee) | `Manager` (Any Task) |
| :--- | :--- | :--- | :--- |
| `NotStarted` | `InProgress` *(must be assigned)* | `InProgress`, `DonePendingReview`, `Completed` | `InProgress`, `DonePendingReview`, `Completed` |
| `InProgress` | `DonePendingReview` *(must be assigned)* | `NotStarted`, `DonePendingReview`, `Completed` | `NotStarted`, `DonePendingReview`, `Completed` |
| `DonePendingReview` | *(blocked — 400)* | `Completed` *(rework push-back uses `/review`)* | `Completed` *(rework push-back uses `/review`)* |
| `Completed` | *(blocked — 400)* | *(blocked — 400)* | *(blocked — 400)* |
| `Cancelled` | *(blocked — 400)* | *(blocked — 400)* | *(blocked — 400)* |
| `OnHold` | *(blocked — 400, must `/resume`)* | *(blocked — 400, must `/resume`)* | *(blocked — 400, must `/resume`)* |

### 3.2 Optimized Full-Stack Execution Path

```mermaid
flowchart LR
    DROP["Coordinator Board Drop (TaskManager.tsx)<br/>Same-col & Done guard + complete column routing"]
    OPT["OpAdmin_Dashboard.tsx<br/>In-flight lock + instant optimistic card move<br/>Single PATCH /api/Task/{id}/status"]
    LOAD["Backend: LoadTaskWithDetailsAsync<br/>+ AsNoTracking User Role Projection"]
    VAL["Backend: Static AllowedTransitions<br/>+ Role-Aware BOLA Ownership Check"]
    WRITE["Backend: Mutate Task + StageLog()<br/>Single Atomic SaveChangesAsync()"]
    NOTIF["Backend: Batched SendBulkNotificationAsync<br/>(Async Email Queue)"]
    RES["HTTP 200 OK -> Instant Toast<br/>+ Silent Background fetchTasks(true)"]

    DROP --> OPT --> LOAD --> VAL --> WRITE --> NOTIF --> RES
```

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Branch Setup & Baseline Capture
- [x] **Step 1: Verify Clean Base, Create Backup & Working Branches, and Record Baseline Metrics**
  - **Actions:**
    1. Inspect and safely handle any unrelated uncommitted working tree changes before branching.
    2. Fetch `origin` and verify base at `origin/refactoring/bug-fix`.
    3. Create backup branch `backup/refactoring-bug-fix-before-coordinator-board-status-fix` from `origin/refactoring/bug-fix`.
    4. Create and checkout working branch `fix/coordinator-board-status-transition` from `origin/refactoring/bug-fix`.
    5. Run and record pre-change baselines:
       - Backend unit/integration suite: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - Frontend test suite & build: `npm --prefix frontend test` and `npm --prefix frontend run build`
       - Performance benchmark baseline (`scripts/perf-test-runner.mjs` / existing `docs/STARS_Performance_*` baselines).

---

### Phase 2: Backend Fix & Performance Optimization (One Branch Per Step)
- [x] **Step 2: Fix Coordinator/Manager FSM Transitions & BOLA Ownership Scoping in `TaskWorkflowService`**
  - **Branch:** `step-1-coordinator-fsm-transitions` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/TaskWorkflowService.cs`
  - **Changes:**
    1. Hoist `allowedTransitions` to a `private static readonly Dictionary<(Models.Enums.TaskStatus, UserRole), Models.Enums.TaskStatus[]>` (**PERF-1**).
    2. Add Coordinator & Manager transitions from `NotStarted` (`InProgress`, `DonePendingReview`, `Completed`) and `InProgress` (`NotStarted`, `DonePendingReview`, `Completed`), while keeping `DonePendingReview -> [Completed]` and preserving all terminal/hold (`Completed`, `Cancelled`, `OnHold`) guards (**DEF-1**).
    3. Replace the unconditional assignee check with role-aware ownership validation (**DEF-2**):
       - `UserRole.Manager`: allowed on any non-terminal/non-hold task.
       - `UserRole.Coordinator`: allowed if `task.CreatedById == userId || task.Assignments.Any(a => a.AssignedUserId == userId)`; otherwise return failure (`"You do not have permission to update the status of this task"`).
       - Operational roles (`Dispatcher`, `Encoder`, `Courier`, `Accountant`): keep exact existing assignee check (`"You are not the assigned employee for this task"`).
    4. Set `task.IsApproved = true` and `task.PushBackComment = null` when a Coordinator/Manager transitions a task to `Completed`, and handle same-status idempotent requests cleanly after authorization (**DEF-3**).
  - **Verification:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit on `step-1-coordinator-fsm-transitions`, and merge into `fix/coordinator-board-status-transition`.

- [x] **Step 3: Optimize `UpdateStatusAsync` Database Round-Trips & Query Footprint**
  - **Branch:** `step-2-status-update-db-optimization` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/TaskWorkflowService.cs`
  - **Changes:**
    1. Replace tracked `_db.Users.FindAsync(userId)` with lightweight `.AsNoTracking().Where(u => u.Id == userId).Select(u => new { u.Id, u.Role }).FirstOrDefaultAsync()` (**PERF-2**).
    2. Stage the status-change audit entry via `_auditLogService.StageLog(...)` before `await _db.SaveChangesAsync()`, collapsing 2 sequential DB commit round-trips into **1 atomic commit** (**PERF-3**).
  - **Verification:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit on `step-2-status-update-db-optimization`, and merge into `fix/coordinator-board-status-transition`.

- [x] **Step 4: Add Comprehensive Backend Unit, BOLA Security & Regression Tests**
  - **Branch:** `step-3-coordinator-status-tests` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[NEW] backend/Tests/TaskManagement/CoordinatorStatusTransitionTests.cs`
  - **Test Coverage:**
    1. **Coordinator Board Transitions (Creator, Not Assigned):** `NotStarted -> InProgress`, `NotStarted -> Completed`, `InProgress -> NotStarted`, `InProgress -> DonePendingReview`, `InProgress -> Completed`, `DonePendingReview -> Completed` all succeed (`IsSuccess == true`) and stage audit log atomically.
    2. **Coordinator Assigned Task:** Coordinator assigned to a task created by another user can transition `NotStarted -> InProgress` and `InProgress -> Completed`.
    3. **Coordinator Horizontal BOLA Guard (Security):** Coordinator attempting to transition a task created by another coordinator (and not assigned to them) is **rejected** with `IsSuccess == false`.
    4. **Manager Full Access:** Manager can transition `NotStarted -> InProgress` and `InProgress -> Completed` on any task.
    5. **Operational Role Regression:** `Encoder`/`Dispatcher`/`Courier`/`Accountant` still cannot skip to `Completed`, cannot approve `DonePendingReview`, and cannot transition unassigned tasks.
    6. **Terminal & Hold Guard Regression:** `Completed`, `Cancelled`, and `OnHold` tasks remain immutable via `UpdateStatusAsync` for all roles including Coordinator and Manager.
    7. **Approval Flag & Idempotency:** Transitioning to `Completed` as Coordinator sets `IsApproved = true`; same-status transition returns success without extra writes.
  - **Verification:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit on `step-3-coordinator-status-tests`, and merge into `fix/coordinator-board-status-transition`.

---

### Phase 3: Frontend Board View Fixes & Optimizations (One Branch Per Step)
- [x] **Step 5: Fix Drag-and-Drop Column Routing & Same-Column / Terminal Guards in `TaskManager.tsx` (`FE-1`)**
  - **Branch:** `step-4-fe-board-column-routing` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[MODIFY] frontend/src/components/TaskManager/TaskManager.tsx`
  - **Changes:**
    1. Derive `currentColKey` (`'todo' | 'in-progress' | 'review' | 'done'`) from `task.status`.
    2. Return early without side effects if `currentColKey === colKey` (same-column drop) or `currentColKey === 'done'` (terminal task cannot be dragged out).
    3. Preserve `In Review → In Progress/To Do` opening `onPushBackRequest(task)` and `* → Done` invoking `onMarkDone([taskId])`.
    4. Route valid transitions through `onStatusChange`:
       - `colKey === 'in-progress'` → `onStatusChange(taskId, 'In Progress')`
       - `colKey === 'review'` → `onStatusChange(taskId, 'Done/Pending Review')`
       - `colKey === 'todo'` (when not currently `In review`) → `onStatusChange(taskId, 'Not Started')`
  - **Verification:** Run `npm --prefix frontend test` and `npm --prefix frontend run build`, commit on `step-4-fe-board-column-routing`, and merge into `fix/coordinator-board-status-transition`.

- [x] **Step 6: Optimize `handleStatusTransition` in `OpAdmin_Dashboard.tsx` (`FE-2`, `FE-3`, `FE-4`)**
  - **Branch:** `step-5-fe-status-transition-optimization` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
  - **Changes:**
    1. Add a per-task in-flight lock (`updatingTaskIdsRef = useRef<Set<string>>(new Set())`) in `handleStatusTransition` to ignore rapid duplicate drops for the same task, releasing the lock in `finally` (**FE-4**).
    2. Remove the redundant `api.post('/api/foms-integration/tasks/${taskId}/resend', {})` call on `newStatus === 'Completed'` since `TaskWorkflowService.UpdateStatusAsync` already triggers FOMS completion server-side (**FE-3**).
    3. Trigger `success('Task status updated successfully.')` and `setViewingTask(null)` immediately after `api.patch` resolves, and call `fetchTasks(true)` (silent refresh) in parallel with `doFetchDashboard()` so the Board View does not flash a loading spinner (**FE-2**).
    4. In the `catch` block, surface the backend validation message (`err.response?.data?.message ?? err.message ?? 'Invalid task status transition.'`) while rolling back optimistic state (**FE-4**).
  - **Verification:** Run `npm --prefix frontend test` and `npm --prefix frontend run build`, commit on `step-5-fe-status-transition-optimization`, and merge into `fix/coordinator-board-status-transition`.

- [x] **Step 7: Add Frontend Vitest Unit Tests for Coordinator Board Drag-and-Drop & Optimistic Transitions**
  - **Branch:** `step-6-fe-coordinator-board-tests` (branched from `fix/coordinator-board-status-transition`)
  - **Target Files:**
    - `[NEW] frontend/src/test/CoordinatorBoardDragDrop.test.tsx`
  - **Test Coverage:**
    1. Dragging `To do` → `In Progress` calls `onStatusChange(id, 'In Progress')`.
    2. Dragging `In progress` → `In Review` calls `onStatusChange(id, 'Done/Pending Review')` (and does NOT open `onEdit`).
    3. Dragging `In progress` → `To Do` calls `onStatusChange(id, 'Not Started')` (and does NOT open `onEdit`).
    4. Dragging onto the **same column** is a no-op (does NOT call `onStatusChange`, `onMarkDone`, or `onEdit`).
    5. Dragging a `Done`/`Completed` card to another column is a no-op.
    6. Existing `In Review` → `In Progress` push-back modal and `In Review` → `Done` approval flows continue working without regression.
  - **Verification:** Run `npm --prefix frontend test` and `npm --prefix frontend run build`, commit on `step-6-fe-coordinator-board-tests`, and merge into `fix/coordinator-board-status-transition`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification
- [x] **Step 8: Run Full Backend & Frontend Regression Test Suites & Production Builds**
  - Execute `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (verify 100% pass, zero regressions).
  - Execute `npm --prefix frontend test` and `npm --prefix frontend run build` (verify 100% pass and clean production bundle).

- [x] **Step 9: Run Security Audit & Performance Benchmark Suites**
  - Execute Security Audit scanner: `node scripts/generate-security-audit-pdf.mjs` — verify 0 new vulnerabilities across all 21 security domains (specifically verifying FSM integrity & BOLA protection against `docs/SECURITY_AUDIT_REPORT.md` and `docs/STARS_Security_Audit_Report.pdf`).
  - Execute Performance Benchmark suite: `node scripts/perf-test-runner.mjs` — verify `PATCH /api/Task/{id}/status` latency/DB round-trip improvement and confirm **no regression** on `/api/Auth/login` and API throughput/latency compared to `docs/STARS_Performance_Test_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Benchmark_Report.pdf`.
  - *(3-Failure Escalation Rule applies: if any test/verification fails 3 consecutive times, stop immediately and report to user.)*

---

### Phase 5: Archival, Comprehensive Report & Gated Production Promotion
- [x] **Step 10: Archive Plan & Generate Comprehensive Report**
  - Archive this completed plan to `docs/archive/plans/coordinator-board-status-fix.md`.
  - Create comprehensive report at `docs/reports/COORDINATOR_BOARD_STATUS_FIX_REPORT.md` including:
    - Complete list of created and modified backend & frontend files.
    - Root cause summary & architectural before/after comparison.
    - Backend & frontend regression test results.
    - Security audit results (21/21 domains).
    - Performance benchmark comparison (before vs. after, including login & task status latency).

- [x] **Step 11: Gated Push to `origin/refactoring/bug-fix` & Backup Point Confirmation**
  - Confirm backup branch `backup/refactoring-bug-fix-before-coordinator-board-status-fix` is pushed to `origin`.
  - **Only after all previous steps are checked off and user explicitly approves promotion:** merge `fix/coordinator-board-status-transition` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix`.
