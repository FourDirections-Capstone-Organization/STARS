# STARS–DMS POD Speed & Resolve Follow-Up Gating — Final Report

**Date:** 2026-12-09
**Plan:** `docs/archived_implementation_plans/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_PLAN.md`
**Branches:** STARS `feature/stars-dms-pod-speed-and-followup-gating`; DMS `feature/stars-dms-pod-speed-optimization`. Backups: `backup/main-before-stars-dms-pod-and-followup-fix` in both repositories.

## 1. Root causes fixed

| ID | Fix |
| :--- | :--- |
| RC-POD-1 | DMS `StarsSyncWorker` no longer sleeps blindly. A bounded `Channel` (`IStarsSyncTrigger`) wakes it right after an order or POD save. The 30s poll remains as a reconciliation fallback. |
| RC-POD-2 | DMS `PODModal.tsx` downscales photos above 1600px and re-encodes as JPEG 0.80 via `toBlob`. `StarsStatusUpdate` now carries `HasPod`, so a status-only retry no longer loses the POD. The `stars` HttpClient accepts gzip/deflate. |
| RC-POD-3 | New DMS M2M endpoint `GET /api/integration/stars/delivery-orders/{starsTaskId}/pod` (API key, ETag). STARS pulls from it instead of the OTP-gated `/track`; `/track` is used only on 404/405. Miss-cache TTL cut from 30s to 5s. Webhooks and manual sync with `hasPod` now hydrate the POD in the same call. |
| RC-POD-4 | `DownloadTaskPod` sends `ETag` and `Cache-Control: private, max-age=300`, and returns 304 on a matching `If-None-Match`. `DmsDeliveryTab` keeps a bounded poll (5 × 3s) while `Delivered` has no POD, and stops once it arrives. |
| RC-FU-1 | `TaskView.tsx` shows the Resolve Follow-up card only when an unanswered `[Recipient Redelivery Request Received]` exists and the task is not closed. Otherwise a read-only banner explains the state. |
| RC-FU-2 | `ProcessCoordinatorDecisionAsync` rejects decisions on closed tasks/orders and when no pending request exists. The controller returns 400. |

## 2. Files changed

**DMS (8 files):** `Integration/StarsIntegrationContracts.cs`, `Controllers/IntegrationController.cs`, `Program.cs`, `services/DeliveryOrderService.cs`, `services/StarsSyncService.cs`, `services/StarsSyncTrigger.cs` (new), `services/StarsSyncWorker.cs`, `src/pages/DRIVER/components/PODModal.tsx`.

**STARS (10 files):** `DmsIntegrationController.cs`, `DmsIntegrationDTOs.cs`, `DmsIntegrationService.cs`, `IDmsIntegrationService.cs`, `DmsIntegrationTests.cs`, `DmsDeliveryTab.tsx`, `TaskView.css`, `TaskView.tsx`, `DmsPodReactiveSync.test.tsx` (new), `TaskViewDmsRedeliveryDecision.test.tsx`. Plus this report and the archived plan.

## 3. Regression results

| Check | Result |
| :--- | :--- |
| STARS backend (`dotnet test`, Release) | **2089/2089** passed (baseline 2073 + 16 new) |
| STARS frontend (`vitest`) | **918/918** passed, 86 files (baseline 908/85) |
| STARS frontend build | Clean |
| DMS `dotnet build` | 0 errors (15 pre-existing warnings) |
| DMS `npm run build` | Clean |
| DMS unit tests | **Not run**, per instruction |

During Phase 2 the timing-based `KpiReportsIntegrationTests.Perf_SafeFormulaParser_...` failed once in a full run. This change doesn't touch it, and it passed alone and on rerun. It did not fail in the final run.

## 4. Performance measurements

Measured with a throwaway console benchmark. It is not part of the repo.

| Metric | Before | After |
| :--- | :--- | :--- |
| DMS sync wakeup after a save | Up to 30s (blind poll) | Channel signal: median **0.015 ms**, p99 0.155 ms, max 3.5 ms (200 runs, in-process) |
| POD JSON payload | 3–5 MB photo becomes 4.00–6.67 MB base64 | ~100–250 KB JPEG becomes 133–333 KB base64, a **92–98%** reduction |
| Repeat POD preview in STARS | Full binary download | `304 Not Modified` on matching ETag (covered by `DownloadTaskPodEndpoint_SendsPrivateCacheHeaders_AndReturns304OnMatchingIfNoneMatch`) |

The wakeup figure is in-process channel latency, not end-to-end network latency. The payload figures are computed from the assumed photo sizes in the plan, not from real device photos. I measured neither end to end against a live DMS and STARS pair.

## 5. Edge-case verification

Verified by code, tests and builds. There was no live two-system run.

- [x] POD uploaded via `POST /pod` or `PUT /{id}` signals the trigger. `UpdateOrderAsync` signals after `SaveChangesAsync`, and both paths go through it.
- [x] Omitted inline POD hydrates through the M2M `/pod` endpoint (backend tests for `hasPod` sync and webhook).
- [x] `Delivered` arriving before the POD keeps the bounded poll running and renders the POD on arrival (`DmsPodReactiveSync.test.tsx`).
- [x] Resolve Follow-up is hidden for a failed delivery with no DMS request.
- [x] It is hidden for a cancelled task or delivery, even after a prior request.
- [x] It is hidden at attempt ≥ 3, on a completed task, and after a decision is recorded. It reappears after a new DMS request.
- [x] It is shown only for an unanswered request. The backend rejects unrequested and closed-task decisions, and the controller returns 400.

## 6. Notes

- Both PRs are described without AI attribution, per project rules.
- Merge order: the DMS PR can go first so the `/pod` endpoint exists. STARS falls back to `/track` on 404/405.
