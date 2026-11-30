# Implementation Plan: Task Board Drag-and-Drop Status Update Optimization (Backend + Frontend)

**Status:** PLANNED (Awaiting User Approval — No Code Modified Yet)  
**Target Defect:** Slow task status updates (5–10+ seconds) when dragging and dropping task cards across status columns in **My Tasks → Board View** (and sequential reload lag in Admin Board View)  
**Scope:** Full-Stack Optimization (Backend Asynchronous Email + Batched DB + Eager Loading + Single-Request Status/Progress; Frontend Optimistic UI + Single-Request Drop + Parallel Admin Refresh)  
**Base Branch:** `origin/refactoring/bug-fix`  
**Backup Branch:** `backup/refactoring-bug-fix-before-task-board-optimization`  
**Feature Branch:** `feature/task-board-update-optimization`  
**Step Branches:** `step-N-<short-name>`  

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any code.
- **Keep It Simple & Optimal:** Implement only the minimal, straightforward changes needed. Reuse the existing `System.Threading.Channels` + `BackgroundService` pattern already proven in `DmsWebhookQueue` / `DmsWebhookProcessorService`. Avoid speculative abstractions, spaghetti code, or new third-party dependencies.
- **Backward Compatibility:** Keep all existing API endpoints (`PATCH /api/Task/{id}/status`, `PATCH /api/Task/{id}/progress`) and constructor signatures 100% backward-compatible with existing callers and tests.
- **Git Branching Discipline:**
  - Create a backup point from `origin/refactoring/bug-fix` (`backup/refactoring-bug-fix-before-task-board-optimization`).
  - Branch `feature/task-board-update-optimization` cleanly from `origin/refactoring/bug-fix`.
  - Create one isolated branch per step (`step-N-<short-name>`), run the relevant test suite before committing (`dotnet test` for backend steps, `npm --prefix frontend test` for frontend steps), and merge each verified step into `feature/task-board-update-optimization`.
  - **NEVER push directly to `origin/refactoring/bug-fix`** during development. Promote to `origin/refactoring/bug-fix` **only** after all phases pass verification and receive explicit user confirmation.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, leave the diff intact, write a failure report detailing the root cause and logs, and present it to the user so a dedicated fix session can be started instead of retrying blindly.
- **Archival & Final Reporting:** Once all phases are verified and checked off, archive this plan to `docs/archive/plans/task-board-update-optimization.md` and create a comprehensive completion report at `docs/TASK_BOARD_OPTIMIZATION_REPORT.md` listing all created/modified files, test results, security audit results, and before/after performance metrics.

---

## 2. Root Cause Analysis (End-to-End Flow)

Tracing a single card drag-and-drop from **To Do → In Progress** (or **In Progress → Done & Review**) in **My Tasks → Board View** revealed **three compounding bottlenecks**:

```mermaid
flowchart TD
    UI["Frontend: OpEmployee_Dashboard.tsx<br/>handleKanbanMove -> handleSaveProgress"]
    REQ1["HTTP #1: PATCH /api/Task/{id}/status<br/>(Awaited before HTTP #2 & before setTasks)"]
    SMTP["BOTTLENECK 1 (Backend: 3–10+ sec)<br/>NotificationService.SendBulkNotificationAsync<br/>Synchronous MailKit SMTP Connect + StartTLS + Auth + Send<br/>sequentially per assignee ON HTTP thread"]
    N1["BOTTLENECK 2 (Backend: 500ms–1.5s)<br/>TaskWorkflowService.MapToResponseDTOAsync + NotificationService<br/>Sequential SaveChangesAsync (2N+2) + Redundant N+1 LoadAsync (3+N)<br/>over Azure PostgreSQL network RTT"]
    REQ2["BOTTLENECK 3 (Frontend: 2x RTT + Frozen UI)<br/>HTTP #2: PATCH /api/Task/{id}/progress awaited sequentially<br/>No optimistic UI update — setTasks() waits for both HTTP calls"]
    RENDER["Card finally moves to new column (5–10+ sec later)"]

    UI --> REQ1
    REQ1 --> SMTP
    SMTP --> N1
    N1 --> REQ2
    REQ2 --> RENDER
```

### 2.1 Backend Bottlenecks (Primary Cause: ~85–95% of delay)
1. **Synchronous SMTP Email Delivery on HTTP Request Thread (~3–10+ seconds):**
   - `TaskWorkflowService.UpdateStatusAsync` calls `await _notificationService.SendBulkNotificationAsync(...)`.
   - `NotificationService` loops sequentially over every assignee and `await`s `EmailService.SendTaskNotificationEmailAsync(...)`, opening a fresh MailKit TCP + `StartTls` + `Authenticate` + `Send` + `Disconnect` cycle per assignee synchronously on the request thread.
2. **Sequential DB Writes & N+1 `LoadAsync` Cascades (~500ms–1.5s on Azure PostgreSQL):**
   - `NotificationService.SendBulkNotificationAsync` executes 3 separate DB round-trips per assignee (`Notifications.Add` + `SaveChangesAsync`, `Users.FindAsync`, `AuditLogs.Add` + `SaveChangesAsync`).
   - `TaskWorkflowService` queries `Tasks` without `.ThenInclude(a => a.AssignedUser)`, then `MapToResponseDTOAsync` unconditionally calls `LoadAsync()` on `CreatedBy`, `AssignedDepartment`, `Assignments`, and loops `foreach` over `AssignedUser` (**3 + N extra SQL queries** on every status/progress call).

### 2.2 Frontend Bottlenecks (Amplifies Perceived Latency)
1. **FE-1 — Two Sequential Blocking HTTP Calls on Every Drop** (`frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx` L2599–2680):
   - Every drag-and-drop awaits `PATCH /api/Task/{id}/status` first, then sequentially awaits `PATCH /api/Task/{id}/progress`.
2. **FE-2 — Zero Optimistic UI Update** (`OpEmployee_Dashboard.tsx` L2620–2625):
   - `setTasks(...)` only runs after both HTTP calls resolve, leaving the card frozen in the old column during the entire network wait.
3. **FE-3 — Sequential Post-Drop Reloads on Admin Board** (`frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` L11098–11115):
   - `handleStatusTransition` sequentially awaits `fetchTasks()` and `doFetchDashboard()` after `PATCH /api/Task/{id}/status`.

---

## 3. Target Architecture (After Optimization)

```mermaid
flowchart LR
    DROP["User Drops Card<br/>in Board View"] --> OPT["Optimistic UI Update<br/>(Instant ~0 ms visual move)"]
    OPT --> SINGLE["Single HTTP Request<br/>PATCH /api/Task/{id}/status<br/>(includes optional completionPercentage)"]
    SINGLE --> DB["Eager-Loaded Task +<br/>Batched Notification DB Write<br/>(~100–300 ms)"]
    DB --> QUEUE["Non-Blocking Enqueue<br/>EmailBackgroundQueue (<0.1 ms)"]
    DB --> RESP["HTTP 200 OK<br/>(Rollback only on error)"]
    QUEUE -.-> WORKER["EmailBackgroundWorker<br/>(Async SMTP via MailKit)"]
```

| Layer | Optimization | Expected Impact |
| :--- | :--- | :--- |
| **Backend — Email** | `EmailBackgroundQueue` (`Channel<EmailQueueItem>`) + `EmailBackgroundWorker` (`BackgroundService`) | Eliminates 3–10+ sec synchronous SMTP blocking from HTTP threads |
| **Backend — Notifications** | Batched `AsNoTracking` user fetch + single `SaveChangesAsync()` for notifications & audit logs | Cuts DB round-trips from `3 × N` down to `2` regardless of assignee count |
| **Backend — Workflow** | `LoadTaskWithDetailsAsync` (`.ThenInclude(a => a.AssignedUser)`) + `IsLoaded` guards + optional `CompletionPercentage` on `TaskStatusUpdateDTO` | Eliminates `3 + N` redundant `LoadAsync` queries + removes 2nd HTTP call |
| **Frontend — Employee Board** | Single `PATCH /status` call (with `completionPercentage`) + optimistic `setTasks` update with rollback & duplicate-drop guard | Perceived drop latency drops from **5–10+ sec** to **~0 ms** (instant); 1 HTTP request instead of 2 |
| **Frontend — Admin Board** | Optimistic local status update (with rollback on error) + `Promise.all([fetchTasks(), doFetchDashboard()])` | Cuts post-drop admin board refresh latency in half |

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Branch Setup, Backup Point & Baseline Verification
- [x] **Step 1: Create Backup Point & Feature Branch from `origin/refactoring/bug-fix`**
  - **Actions:**
    1. Fetch `origin` and verify clean base on `origin/refactoring/bug-fix`.
    2. Create backup branch `backup/refactoring-bug-fix-before-task-board-optimization` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/task-board-update-optimization` from `origin/refactoring/bug-fix`.
    4. Record baseline test counts (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` and `npm --prefix frontend test`) and baseline status update latency.
  - **Branch:** `feature/task-board-update-optimization`

---

### Phase 2: Backend Optimization Refactoring (One Branch Per Step)
- [x] **Step 2: Add Non-Blocking `EmailBackgroundQueue` & `EmailBackgroundWorker`**
  - **Branch:** `step-1-email-background-queue` (branched from `feature/task-board-update-optimization`)
  - **Target Files:**
    - `[NEW] backend/Modules/Email/EmailBackgroundQueue.cs` (`EmailQueueItem`, `IEmailBackgroundQueue`, `EmailBackgroundQueue` using bounded `System.Threading.Channels.Channel<EmailQueueItem>`)
    - `[NEW] backend/Modules/Email/EmailBackgroundWorker.cs` (`BackgroundService` draining the channel via scoped `IEmailService`)
    - `[MODIFY] backend/Program.cs` (register `AddSingleton<IEmailBackgroundQueue, EmailBackgroundQueue>()` and `AddHostedService<EmailBackgroundWorker>()`)
  - **Verification:**
    - Add unit tests verifying non-blocking enqueue, background dispatch to `IEmailService.SendTaskNotificationEmailAsync`, and fault isolation (an SMTP exception does not crash the worker).
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-1-email-background-queue` into `feature/task-board-update-optimization`.

- [x] **Step 3: Optimize `NotificationService` (Batched DB Persistence + Async Email Offload)**
  - **Branch:** `step-2-notification-batch-async-email` (branched from `feature/task-board-update-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/Notifications/NotificationService.cs`
  - **Implementation Details:**
    1. Add optional `IEmailBackgroundQueue? emailQueue = null` constructor parameter (100% backward-compatible with existing tests).
    2. Refactor `SendNotificationAsync` to avoid duplicate `_db.Users.FindAsync(recipientId)` lookups and enqueue email via `_emailQueue` when available (falling back to `_emailService` if null).
    3. Refactor `SendBulkNotificationAsync` to deduplicate `recipientIds`, fetch all recipients in 1 `.AsNoTracking()` query, batch-insert all `Notification` + `AuditLog` entries in 1 single `SaveChangesAsync()`, and enqueue all emails to `_emailQueue`.
  - **Verification:**
    - Add unit tests verifying multi-recipient batching and that a simulated 3,000 ms SMTP delay does **not** block `SendNotificationAsync` / `SendBulkNotificationAsync` (completes in < 100 ms).
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-2-notification-batch-async-email` into `feature/task-board-update-optimization`.

- [x] **Step 4: Eliminate N+1 Queries in `TaskWorkflowService` & Support Optional `CompletionPercentage` on Status Update**
  - **Branch:** `step-3-workflow-eager-loading-and-progress` (branched from `feature/task-board-update-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Models/DTOs/TaskStatusUpdateDTO.cs` (add optional `[Range(0, 100)] public int? CompletionPercentage { get; set; }`)
    - `[MODIFY] backend/Modules/TaskManagement/TaskWorkflowService.cs`
  - **Implementation Details:**
    1. Add private helper `LoadTaskWithDetailsAsync(Guid taskId)` with `.Include(t => t.Assignments).ThenInclude(a => a.AssignedUser).Include(t => t.CreatedBy).Include(t => t.AssignedDepartment)` and use it across all workflow methods (`UpdateStatusAsync`, `UpdateProgressAsync`, `ReviewTaskAsync`, `PlaceOnHoldAsync`, `ResumeTaskAsync`, `CancelTaskAsync`, `RestoreTaskAsync`).
    2. Guard every `LoadAsync()` call in `MapToResponseDTOAsync` with `if (!entry.IsLoaded)` so already-included navigations execute **0 extra SQL queries**.
    3. In `UpdateStatusAsync`, if `dto.CompletionPercentage.HasValue`, update the requesting user's `TaskAssignment.CompletionPercentage` (clamped `0..100`) in the **same** `SaveChangesAsync()` call (while keeping `UpdateProgressAsync` untouched and fully functional for standalone progress edits).
    4. Pass `userId` to `MapToResponseDTOAsync(task, userId)` so `MyCompletionPercentage` is accurately populated in the status update response.
  - **Verification:**
    - Add unit tests verifying `UpdateStatusAsync` updates both status and `CompletionPercentage` atomically when provided, preserves existing behavior when `CompletionPercentage` is omitted, and returns complete `TaskResponseDTO` (`Assignees`, `CreatedByName`, `AssignedDepartmentName`, `MyCompletionPercentage`).
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-3-workflow-eager-loading-and-progress` into `feature/task-board-update-optimization`.

---

### Phase 3: Frontend Optimization Refactoring (One Branch Per Step)
- [x] **Step 5: Employee My Tasks Board View — Single-Request Drop & Optimistic UI with Rollback (FE-1 & FE-2)**
  - **Branch:** `step-4-fe-employee-board-optimistic-update` (branched from `feature/task-board-update-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx` (`handleSaveProgress` L2599–2626 & `handleKanbanMove` L2630–2684)
  - **Implementation Details:**
    1. **Single HTTP Request (FE-1):** In `handleSaveProgress`, when status is changing, send `{ newStatus, progressNotes: remarks.trim() || undefined, completionPercentage: finalProgress }` in a **single** `PATCH /api/Task/${id}/status` request (eliminating the second sequential `PATCH /api/Task/${id}/progress` call). Keep calling `PATCH /api/Task/${id}/progress` only when status is unchanged (e.g., progress-only modal edits).
    2. **Optimistic UI Update with Rollback (FE-2):** Snapshot the current task state before the request, immediately update `tasks` via `setTasks(...)` so the card moves to the new column instantaneously on drop, and revert to the previous snapshot + surface the error toast if the API call fails.
    3. **In-Flight Guard:** Use a lightweight `useRef<Set<string>>` (`pendingMoveIdsRef`) to ignore duplicate concurrent drops on the same task while its request is in flight.
  - **Verification:**
    - Add focused Vitest unit tests verifying:
      - Dragging a card sends **only 1** `PATCH /api/Task/{id}/status` call containing `completionPercentage` (and 0 calls to `/progress`).
      - Card moves optimistically before the API promise resolves.
      - Card rolls back to its original column and shows an error toast if the API rejects.
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
    - Commit and merge `step-4-fe-employee-board-optimistic-update` into `feature/task-board-update-optimization`.

- [x] **Step 6: Admin/Coordinator Board View — Parallel Post-Drop Refresh & Optimistic Status Update (FE-3)**
  - **Branch:** `step-5-fe-admin-board-parallel-refresh` (branched from `feature/task-board-update-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (`handleStatusTransition` L11098–11115)
  - **Implementation Details:**
    1. Snapshot previous `tasks` state and optimistically update the moved task's status in local state before the `PATCH /api/Task/${taskId}/status` call (rolling back on error).
    2. Replace sequential `await fetchTasks(); await doFetchDashboard();` with `await Promise.all([fetchTasks(), doFetchDashboard()]);`.
  - **Verification:**
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 errors).
    - Commit and merge `step-5-fe-admin-board-parallel-refresh` into `feature/task-board-update-optimization`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification
- [x] **Step 7: Full Backend & Frontend Regression Test Suites**
  - **Branch:** `step-6-regression-and-verification` (branched from `feature/task-board-update-optimization`)
  - **Actions:**
    1. Run full backend test suite: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (Target: 1,123+ baseline tests + new optimization tests, **100% pass, 0 failures**).
    2. Run full frontend test suite: `npm --prefix frontend test` (Target: 573+ baseline tests + new Board View tests, **100% pass, 0 failures**).
    3. Verify clean production builds: `dotnet build backend/Backend.csproj --configuration Release` and `npm --prefix frontend run build` (0 errors).

- [x] **Step 8: Security Audit Verification (`scripts/generate-security-audit-pdf.mjs`)**
  - **Actions:**
    1. Execute `node scripts/generate-security-audit-pdf.mjs`.
    2. Verify all **21/21 security domains** remain compliant with **0 new vulnerabilities** (confirming async email queueing, optional `CompletionPercentage` range validation, and workflow query changes introduce zero CWE regressions).

- [x] **Step 9: Performance Benchmarks & Board View Update Speed Verification**
  - **Actions:**
    1. Execute the performance test suite (`node scripts/perf-test-runner.mjs`) and compare against `docs/STARS_Performance_Benchmark_Report.pdf` & `docs/STARS_Performance_Comparison_Report.pdf` to verify zero latency/throughput regression across all endpoints.
    2. Execute a targeted latency benchmark measuring `PATCH /api/Task/{id}/status` (with `completionPercentage`) before vs. after optimization, and verify Board View drag-and-drop responsiveness in backend and frontend.
    3. **Success Criterion:** Backend task status update latency drops from **5–10+ seconds** to **< 500 ms** (target ~100–350 ms), frontend Board View card movement is **instant (~0 ms optimistic)** with single-request persistence, and emails are delivered asynchronously in the background.
  - Commit any test/verification updates on `step-6-regression-and-verification` and merge into `feature/task-board-update-optimization`.

---

### Phase 5: Plan Archival, Comprehensive Report & Gated Production Push
- [x] **Step 10: Archive Plan & Generate Comprehensive Optimization Report**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan.
    2. Move/archive this plan to `docs/archive/plans/task-board-update-optimization.md`.
    3. Create `docs/TASK_BOARD_OPTIMIZATION_REPORT.md` documenting:
       - Executive summary & root cause breakdown (backend + frontend).
       - Complete list of all created and modified files.
       - Backend & frontend regression test results.
       - Security audit verification results (21/21 domains).
       - Before vs. after performance benchmark & Board View drag-and-drop latency comparison.

- [ ] **Step 11: Gated Promotion to `origin/refactoring/bug-fix` (Production) & Backup Verification**
  - **Actions (ONLY after all verifications succeed and user gives explicit confirmation):**
    1. Confirm backup branch `backup/refactoring-bug-fix-before-task-board-optimization` exists and is pushed to `origin` as a recovery point.
    2. Merge `feature/task-board-update-optimization` into `refactoring/bug-fix`.
    3. Push `refactoring/bug-fix` to `origin/refactoring/bug-fix`.
    4. Push `feature/task-board-update-optimization` to `origin`.
