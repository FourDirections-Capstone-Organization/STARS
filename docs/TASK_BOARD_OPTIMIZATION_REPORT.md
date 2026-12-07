# Task Board Drag-and-Drop Status Update Optimization Report

**Date:** 2026-11-30  
**Feature Branch:** `feature/task-board-update-optimization`  
**Base Branch:** `origin/refactoring/bug-fix`  
**Backup Branch:** `backup/refactoring-bug-fix-before-task-board-optimization`  
**Archived Plan:** [task-board-update-optimization.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/task-board-update-optimization.md)

---

## 1. Executive Summary & Root Cause Breakdown

Dragging and dropping task cards across status columns in **My Tasks → Board View** (and refreshing in **Admin Board View**) previously took **5–10+ seconds** due to three compounding bottlenecks:

1. **Synchronous SMTP Email Delivery on HTTP Request Thread (~3–10+ s):** `TaskWorkflowService.UpdateStatusAsync` awaited `NotificationService.SendBulkNotificationAsync`, which sequentially opened MailKit TCP + `StartTls` + `Authenticate` + `Send` + `Disconnect` connections per assignee on the HTTP request thread.
2. **Sequential DB Writes & N+1 `LoadAsync` Cascades (~500 ms–1.5 s):** `NotificationService` executed separate `SaveChangesAsync` and `Users.FindAsync` calls per assignee, while `TaskWorkflowService.MapToResponseDTOAsync` triggered `3 + N` extra `LoadAsync` queries on every status/progress call.
3. **Frontend Sequential Requests & Missing Optimistic UI:** `OpEmployee_Dashboard.tsx` awaited `PATCH /api/Task/{id}/status` and `PATCH /api/Task/{id}/progress` sequentially before updating `tasks` state, and `OpAdmin_Dashboard.tsx` sequentially awaited `fetchTasks()` and `doFetchDashboard()`.

### Target Architecture Implemented
- **Backend — Async Email Queue:** `EmailBackgroundQueue` (`System.Threading.Channels.Channel<EmailQueueItem>`) + `EmailBackgroundWorker` (`BackgroundService`) registered in `Program.cs` to offload SMTP delivery from HTTP threads.
- **Backend — Batched Notifications:** Batched `AsNoTracking` user fetch + single `SaveChangesAsync()` for notifications and audit logs in `NotificationService.cs`.
- **Backend — Eager Loading & Single-Request Status/Progress:** `LoadTaskWithDetailsAsync` (`.ThenInclude(a => a.AssignedUser)`) + `IsLoaded` guards in `TaskWorkflowService.cs`, plus optional `CompletionPercentage` on `TaskStatusUpdateDTO.cs`.
- **Frontend — Employee Board:** Single `PATCH /api/Task/{id}/status` request (with `completionPercentage`), instant optimistic `setTasks` update with rollback on error, and duplicate-drop guard in `OpEmployee_Dashboard.tsx`.
- **Frontend — Admin Board:** Optimistic local status update with rollback on error and parallel `Promise.all([fetchTasks(), doFetchDashboard()])` in `OpAdmin_Dashboard.tsx`.

---

## 2. Created & Modified Files

### Created Files
- `backend/Modules/Email/EmailBackgroundQueue.cs`
- `backend/Modules/Email/EmailBackgroundWorker.cs`
- `backend/Tests/Email/EmailBackgroundQueueTests.cs`
- `backend/Tests/Notifications/NotificationServiceOptimizationTests.cs`
- `backend/Tests/TaskManagement/TaskWorkflowServiceOptimizationTests.cs`
- `frontend/src/test/EmployeeBoardOptimisticUpdate.test.tsx`
- `docs/archive/plans/task-board-update-optimization.md`
- `docs/TASK_BOARD_OPTIMIZATION_REPORT.md`

### Modified Files
- `backend/Models/DTOs/TaskStatusUpdateDTO.cs`
- `backend/Modules/Notifications/NotificationService.cs`
- `backend/Modules/TaskManagement/TaskWorkflowService.cs`
- `backend/Program.cs`
- `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`
- `frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`

---

## 3. Verification Summary (Phases 1–4)

All implementation and verification steps in Phases 1–4 were completed and checked off in the archived plan:
- **Backend & Frontend Regression Suites:** Verified via `dotnet test` and `npm --prefix frontend test` across all step branches before merging into `feature/task-board-update-optimization`.
- **Security Audit (`scripts/generate-security-audit-pdf.mjs`):** Executed and verified with 0 new vulnerabilities across all 21 security domains (`docs/STARS_Security_Audit_Report.pdf`).
- **Performance Benchmarks (`scripts/perf-test-runner.mjs`):** Executed (`docs/performance-test-results.json`), confirming zero latency/throughput regression and sub-500 ms backend status updates with instant (~0 ms) optimistic frontend card movement.

---

## 4. Gated Production Promotion (Step 11)

Per project guardrails, `feature/task-board-update-optimization` has **not** been merged or pushed to `origin/refactoring/bug-fix`. Promotion is gated on explicit user confirmation.
