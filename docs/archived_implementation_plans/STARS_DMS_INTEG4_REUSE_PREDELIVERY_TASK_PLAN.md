# Implementation Plan: STARS–DMS Integration 4 — Reuse Existing Pre-Delivery Task Instead of Creating Duplicate Follow-Up Tasks

**Status:** COMPLETED — all phases executed and verified (2026-12-18)  
**Problem Statement:**  
In STARS–DMS Integration 4 (Failed Delivery / Redelivery Follow-Up), when DMS marks a delivery as `Failed` and triggers the failure follow-up webhook (`POST /api/integration/dms/failure-followup`), STARS creates a **brand-new task** (`Delivery Follow-up - {WaybillNo}`) and a duplicate `TaskDeliveryDetail` instead of updating the **existing Pre-Delivery task** in-place. When the recipient later requests redelivery and the Coordinator accepts/approves it in STARS, the Follow-Up task receives the decision and subsequent updates while the original Pre-Delivery task stays stuck in `Failed` and becomes **Late** (overdue), creating task duplication and status discrepancies.

**Goal:**  
Stop creating duplicate `Delivery Follow-up` tasks when an existing STARS Pre-Delivery / delivery task already exists for the order (`StarsTaskId` or `WaybillNo`). Instead, update the **existing Pre-Delivery task** in-place through the entire failure → recipient request → coordinator decision → redelivery → delivered lifecycle so it stays seamlessly in sync with DMS, without breaking any existing Integration 4 rules or guards.

**Scope:**  
- **STARS (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`)** — Fullstack alignment across `DmsIntegrationService.cs`, `DmsIntegrationDTOs.cs`, `TaskView.tsx`, `TaskManager.tsx`, and unit/component tests.
- **DMS (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Delivery_System_Capstone`)** — **Zero code changes required.** Verified against DMS's `DeliveryOrderController.cs`, `DeliveryOrderService.cs`, `IntegrationController.cs`, and `StarsSyncService.cs`: DMS already sends `StarsTaskId = link.StarsTaskId` (the existing Pre-Delivery task ID) on both `/status` and `/failure-followup`, and `ApplyCoordinatorDecisionAsync` accepts any `followupTaskId`/`followupTaskRef` (including the existing Pre-Delivery task's ID and `TaskNumber`).
- **Zero new NuGet/npm packages and zero database schema migrations.**

---

### Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, all backup, feature, and step branches are branched directly from `origin/main`. Because DMS requires no code changes, only STARS branches/PR are needed (if any unexpected DMS change is discovered during execution, follow the exact same `backup/main-before-...` + `fix/...` + `gh pr create` workflow for DMS).

| Repository | Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-stars-dms-integ4-reuse-predelivery` | `fix/stars-dms-integ4-reuse-predelivery-task` | `step-1-backend-in-place-followup-and-sync`, `step-2-frontend-predelivery-followup-ui-and-perf`, `step-3-verification-archive-report-and-pr` |
| **DMS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Delivery_System_Capstone`) | `origin/main` | *(No DMS code changes required)* | *(No DMS code changes required)* | *(None)* |

---

## 1. Guardrails & Execution Rules

- **Minimal, Straightforward, Optimal Code:** Modify only the necessary Integration 4 service methods, DTO fields, and `TaskView` / `TaskManager` UI helpers. Avoid overengineering, new abstractions, or unrelated refactors.
- **Preserve Working Integration 4 Logic:** Keep all existing verified Integration 4 rules intact:
  - 3 failed attempts → automatic `Return to Sender` sent to DMS and task marked `Completed`.
  - Strict Resolve Follow-up gating (from `STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_PLAN.md`): card shown and API accepted **only** when an unanswered `[Recipient Redelivery Request Received]` exists on a non-cancelled, non-terminal task.
  - Redelivery date must be strictly after today (future date in UTC+8).
  - 2-day redelivery window expiry (`CheckExpiredRedeliveryWindowsAsync`).
  - Backwards compatibility for any legacy `Delivery Follow-up - {Waybill}` tasks already in production DB, and autonomous task creation fallback **only** when a waybill has **no** matching STARS task at all (orphan DMS order).
- **Fullstack Alignment:** Backend response DTOs, status/deadline updates, and comment markers must stay 1:1 connected with `TaskView.tsx` and `DmsDeliveryTab.tsx` so zero manual refresh is needed.
- **Testing Rules:**
  - Run STARS backend regression tests (`dotnet test backend/Tests/Backend.Tests.csproj`) and STARS frontend regression tests (`npm --prefix frontend test -- --run` + `npm --prefix frontend run build`) to confirm prior fixes are not broken (updating only existing tests that explicitly asserted creating a second task when an original task already existed).
  - **DO NOT run DMS unit tests** (slow / explicitly excluded).
  - Verify all edge cases in Phase 3.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the diff, write a concise failure report explaining the errors and root cause, and notify the user so a dedicated session can address it instead of retrying endlessly.
- **Archival, Reporting & PR Rules:**
  - Once all phases are verified and every checkbox is ticked:
    1. Archive this plan to `docs/archived_implementation_plans/STARS_DMS_INTEG4_REUSE_PREDELIVERY_TASK_PLAN.md`.
    2. Create a comprehensive report at `docs/reports/STARS_DMS_INTEG4_REUSE_PREDELIVERY_TASK_REPORT.md` listing all created/modified files, root causes fixed, performance improvements, regression results, and edge-case verification.
    3. Push backup and feature branches to `origin` and open a PR targeting `main` using `gh pr create` with **strictly zero AI attribution** (no mention of Claude, AI, or assistants in commits or PR title/body).

---

## 2. Forensic Root-Cause Analysis & Performance Findings

| ID | Side & Exact Location | Root Cause | Impact |
| :--- | :--- | :--- | :--- |
| **RC-1 (CRITICAL)** | **STARS Backend:** `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (`ProcessFailureFollowUpAsync`, L2960–3298) | When checking for an existing task to update, L2965 explicitly excludes `originalTask` (`t.Id != dto.StarsTaskId`). It then executes the **New Follow-up Task Creation Branch** (L3126–3297), inserting a second `Task` (`Delivery Follow-up - {waybill}`) and a second `TaskDeliveryDetail` for the same waybill, plus running 2–3 Coordinator workload-routing DB queries. | Every failed Pre-Delivery task spawns a duplicate Follow-Up task. DMS status pushes (`StarsTaskId = Pre-Delivery`) and coordinator decisions (`OrderByDescending(CreatedAt)` → Follow-Up task) split across two tasks; the Pre-Delivery task stays stuck in `Failed` and becomes **Late**. |
| **RC-2 (CRITICAL)** | **STARS Backend:** `DmsIntegrationService.cs` (`ProcessRecipientRedeliveryRequestAsync` L3313–3358, `ProcessCoordinatorDecisionAsync` L3404–3453) | 1. `ProcessRecipientRedeliveryRequestAsync` excludes `Completed` tasks (`t.Status != Completed`), which would drop a recipient request if a Pre-Delivery task was still `Completed`.<br/>2. `ProcessCoordinatorDecisionAsync` has no optional `TaskId` lookup, does not clear `DmsFailureReason` / `DmsRawStatus` on `Approved`, does not ensure `task.Status = InProgress`, and does not extend `task.RevisedDeadline` to `dto.RedeliveryDate`. | Reused Pre-Delivery tasks can miss recipient requests or remain flagged **Late** with stale failure reasons even after redelivery is approved for a future date. |
| **RC-3 (HIGH)** | **STARS Backend:** `DmsIntegrationService.cs` (`ProcessStatusUpdateAsync` L1077–1288, `CheckExpiredRedeliveryWindowsAsync` L3539–3609) | 1. `ProcessStatusUpdateAsync` queries `d.TaskId == dto.StarsTaskId \|\| d.DmsWaybillNo == dto.WaybillNo` (non-deterministic if legacy duplicates exist, and prevents optimal PK/FK index seek) and does not clear stale `DmsFailureReason` when status recovers to active/delivered.<br/>2. `CheckExpiredRedeliveryWindowsAsync` filters only `t.Title.StartsWith("Delivery Follow-up - ") && t.CreatedAt <= cutoff` and parses waybill from `Title`, which misses reused `[Pre-Delivery]` tasks. | Split-brain sync on legacy duplicates, stale failure reasons after recovery, and skipped 2-day window expirations on reused Pre-Delivery tasks. |
| **RC-4 (CRITICAL)** | **STARS Frontend:** `frontend/src/components/TaskView/TaskView.tsx` (`parseDmsFollowUp` L345–435, `fetchFollowUpComments` L781–803 & L1681, `timelineEvents` L900–991, `handleResolveFollowUp` L827–898) | 1. `parseDmsFollowUp` only activates for titles starting with `"Delivery Follow-up - "` or descriptions containing `"Follow-up required for Failed Delivery/Pickup"`. Opening a reused `[Pre-Delivery]` task returns `null`, hiding the entire **DMS Delivery Follow-up** section, timeline, and **Resolve Follow-up** card.<br/>2. `TaskView` calls `GET /api/tasks/{id}/comments` twice on failed/cancelled delivery tasks (L785 and L1681).<br/>3. `handleResolveFollowUp` omits `taskId` and does not update local `deliveryDetail` (`dmsStatus: 'Pending'`) or `task.dueAt` after approval. | Coordinators would not see failure/redelivery controls on the reused Pre-Delivery task, and extra redundant HTTP calls slow down task opening. |

---

## 3. Target Single-Task Lifecycle & Performance Architecture

```mermaid
stateDiagram-v2
    [*] --> PreDeliveryActive: Integration 1 (Pre-Delivery Task T linked to DMS StarsOrderLink)
    PreDeliveryActive --> FailedAwaitingRequest: DMS POST /failure-followup (Attempt 1 or 2)\nUpdates SAME Task T in-place (Status=InProgress, DmsStatus=Failed,\nRevisedDeadline >= now+2d, logs [Failure Follow-up Logged/Update])
    FailedAwaitingRequest --> PendingDecision: DMS POST /redelivery-request\nAppends [Recipient Redelivery Request Received] to SAME Task T
    PendingDecision --> RedeliverySynced: Coordinator Approves on SAME Task T\n(DmsStatus=Pending, DmsFailureReason=null, Status=InProgress,\nRevisedDeadline=RedeliveryDate EOD, sends decision to DMS)
    RedeliverySynced --> FailedAwaitingRequest: Attempt 2 Fails in DMS\nLogs [Failure Follow-up Update] on SAME Task T (Priority=Urgent)
    RedeliverySynced --> DeliveredCompleted: DMS POST /status (In Transit -> Delivered + POD)\nUpdates SAME Task T to Completed with POD
    FailedAwaitingRequest --> ReturnedCompleted: Attempt >= 3 OR 2-Day Window Expired\n(DmsStatus=Returned, Status=Completed, sends RTS to DMS)
    PendingDecision --> ReturnedCompleted: Coordinator Rejects / Return to Sender\n(DmsStatus=Returned/Rejected, Status=Completed, sends RTS to DMS)
```

### Concrete Performance Optimizations
1. **~50–65% fewer DB operations per failure webhook (`ProcessFailureFollowUpAsync`):** Updating the existing Pre-Delivery task in-place eliminates 3 `INSERT`s (`Task`, `TaskAssignment`, `TaskDeliveryDetail`) and skips 2–3 Coordinator workload-routing queries whenever the existing task already has assignees.
2. **Indexed PK/FK lookup instead of `OR` scans (`ProcessStatusUpdateAsync` & `ProcessCoordinatorDecisionAsync`):** Match by `TaskId` first (indexed FK) before falling back to `DmsWaybillNo`, eliminating non-deterministic `OR` lookups.
3. **Deduplicated comment fetch in `TaskView.tsx`:** Share a single `GET /api/tasks/{id}/comments` response between delivery-detail enrichment and `followUpComments` (cutting comment network calls in half for failed/cancelled delivery tasks, and making zero calls for non-delivery tasks).
4. **Zero-extra-roundtrip UI update on decision approval:** Return `TaskId`, `UpdatedDmsStatus`, and `RevisedDeadline` in `StarsRedeliveryDecisionResponseDTO` so `TaskView.tsx` updates local state immediately without an extra `GET delivery-details` call.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Point & Baseline Verification
- [x] **Step 0.1:** Verify clean working state and `git fetch origin` in STARS (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`). Confirm DMS (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Delivery_System_Capstone`) is clean and requires no edits.
- [x] **Step 0.2:** Create and push STARS backup branch from `origin/main`:
  - `backup/main-before-stars-dms-integ4-reuse-predelivery`
- [x] **Step 0.3:** Create and push STARS feature branch from `origin/main`:
  - `fix/stars-dms-integ4-reuse-predelivery-task`
- [x] **Step 0.4:** Record STARS baseline test pass counts:
  - `dotnet test backend/Tests/Backend.Tests.csproj`
  - `npm --prefix frontend test -- --run`
  *(Per rules: do NOT run DMS unit tests.)*
  - **Recorded baseline (2026-12-18):** backend 2,243 passed / 0 failed; frontend 1,053 passed / 1 failed (`DeliveryAnalyticsClickThrough.test.tsx`, pre-existing, untouched code).

---

### Phase 1: STARS Backend — In-Place Pre-Delivery Task Updates, Sync Alignment & Perf (`step-1-backend-in-place-followup-and-sync`)
- [x] **Step 1.1 (Branch):** Create branch `step-1-backend-in-place-followup-and-sync` from `fix/stars-dms-integ4-reuse-predelivery-task`.
- [x] **Step 1.2 (DTO Contract — `backend/Models/DTOs/DmsIntegrationDTOs.cs`):**
  - Add optional `public Guid? TaskId { get; set; }` to `StarsRedeliveryDecisionDTO` (backwards-compatible for callers sending only `WaybillNo`).
  - Add optional `public Guid? TaskId { get; set; }`, `public string? UpdatedDmsStatus { get; set; }`, and `public DateTime? RevisedDeadline { get; set; }` to `StarsRedeliveryDecisionResponseDTO` so the frontend updates immediately without an extra fetch.
- [x] **Step 1.3 (Reuse Existing Task in `ProcessFailureFollowUpAsync` — `backend/Modules/DmsIntegration/DmsIntegrationService.cs`):**
  - Look up the existing STARS task deterministically:
    1. First by `dto.StarsTaskId` (when `!= Guid.Empty`), with `Assignments` included.
    2. Otherwise by `TaskDeliveryDetails` matching `dto.WaybillNo` (preferring non-cancelled, non-legacy-duplicate Pre-Delivery task, then most recent open task).
    3. Fallback to legacy open `Title.StartsWith("Delivery Follow-up - " + dto.WaybillNo)` task.
  - **When an existing task is found (`targetTask != null`):** **DO NOT create a new task or duplicate `TaskDeliveryDetail`!**
    - Ensure a `TaskDeliveryDetail` exists on `targetTask` (reuse existing `detail`, or attach one to `targetTask` if absent).
    - **If `dto.AttemptCount >= 3`:** Update `targetTask` (`PriorityLevel = Urgent`, `Status = Completed`, `UpdatedAt = now`), update `detail` (`DmsStatus = "Returned"`, `DmsRawStatus = "Returned"`, `DmsFailureReason = dto.FailureReason`, `DmsLastSyncedAt = dto.Timestamp`), add `[Return to Sender]` comment on `targetTask`, call `SendRedeliveryDecisionToDmsAsync(..., followupTaskId: targetTask.Id.ToString(), followupTaskRef: targetTask.TaskNumber)`, and return `FollowUpTaskId = targetTask.Id`, `ActionTaken = "ReturnToSender"`.
    - **If `dto.AttemptCount < 3`:**
      - Update `detail`: `DmsStatus = "Failed"`, `DmsRawStatus = dto.FailureType`, `DmsFailureReason = dto.FailureReason`, `DmsLastSyncedAt = dto.Timestamp`, `SyncStatus = "Synced"`, and driver fields if provided.
      - Update `targetTask` in-place: transition `Status` to `TaskStatus.InProgress` (if `Completed` or `NotStarted`; never overwrite `Cancelled`), escalate `PriorityLevel` (`Urgent` if `AttemptCount > 1`, else at least `High`), and extend `RevisedDeadline` to `now.AddDays(2)` if `(targetTask.RevisedDeadline ?? targetTask.Deadline) < now.AddDays(2)` so the task does not become falsely Late during the 2-day redelivery window.
      - Preserve existing assignees (skipping workload-routing queries when already assigned); only run Coordinator workload routing if `targetTask.Assignments` is empty.
      - Check via lightweight `AnyAsync` if `targetTask` already has a `[Failure Follow-up Logged]` comment: log `[Failure Follow-up Logged] ...` on the first failure, or `[Failure Follow-up Update] ...` on subsequent failures.
      - Send notification to assigned Coordinator(s) referencing `targetTask.Id` and log audit entry.
      - Return `FollowUpTaskId = targetTask.Id`, `ActionTaken = hasPriorFailure ? "AddedRemark" : "UpdatedExistingTask"`.
  - **When NO existing STARS task exists (`targetTask == null`, orphan DMS order):** Keep the existing autonomous single-task creation fallback so unmatched DMS orders are still tracked without dropping events.
- [x] **Step 1.4 (Align Redelivery Request, Coordinator Decision, Status Sync & Expiry Window — `DmsIntegrationService.cs`):**
  - **`ProcessRecipientRedeliveryRequestAsync`:** Match by `TaskDeliveryDetails.DmsWaybillNo == dto.WaybillNo` (preferring non-cancelled tasks; if matched task was `Completed` with `DmsStatus == "Failed"`, reopen to `InProgress`) before falling back to legacy `Title.StartsWith("Delivery Follow-up - ")`. Append `[Recipient Redelivery Request Received]` comment to that task.
  - **`ProcessCoordinatorDecisionAsync`:**
    - Resolve task by `dto.TaskId` first (indexed FK lookup) when provided, else by `DmsWaybillNo` (preferring open/non-cancelled task), else legacy title prefix.
    - Keep `GetRedeliveryDecisionBlockReasonAsync` guard intact (rejecting unrequested, cancelled, completed, returned, delivered, or duplicate decisions).
    - When `Decision == "Approved"`: set `detail.DmsStatus = "Pending"`, `detail.DmsRawStatus = "Pending"`, `detail.DmsFailureReason = null`, ensure `task.Status = TaskStatus.InProgress`, and if `dto.RedeliveryDate.HasValue` and `(task.RevisedDeadline ?? task.Deadline).Date < dto.RedeliveryDate.Value.Date`, set `task.RevisedDeadline = DateTime.SpecifyKind(dto.RedeliveryDate.Value.Date.AddDays(1).AddTicks(-1), DateTimeKind.Utc)`.
    - Return `TaskId = task?.Id`, `UpdatedDmsStatus = detail?.DmsStatus`, `RevisedDeadline = task?.RevisedDeadline` in the response DTO.
  - **`ProcessStatusUpdateAsync`:**
    - Prioritize `d.TaskId == dto.StarsTaskId` (when `!= Guid.Empty`) before falling back to `d.DmsWaybillNo == dto.WaybillNo` (eliminating `OR` scan / legacy-duplicate ambiguity).
    - When `normStatus` transitions to an active or delivered state (`pending`, `assigned`, `picked up`, `for pickup`, `in transit`, `out for delivery`, `dispatched`, `processing`, `delivered`, `completed`), clear stale `detail.DmsFailureReason = null` if `dto.FailureReason` is empty.
  - **`CheckExpiredRedeliveryWindowsAsync`:**
    - Find open tasks with `TaskDeliveryDetail.DmsStatus == "Failed"` whose latest `[Failure Follow-up Logged]` / `[Failure Follow-up Update]` comment is `<= cutoff` (and no `[Recipient Redelivery Request Received]` or `[Coordinator Decision: Approved]` comment after that failure), plus legacy `Delivery Follow-up - ` tasks.
    - Resolve `waybillNo` from `TaskDeliveryDetail.DmsWaybillNo` first (fallback to title), mark `detail.DmsStatus = "Returned"` and `task.Status = Completed`, and send `Return to Sender` to DMS.
- [x] **Step 1.5 (Backend Unit & Regression Tests — `backend/Tests/DmsIntegration/DmsIntegrationTests.cs`):**
  - Update `ProcessFailureFollowUpAsync_CreatesNewFollowUpTask_WhenNoExistingFollowUpExists` → split/verify **both**:
    1. When an existing Pre-Delivery task exists (matched by `StarsTaskId` or `WaybillNo`), `ProcessFailureFollowUpAsync` **updates that exact task in-place** (`FollowUpTaskId == originalTask.Id`, total task count unchanged, `TaskDeliveryDetails` count unchanged, `DmsStatus == "Failed"`, `Status == InProgress`, `RevisedDeadline >= now+2d`, `[Failure Follow-up Logged]` comment added).
    2. When NO STARS task exists for the waybill (orphan DMS order), autonomous task creation still works.
  - Add end-to-end backend lifecycle tests covering:
    - Full single-task cycle: Pre-Delivery task → Failure #1 (reused in-place) → Recipient Redelivery Request (logged on same task) → Coordinator Approves with future date (same task `DmsStatus = "Pending"`, `DmsFailureReason = null`, `RevisedDeadline` extended, `Status = InProgress`) → DMS Status `In Transit` → DMS Status `Delivered` (same task `Status = Completed`, zero duplicate tasks).
    - Attempt #2 failure on reused Pre-Delivery task → appends `[Failure Follow-up Update]`, escalates priority to `Urgent`, still 1 task.
    - Attempt #3 failure on reused Pre-Delivery task → marks same task `Completed`, `DmsStatus = "Returned"`, sends `Return to Sender` to DMS, still 1 task.
    - `CheckExpiredRedeliveryWindowsAsync` expires a reused `[Pre-Delivery]` task whose failure comment is > 2 days old without a redelivery request, while protecting one with an active request/approval.
  - Run `dotnet test backend/Tests/Backend.Tests.csproj` — all tests must pass.
  - Commit and merge `step-1-backend-in-place-followup-and-sync` into `fix/stars-dms-integ4-reuse-predelivery-task`.
  - **Result:** backend 2,252 tests (9 new/updated), 2,251 passed; the 1 failure is `GroqTaskSuggestionServiceTests.SuggestTaskTextAsync_CacheHitPerformance_StaysWithinBudget` (50 ms timing test, unrelated, passes alone).
  - **Implementation notes:** an open legacy `Delivery Follow-up - {waybill}` task still takes precedence over the `StarsTaskId` link (backwards compatibility). `ProcessStatusUpdateAsync` already overwrites `DmsFailureReason` with the payload value on every webhook, so stale reasons clear without extra code.

---

### Phase 2: STARS Frontend — Follow-Up UI on Reused Pre-Delivery Tasks & Comment-Fetch Optimization (`step-2-frontend-predelivery-followup-ui-and-perf`)
- [x] **Step 2.1 (Branch):** Create branch `step-2-frontend-predelivery-followup-ui-and-perf` from `fix/stars-dms-integ4-reuse-predelivery-task`.
- [x] **Step 2.2 (Recognize Reused Pre-Delivery Tasks in `TaskView.tsx` — `frontend/src/components/TaskView/TaskView.tsx`):**
  - Extend `parseDmsFollowUp(title, desc, deliveryDetail, comments?)` so it activates not only for legacy `Delivery Follow-up - ` titles, **but also** for any existing Pre-Delivery / DMS delivery task that has:
    - `deliveryDetail?.dmsStatus` / `dmsRawStatus` indicating `Failed` (or `Returned` with failure history), **OR**
    - Any Integration 4 comment marker in `comments` (`[Failure Follow-up Logged]`, `[Failure Follow-up Update]`, `[Recipient Redelivery Request Received]`, `[Coordinator Decision:`, `[Return to Sender]`).
  - Extract initial `failureType`, `failureReason`, `attemptCount`, and `driverDisplay` from the `[Failure Follow-up Logged]` comment when `task.taskDescription` is a Pre-Delivery description (so stats banner and timeline remain accurate even after `dmsStatus` recovers from `Failed` to `Pending` / `In Transit` / `Delivered`).
  - Deduplicate comment fetching in `TaskView.tsx`: fetch `/api/tasks/${task.taskId}/comments` **once** when a delivery task is loaded (feeding both `followUpComments` and the cancellation/failure reason fallback), eliminating the duplicate HTTP request on failed/cancelled delivery tasks.
  - Update `handleResolveFollowUp`:
    - Include `taskId: task.taskId` in the `POST /api/integration/dms/redelivery-decision` payload.
    - On `Approved` success, immediately update local `deliveryDetail` (`dmsStatus: res.data?.data?.updatedDmsStatus || 'Pending'`, `dmsRawStatus: 'Pending'`, `dmsFailureReason: undefined`) and propagate `revisedDeadline` / `taskStatus: 'InProgress'` via `onUpdate` so the UI reflects the synced status and extended deadline immediately with zero extra fetch.
- [x] **Step 2.3 (Task List Badge Alignment — `frontend/src/components/TaskManager/TaskManager.tsx` & `DmsDeliveryTab.tsx`):**
  - Verify `isFollowUpTask` in `TaskManager.tsx` preserves legacy badge behavior without breaking existing tests, and ensure `DmsDeliveryTab.tsx` displays the single Pre-Delivery task cleanly as it transitions `Failed` → `Pending` → `In Transit` → `Delivered` (no duplicate waybill rows).
- [x] **Step 2.4 (Frontend Tests — `frontend/src/test/TaskViewDmsRedeliveryDecision.test.tsx` & `TaskViewDmsFailureFollowUp.test.tsx`):**
  - Add focused tests verifying:
    1. A `[Pre-Delivery]` task with `dmsStatus: 'Failed'` and `[Failure Follow-up Logged]` comment renders the **DMS Delivery Follow-up** section and timeline, while hiding **Resolve Follow-up** until `[Recipient Redelivery Request Received]` arrives.
    2. When `[Recipient Redelivery Request Received]` arrives on that `[Pre-Delivery]` task, **Resolve Follow-up** appears; submitting `Approved` sends `taskId` + `waybillNo`, updates status to `Pending` in-place, and hides the Resolve card (`Decision Recorded`).
    3. A normal `[Pre-Delivery]` task with `dmsStatus: 'In Transit'` and no failure comments does **NOT** show the DMS Delivery Follow-up section.
    4. Opening a failed delivery task issues only **1** `GET /api/tasks/{id}/comments` request (no duplicate call).
  - Run `npm --prefix frontend test -- --run` and `npm --prefix frontend run build` — all tests and build must pass.
  - Commit and merge `step-2-frontend-predelivery-followup-ui-and-perf` into `fix/stars-dms-integ4-reuse-predelivery-task`.
  - **Result:** frontend 1,059 tests (5 new), 1,058 passed; the 1 failure is the pre-existing `DeliveryAnalyticsClickThrough.test.tsx` (same as baseline); `npm run build` passes.
  - **Implementation notes:** `TaskView.tsx` fetches comments through one shared `loadTaskComments` (in-flight sharing plus a 5 s reuse window, forced after a decision), used by both the follow-up timeline and the cancellation-reason fallback. `TaskManager.isFollowUpTask` and `DmsDeliveryTab.tsx` needed no change: the badge stays title-based for legacy tasks and the tab lists one row per task. The 3 existing decision-payload assertions now include `taskId`.

---

### Phase 3: Full Verification, Edge-Case Matrix, Archival, Report & PR (`step-3-verification-archive-report-and-pr`)
- [x] **Step 3.1 (Regression Verification — STARS Only):**
  - Run full STARS backend test suite: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`.
  - Run full STARS frontend test suite (`npm --prefix frontend test -- --run`) and production build (`npm --prefix frontend run build`).
  - *(Do NOT run DMS unit tests.)*
- [x] **Step 3.2 (Edge-Case Verification Matrix):**
  - [x] Pre-Delivery task fails (Attempt #1) → **no new task created**; existing Pre-Delivery task updated to `Failed` / `InProgress`, deadline extended to 2-day window, `[Failure Follow-up Logged]` comment appended.
  - [x] Pre-Delivery task was `Completed` before failing → still matched by `StarsTaskId`/`WaybillNo` and reopened to `InProgress` (not duplicated, not missed by `/redelivery-request`).
  - [x] Recipient redelivery request arrives → logged on the same Pre-Delivery task; Resolve Follow-up card appears ONLY after request arrives.
  - [x] Coordinator approves redelivery → same Pre-Delivery task updated to `DmsStatus = "Pending"`, `DmsFailureReason = null`, `RevisedDeadline` extended to scheduled date (not Late), decision dispatched to DMS with Pre-Delivery `TaskId`/`TaskNumber`.
  - [x] DMS pushes subsequent `In Transit` → `Delivered` + POD → same Pre-Delivery task updates seamlessly to `Completed` with POD; zero duplicate rows in `DmsDeliveryTab`.
  - [x] Attempt #2 fails on same Pre-Delivery task → appends `[Failure Follow-up Update]`, escalates priority to `Urgent`, still 1 task.
  - [x] Attempt #3 fails on same Pre-Delivery task → marks same task `Completed`, `DmsStatus = "Returned"`, sends `Return to Sender` to DMS, still 1 task.
  - [x] 2-day redelivery window expires on failed Pre-Delivery task with no request → `CheckExpiredRedeliveryWindowsAsync` marks it `Returned`/`Completed` and notifies DMS.
  - [x] Order cancelled in DMS → Resolve Follow-up hidden and backend rejects `/redelivery-decision` with `400`.
  - [x] Orphan DMS waybill with no existing STARS task → autonomous task creation fallback still succeeds cleanly.
  - [x] Legacy `Delivery Follow-up - {waybill}` tasks already in DB → continue to render and resolve without regression.
- [x] **Step 3.3 (Archive Plan & Write Comprehensive Report):**
  - Tick all completed checkboxes in this plan and archive it to `docs/archived_implementation_plans/STARS_DMS_INTEG4_REUSE_PREDELIVERY_TASK_PLAN.md`.
  - Create comprehensive final report at `docs/reports/STARS_DMS_INTEG4_REUSE_PREDELIVERY_TASK_REPORT.md` containing modified/created files, root causes fixed, performance improvements, regression counts, and edge-case results.
- [x] **Step 3.4 (Push & Create PR via `gh`):**
  - Push `backup/main-before-stars-dms-integ4-reuse-predelivery` and `fix/stars-dms-integ4-reuse-predelivery-task` to `origin`.
  - Create PR targeting `main` in STARS using `gh pr create` with **strictly zero AI attribution** in commits, title, or body.

---

### Phase 3 Results (2026-12-18)
- **Backend (Release):** 2,252 passed / 0 failed (baseline 2,243; +9 new/updated Integration 4 tests).
- **Frontend:** 1,058 passed / 1 failed — the pre-existing `DeliveryAnalyticsClickThrough.test.tsx` (identical to baseline, untouched code). `npm run build` passes.
- **Edge-case matrix:** every row is covered by an automated test (see the report, section 5). DMS unit tests were not run; DMS needed no changes.
