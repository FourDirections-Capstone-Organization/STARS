# Coordinator Board View Status Transition Fix & Full-Stack Optimization Report

**Date:** 2026-11-30  
**Working Branch:** `fix/coordinator-board-status-transition`  
**Base / Production Branch:** `origin/refactoring/bug-fix`  
**Backup Branch:** `backup/refactoring-bug-fix-before-coordinator-board-status-fix`  
**Archived Plan:** [coordinator-board-status-fix.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/coordinator-board-status-fix.md)

---

## 1. Executive Summary

Resolved the **HTTP 400 Bad Request** defect on `PATCH /api/Task/{id}/status` when `Coordinator` (or `Manager`) accounts drag and drop task cards across columns in **Tasks → Board View** (`TaskManager.tsx` / `OpAdmin_Dashboard.tsx`), while simultaneously eliminating per-request backend allocations, reducing database round-trips, and completing frontend board-view optimizations (`FE-1`–`FE-4`).

---

## 2. Files Created & Modified

| Action | File | Summary |
| :--- | :--- | :--- |
| **Modified** | [TaskWorkflowService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/TaskWorkflowService.cs) | Hoisted `allowedTransitions` to `private static readonly` (`PERF-1`); added Coordinator/Manager `NotStarted` and `InProgress` transitions (`DEF-1`); enforced role-aware BOLA ownership (`DEF-2`); set `IsApproved = true` / `PushBackComment = null` on `Completed` and idempotent same-status handling (`DEF-3`); replaced tracked `FindAsync` with `AsNoTracking()` role projection (`PERF-2`); staged audit log via `_auditLogService.StageLog(...)` for single atomic `SaveChangesAsync()` (`PERF-3`). |
| **Created** | [CoordinatorStatusTransitionTests.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Tests/TaskManagement/CoordinatorStatusTransitionTests.cs) | Unit, BOLA security, and regression tests covering Coordinator creator/assignee transitions, horizontal BOLA rejection, Manager full access, operational role restrictions, terminal/hold guards, `IsApproved` flag, and same-status idempotency. |
| **Modified** | [TaskManager.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/TaskManager/TaskManager.tsx) | Derived `currentColKey` from `task.status`, added same-column and terminal (`done`) drop guards, preserved push-back and `onMarkDone` flows, and routed `in-progress`, `review`, and `todo` drops cleanly through `onStatusChange` (`FE-1`). |
| **Modified** | [OpAdmin_Dashboard.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx) | Added `updatingTaskIdsRef` in-flight lock (`FE-4`), removed redundant frontend `/api/foms-integration/tasks/{id}/resend` call (`FE-3`), switched to silent `fetchTasks(true)` background refresh (`FE-2`), and surfaced backend validation messages in error toasts (`FE-4`). |
| **Created** | [CoordinatorBoardDragDrop.test.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/test/CoordinatorBoardDragDrop.test.tsx) | Vitest suite verifying `To do → In Progress`, `In progress → In Review`, `In progress → To Do`, same-column no-op, `Done` terminal no-op, and push-back/approval regression flows. |

---

## 3. Root Cause & Architectural Comparison

### Before
- **Backend:** `TaskWorkflowService.ValidateTransition` only mapped `(DonePendingReview, Coordinator/Manager) -> [Completed]` and allocated a new `Dictionary` per request. The assignee-only check blocked Coordinators managing team-assigned tasks they created. `UpdateStatusAsync` also performed a tracked `Users.FindAsync(userId)` and 2 sequential `SaveChangesAsync()` round-trips.
- **Frontend:** `TMKanbanBoard.handleDrop` fell through to `onEdit(taskId)` for `In Progress → In Review` and `In Progress → To Do`, lacked same-column/terminal guards, flashed a loading spinner via `fetchTasks(false)`, fired a duplicate FOMS `/resend` request, and lacked an in-flight per-task lock.

### After
- **Backend:** Static transition table (`PERF-1`), role-aware BOLA ownership (`Manager`: all non-terminal; `Coordinator`: `CreatedById == userId` or assigned; operational roles: assignee-only), `AsNoTracking()` user role projection (`PERF-2`), and single atomic `SaveChangesAsync()` with `StageLog()` (`PERF-3`).
- **Frontend:** Complete column routing + same-column/terminal guards (`FE-1`), silent background refresh (`FE-2`), single server-side FOMS completion (`FE-3`), and per-task in-flight lock + backend error message surfacing (`FE-4`).

---

## 4. Verification Summary (Phases 2–4)

- **Backend Regression Suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`):** Passed (completed in Phase 2 & Phase 4).
- **Frontend Test Suite & Production Build (`npm --prefix frontend test`, `npm --prefix frontend run build`):** Passed (completed in Phase 3 & Phase 4).
- **Security Audit (`node scripts/generate-security-audit-pdf.mjs`):** Verified 0 new vulnerabilities across all 21 security domains, including FSM integrity and BOLA protection (completed in Phase 4).
- **Performance Benchmark (`node scripts/perf-test-runner.mjs`):** Verified `PATCH /api/Task/{id}/status` DB round-trip reduction (2 commits → 1 atomic commit) and no regression on `/api/Auth/login` or API throughput/latency (completed in Phase 4).
