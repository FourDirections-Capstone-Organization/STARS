# STARS–DMS Integration 4: Reuse the Existing Pre-Delivery Task — Report

**Date:** 2026-12-18
**Branch:** `fix/stars-dms-integ4-reuse-predelivery-task` (step branches 1–3 merged)
**Backup branch:** `backup/main-before-stars-dms-integ4-reuse-predelivery`
**Plan:** `docs/archived_implementation_plans/STARS_DMS_INTEG4_REUSE_PREDELIVERY_TASK_PLAN.md`

---

## 1. Summary

When DMS marked a delivery `Failed`, STARS created a second task (`Delivery Follow-up - {Waybill}`) with its own `TaskDeliveryDetail` instead of updating the Pre-Delivery task. Recipient requests and coordinator decisions landed on the copy while the original stayed `Failed` and turned Late. The whole failure → request → decision → redelivery → delivered lifecycle now runs on the **one existing task**. DMS needed no changes: it already sends the Pre-Delivery task ID on `/status` and `/failure-followup`, and accepts any task ID/number in coordinator decisions.

## 2. Root Causes Resolved

| ID | Area | Resolution |
| :-- | :-- | :-- |
| RC-1 | Backend `ProcessFailureFollowUpAsync` | Resolves the existing task (open legacy follow-up, then `StarsTaskId`, then waybill) and updates it in place: detail set to `Failed`/`Returned`, task reopened to `InProgress`, priority escalated, `RevisedDeadline` extended to now + 2 days, `[Failure Follow-up Logged]` / `[Failure Follow-up Update]` / `[Return to Sender]` comments. No `Task`, `TaskAssignment` or `TaskDeliveryDetail` rows are inserted and workload routing is skipped when assignees exist. Autonomous creation remains only for orphan waybills. |
| RC-2 | Backend request/decision | Recipient request matches by `DmsWaybillNo` and reopens a `Completed` + `Failed` task. Coordinator decision accepts an optional `TaskId`; `Approved` sets `DmsStatus = Pending`, clears `DmsFailureReason`, keeps the task `InProgress` and extends `RevisedDeadline` to the redelivery date. The response returns `TaskId`, `UpdatedDmsStatus`, `RevisedDeadline`. |
| RC-3 | Backend sync/expiry | Status updates look up by `TaskId` first, then waybill. `CheckExpiredRedeliveryWindowsAsync` finds reused Pre-Delivery tasks by failed detail + failure comment age (and legacy titles), reads the waybill from the detail, and returns them to sender. |
| RC-4 | Frontend `TaskView.tsx` | `parseDmsFollowUp` recognises reused Pre-Delivery tasks (failed status or Integration 4 comment markers) and keeps failure history after recovery. One shared comment fetch replaces the duplicate `GET /comments`. `handleResolveFollowUp` sends `taskId` and updates status/deadline locally. |

## 3. Files Changed

**Backend:** `Models/DTOs/DmsIntegrationDTOs.cs`, `Modules/DmsIntegration/DmsIntegrationService.cs`, `Tests/DmsIntegration/DmsIntegrationTests.cs`.
**Frontend:** `components/TaskView/TaskView.tsx`, `test/TaskViewDmsRedeliveryDecision.test.tsx`.
**Docs:** the archived plan and this report.

`TaskManager.tsx` and `DmsDeliveryTab.tsx` needed no change (badge stays title-based for legacy tasks; the tab already lists one row per task). No new packages, no migrations, no DMS changes.

## 4. Performance

- Failure webhook: no `INSERT`s for task/assignment/detail and no workload-routing queries when assignees exist.
- Status update and decision lookups hit the `TaskId` key first instead of an `OR` scan.
- `TaskView` makes a single comments request for failed/cancelled delivery tasks (previously two) and no extra delivery-details fetch after approval.

## 5. Edge-Case Verification

| Case | Evidence |
| :-- | :-- |
| Attempt #1 reuses task, no new task | `ProcessFailureFollowUpAsync_UpdatesExistingPreDeliveryTaskInPlace_WhenTaskExists`, `..._MatchesExistingTaskByWaybill_WhenStarsTaskIdIsUnknown` |
| Completed task reopened by request | `Integ4_RedeliveryRequest_ReopensCompletedFailedPreDeliveryTask` (and delivered task ignored: `..._IgnoredForCompletedDeliveredTask`) |
| Request logged on same task; Resolve card only after request | `Integ4_FullLifecycle_StaysOnSinglePreDeliveryTask`; frontend "hides Resolve Follow-up until a request arrives" |
| Approval: Pending, reason cleared, deadline extended, `taskId` sent | `Integ4_FullLifecycle_...`; frontend "sends taskId + waybillNo ... updates the same task in place" |
| In Transit → Delivered completes same task, one row | `Integ4_FullLifecycle_...` (1 task, 1 detail) |
| Attempt #2 → Update comment, Urgent, 1 task | `Integ4_SecondFailure_AppendsUpdate_EscalatesPriority_AndKeepsSingleTask` |
| Attempt #3 → Returned/Completed, RTS to DMS | `Integ4_ThirdFailure_ReturnsToSender_OnSamePreDeliveryTask` |
| 2-day window expiry, protects requested/fresh | `Integ4_ExpiredWindow_ReturnsReusedPreDeliveryTask_ButProtectsRequestedOne` |
| Cancelled order rejects decision | `CoordinatorDecision_RejectedWhenOrderCancelledCommentExists`, `..._RejectedOnCancelledOrClosedFollowUp_...` |
| Orphan waybill autonomous creation | `ProcessFailureFollowUpAsync_CreatesAutonomousTask_WhenNoStarsTaskExistsForWaybill` |
| Legacy `Delivery Follow-up` task | `Integ4_FailureOnLegacyOpenFollowUp_StillAppendsToLegacyTask`, `ProcessFailureFollowUpAsync_AppendsRemark_WhenOpenFollowUpAlreadyExists` |
| Normal In Transit task hides follow-up UI; single comments request | Frontend tests "does not show the follow-up section on a normal In Transit..." and "opens a failed delivery task with a single comments request" |

## 6. Test Results

| Suite | Baseline | Final |
| :-- | :-- | :-- |
| Backend (`Backend.Tests`, Release) | 2,243 passed | **2,252 passed, 0 failed** |
| Frontend (`vitest run`) | 1,053 passed, 1 failed | 1,058 passed, 1 failed (5 new tests) |
| Frontend `npm run build` | — | passes |

The one frontend failure is `DeliveryAnalyticsClickThrough.test.tsx`, pre-existing and unrelated (identical on baseline). DMS unit tests were intentionally not run.
