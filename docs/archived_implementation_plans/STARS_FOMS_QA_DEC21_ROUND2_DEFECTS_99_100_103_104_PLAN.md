# Implementation Plan: STARS ↔ FOMS QA Dec 21 (Round 2) — Defects #99, #100, #103, #104 & Integ 1 PDF Parity + Performance Optimization

> **Status:** Complete (2026-12-21). All phases done. FOMS commits `747f44cf` (fixes) and `eb4a1494` (tests), PR [#42](https://github.com/crystalyjoyce/FOMS-System-Repository/pull/42). STARS commits `b6e07cd`, `3829a8a`, `78186ee`, `69393bf`, `579a01a` (fixes; `579a01a` adds the migration) and `da697ea` (tests), plus this archive and the report, in the STARS PR `fix/stars-foms-qa-dec21-r2-defects-99-100-103-104-and-perf` → `main`.  
> **STARS Target Base Branch:** `origin/main`  
> **STARS Backup Branch:** `backup/main-before-stars-foms-qa-dec21-r2-fix`  
> **STARS Feature Branch:** `fix/stars-foms-qa-dec21-r2-defects-99-100-103-104-and-perf`  
> **FOMS Target Base Branch:** `origin/develop`  
> **FOMS Backup Branch:** `backup/develop-before-foms-stars-qa-dec21-r2-fix`  
> **FOMS Feature Branch:** `fix/foms-stars-qa-dec21-r2-integ-1-3-4-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_REPORT.md`

---

## 1. Stack & Verification Commands

| Repo | Stack | Build / Typecheck / Lint | Tests |
| :--- | :--- | :--- | :--- |
| **STARS** | .NET 9 / C# (`STARS.sln`), React 18 + TypeScript + Vite 8 (`frontend`, npm) | `dotnet build backend/Backend.csproj` · `npm run build` (in `frontend`) | `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName!~Dms"` · `npm test` (in `frontend`) |
| **FOMS** | .NET 9 / C# (`FOMS.sln`), React 19 + TypeScript + Vite 8 (`foms-frontend`, npm) | `dotnet build foms-backend/FOMS.Api/FOMS.Api.csproj` · `npm run build` · `npm run lint` (in `foms-frontend`) | `dotnet test foms-backend/FOMS.Tests/FOMS.Tests.csproj` · `npm test` (in `foms-frontend`) |

---

## 2. Historical Context & Verified Root Cause Analysis

### Recent Commits & Context
- **STARS:** `73e11f6`, `ca518c9`, `f26a898`, `7062ec3` (Dec 21 Round 1 — closed #97, #98, #102; added `CollectionAlert` marker protection, test-data cleanup, and complete client reconciliation).
- **FOMS:** `1ba494e4`, `ac048c36` (Dec 21 Round 1 — authoritative live AR feed, forced AR re-push, Payment Summary separate rows, full client sync).
- Re-testing on 2026-12-21 confirmed Integration 5 passes on both systems, Integration 1 & 2 pass with two new STARS UI requests (#103, #104) plus an Integ 1 PDF layout mismatch, while Integrations 3 (#99) and 4 (#100) still fail due to the exact root causes verified below.

### Verified Root Causes

#### 1. Integration 1 — STARS Defect #103 (`Opened`) + Invoice PDF Format Parity
- **A. Missing "Completed Endorsements" Section (`STARS`):**
  - `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx` (lines 564–572, 856–873) only has two sub-tabs: `Awaiting STARS Task` and `Active Endorsement Tasks`. Endorsed/completed records remain inside `Active Endorsement Tasks` instead of automatically transferring to a dedicated **Completed Endorsements** section.
- **B. Different Invoice PDF Format Reflected in STARS (`FOMS`):**
  - FOMS's UI invoice renderer (`foms-frontend/src/components/InvoiceDocument.tsx`, lines 340–560) produces the official branded Speedex invoice layout (centered header `Speedex Courier & Forwarder, Inc.`, `123 Rizal St, Brgy. Poblacion, Cebu City`, `APPROVED` / `PAID` / `SENT` badge, `INVOICE`, two-column invoice metadata + `Bill To:`, dashed-border waybill table with `Waybill No.`, `Item / Order`, `Delivery Date`, `Qty / Chargeable Wt.`, `Base Freight`, `Valuation + ODA`, `VAT`, `Fuel Surcharge`, `Line Total`, per-waybill `Computation breakdown` box, right-aligned `Subtotal / VAT (12%) / Surcharge (12%) / Total`, and `Thank you!` + `Authorized Signatory` footer).
  - FOMS backend's `foms-backend/FOMS.Application/Services/InvoicePdfBuilder.cs` (lines 1–146, invoked by `StarsIntegrationService.RequestInvoiceEndorsementAsync` and `GenerateInvoicePdfAsync`) generates a plain single-column Helvetica text PDF (`SPEEDEX / FOMS OFFICIAL SALES INVOICE`), which is why QA sees a different file layout on STARS's side even though the invoice details match.

#### 2. Integration 2 — STARS Defect #104 (`Opened`: Remove `Invoice Status` Column)
- `frontend/src/components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx` (lines 1495–1535) renders an unnecessary `<th>Invoice Status</th>` column and `<td>` cell in the `Recent Invoices` table.

#### 3. Integration 3 — STARS Defect #99 (`Reopened`) + FOMS QA Report (Observed Issues 1 & 2)
- **A. Completed Collection Alert Remains in "Awaiting STARS Task" (`STARS`):**
  1. `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`SendCollectionOutcomeAsync`, lines 1124–1188) marks the STARS task `Completed` and logs the `[Collection Outcome]` comment, **but never clears `FomsClientFinancialStatuses.InvoiceStatus == "CollectionAlert"`**.
  2. `backend/Controllers/FomsIntegrationController.cs` (`LinkTaskToCollection`, line 715) only clears the first matching row (`FirstOrDefaultAsync`) rather than all matching rows for that invoice, and tasks completed directly without `LinkTaskToCollection` leave the marker set.
  3. In `GetAllCollectionAlerts` (lines 628–630), any row with `InvoiceStatus == "CollectionAlert"` unconditionally bypasses `closedLinkedInvoiceNumbers`, causing the completed invoice to appear in **both** `Awaiting STARS Task` and `Completed Collection Routes` simultaneously.
- **B. Collection Outcome & "Settled" Status Not Transmitted / Reflected in FOMS (`STARS` ↔ `FOMS`):**
  1. **STARS `TaskView.tsx` fake quick-action buttons (lines 3318–3345):** `Mark Settled`, `Promised Payment`, and `Log Call Attempt` only call `toastSuccess(...)` — they **never invoke** `POST /api/foms-integration/tasks/{taskId}/collection-outcome`, never complete the task, and never send a callback to FOMS. That is why QA marking `INV-2026-6117` as Settled in STARS left FOMS showing `Pending Endorsement`, `Coordinator: Unassigned`, and `No remarks or follow-up notes recorded yet`.
  2. **STARS Outcome Modal (`TaskView.tsx`, `FomsGraphRoutingPanel.tsx`):** Does not include `"Settled"` as an explicit outcome option.
  3. **FOMS `ProcessCollectionOutcomeAsync` (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`, lines 1291–1505):**
     - Only handles `"Promised to Pay"` and `"Disputed"` on `invoice` / `ar`; ignores `"Settled"`.
     - Persists `StarsCollectionTasks` and `InvoiceFollowUpLogs` only to `_fomsDb` (SQL Server) inside a swallowed `try/catch`; if `_fomsDb` is unavailable or fails, the outcome only exists in `_context.AuditLogs` (`Action = "STARS_COLLECTION_OUTCOME_RECORDED"`).
  4. **FOMS `GetStarsAccountsReceivable` (`foms-backend/FOMS.Api/Controllers/IntegrationController.cs`, lines 1140–1245) & `ResolveLiveArStatus` (lines 871–885):**
     - Only reads outcomes from `_fomsDb.StarsCollectionTasks` and `_fomsDb.InvoiceFollowUpLogs`, never falling back to `_context.AuditLogs` (`STARS_COLLECTION_OUTCOME_RECORDED`).
     - `ResolveLiveArStatus` returns `"Pending Endorsement"` whenever `inv.ReceivedDate == null && DocumentStatus in {"Approved","Sent"}` even after STARS reports outcome `"Settled"`.

#### 4. Integration 4 — STARS Defect #100 (`Reopened`) + FOMS QA Report (`Failed`)
- **Observed Mismatch:** Total count matches (172), but FOMS shows **169 Active / 3 Inactive** while STARS shows **167 Active / 5 Inactive**.
- **Verified Root Cause:**
  - FOMS `ClientsController.GetClients()` (line 246) returns `status = c.Status ?? "Active"`, and `foms-frontend/src/pages/ClientManagement.tsx` (lines 2509–2510) counts Active strictly by `(c.status || '').toLowerCase() === 'active'` (and Inactive as `total - active`).
  - Meanwhile, `StarsIntegrationService.GetClientSyncPayloadsAsync()` (line 2266) and `SyncClientToStarsAsync()` (line 2097) override status to `"Inactive"` whenever `c.Archived || !c.IsActive`, even when `c.Status == "Active"` — flipping 2 active clients to `Inactive` in STARS.
  - Additionally, `ClientsController.ArchiveClient` (lines 766–787) toggles `client.Archived` without keeping `client.Status` and `client.IsActive` synchronized.

#### 5. Integration 5 — Passed on Both FOMS and STARS
- No functional changes required; run full regression tests.

---

## 3. Execution Guardrails
- **Minimal & Optimal:** No new NuGet/npm packages, no database schema migrations, surgical diffs only.
  - *Exception approved by the user (2026-12-21):* one additive STARS migration, `20261221064611_AddCollectionOutcomeFomsSyncStatus` (3 nullable columns on `TaskFomsCollectionDetails`), to persist the FOMS sync result of collection outcomes (#99). Written idempotently (`ADD COLUMN IF NOT EXISTS`) and mirrored in `DatabaseStartupDdl`, per the repo convention.
- **Performance First:** Single-pass `AsNoTracking()` queries + `O(N + M)` dictionary/hash-set lookups; zero N+1 queries or extra HTTP round trips.
- **Fullstack Alignment:** Every backend DTO/status change is paired 1:1 with its frontend consumer across both repos.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on the same issue, **STOP**, report the exact error, and write a blocker report instead of retrying blindly.
- **Clean Commits & PRs:** Strictly no mention of Claude, AI, or AI assistance in commit messages, PR titles, or PR bodies.
- **Branching & Backup:** Always create and push backup branches from `origin/main` (STARS) and `origin/develop` (FOMS) before branching out feature branches.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Points & Feature Branches
- [x] **0.1** Fetch latest `origin` in both `STARS` and `FOMS-System-Repository`. Confirm whether the Dec 21 Round 1 PRs (`fix/stars-foms-qa-dec21-defects-97-98-100-102-and-perf` and FOMS PR #41) are merged into `origin/main` / `origin/develop` (if not yet merged, confirm with user before branching so Round 1 fixes are preserved).
  - *Done 2026-12-21:* both merged — STARS PR #143 (`3f9e37c`) on `origin/main`, FOMS PR #41 (`2c8c7eee`) on `origin/develop`.
- [x] **0.2** In `STARS`: create and push backup branch `backup/main-before-stars-foms-qa-dec21-r2-fix` from `origin/main`; checkout `fix/stars-foms-qa-dec21-r2-defects-99-100-103-104-and-perf` from `origin/main`.
- [x] **0.3** In `FOMS-System-Repository`: create and push backup branch `backup/develop-before-foms-stars-qa-dec21-r2-fix` from `origin/develop`; checkout `fix/foms-stars-qa-dec21-r2-integ-1-3-4-and-perf` from `origin/develop`.

### Phase 1: FOMS Fullstack Fixes (`FOMS-System-Repository`)
- [x] **1.1 (Integ 1 — Invoice PDF Parity with FOMS `InvoiceDocument.tsx`):**
  - Update `foms-backend/FOMS.Application/Services/InvoicePdfBuilder.cs` (pure PDF 1.4, zero new packages) and `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`RequestInvoiceEndorsementAsync`, `GenerateInvoicePdfAsync`):
    - Fetch linked waybill details (waybill number, delivery date, quantity, actual/chargeable weight, freight, valuation/ODA, VAT, surcharge, line total) in a single `AsNoTracking()` query when available (gracefully falling back to invoice-level summary when waybills are absent).
    - Render the official Speedex FOMS invoice layout matching `InvoiceDocument.tsx` (2nd attached sample PDF): centered company header (`Speedex Courier & Forwarder, Inc.`, `123 Rizal St, Brgy. Poblacion, Cebu City`), status stamp (`APPROVED` / `PAID` / `SENT`), `I N V O I C E` title, two-column metadata (`Invoice #`, `Issue Date`, `Due Date`, `Billing Period`, `Status`, `AR / Payment Status`, `Linked Waybills`) + `Bill To:` block, dashed-border waybill table with `Computation breakdown` section, right-aligned `Subtotal / VAT (12%) / Surcharge (12%) / Total`, and `Thank you!` / `System-generated invoice from Speedex FOMS.` / `Authorized Signatory` footer.
  - *Done (FOMS `747f44cf`):* waybills + effective `ClientRates` load in 2 `AsNoTracking()` queries (rate picked in memory per area, client's own rate first — same precedence as `InvoicesController.GetEffectiveRateAsync`). Multi-page output with repeated table header and `Page i of N`. Totals use the persisted invoice values; amounts print as `PHP` (Type 1 fonts have no ₱ glyph). Surcharge % comes from `invoice.FuelSurchargeRate` (as in the UI), not a fixed 12%. `InvoicesController.GetInvoiceDocument` now serves the same generator, so FOMS and STARS download an identical file.
- [x] **1.2 (Integ 3 — Reliable Collection Outcome Persistence, "Settled" Status & AuditLog Fallback):**
  - Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`ProcessCollectionOutcomeAsync`):
    - Handle `Outcome == "Settled"` (in addition to `"Promised to Pay"`, `"Disputed"`, `"Unreachable"`) by updating `ar.ArStatus = "Settled"` / `ar.CollectionPriority = "Settled - Confirmed by STARS"` in `_fomsDb` and recording `Status = "Completed"`, `Outcome = "Settled"` on `StarsCollectionTasks`.
    - Persist structured outcome metadata in `_context.AuditLogs` (`Action = "STARS_COLLECTION_OUTCOME_RECORDED"`, `EntityId = invoice.Id`) containing `InvoiceNumber`, `Outcome`, `ActionTaken`, `PromisedPaymentDate`, `Notes`, `CoordinatorName`, and `CompletedAt` so outcome data is never lost if `_fomsDb` is unavailable or fails.
  - Update `foms-backend/FOMS.Api/Controllers/IntegrationController.cs` (`GetStarsAccountsReceivable`):
    - Add one batched `AsNoTracking()` query over `_context.AuditLogs` (`Action == "STARS_COLLECTION_OUTCOME_RECORDED"`) into an `O(N + M)` dictionary as a fallback/supplement to `_fomsDb.StarsCollectionTasks` and `_fomsDb.InvoiceFollowUpLogs` (newest timestamp wins).
    - When the latest STARS collection outcome is `"Settled"` (and the invoice is not already `"Paid"`), reflect `status = "Settled"` in the AR Sync Feed item so FOMS no longer displays `"Pending Endorsement"` after STARS marks it Settled (without bypassing Integ 2's payment-validation gate on GL balances).
  - Verify `foms-frontend/src/pages/StarsCollectionWorkflow.tsx`:
    - Ensure `Settled` status renders with a clear badge and that `FOLLOW-UP & OUTCOME` column and `STARS Collection Details` modal (`AR STATUS`, `COORDINATOR`, `REMARKS / FOLLOW-UP OUTCOME`) display `latestOutcome`, `latestActionTaken`, `promisedPaymentDate`, `followUpNotes`, and `coordinatorName` cleanly.
  - *Done (FOMS `747f44cf`):* structured metadata stored as JSON in the existing `AuditLog.AfterValue` column (`Details` stays human-readable; no migration). AR feed merges task / follow-up log / audit sources, newest `CompletedAt` wins; legacy audit rows without JSON fall back to parsing the outcome from `Details`. The `status` query filter now runs after the Settled override. `Settled` added to the success tone in `utils/status.ts`; the AR details modal uses `StatusBadge`; the linked-task coordinator falls back to `coordinatorName`.
- [x] **1.3 (Integ 4 — Exact Active / Inactive Client Status Parity with FOMS Client Management):**
  - Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`:
    - Add a single shared helper `ResolveClientSyncStatus(Client c)` matching `ClientsController.GetClients()` and `ClientManagement.tsx` 1:1: `string.Equals((c.Status ?? "Active").Trim(), "Active", StringComparison.OrdinalIgnoreCase) ? "Active" : "Inactive"`.
    - Use it in both `GetClientSyncPayloadsAsync()` and `SyncClientToStarsAsync()` so FOMS and STARS always report identical Active/Inactive counts (169 Active / 3 Inactive).
  - Update `foms-backend/FOMS.Api/Controllers/ClientsController.cs` (`ArchiveClient`):
    - Keep `client.Status` (`"Inactive"` when archived, `"Active"` when restored) and `client.IsActive` synchronized with `client.Archived` before calling `_starsService.SyncClientToStarsAsync(...)` so future archive/deactivation actions reflect identically in both FOMS and STARS.
  - *Done (FOMS `747f44cf`):* `ResolveClientSyncStatus` is `public static` and compares `c.Status ?? "Active"` case-insensitively **without** `Trim()`, because `ClientManagement.tsx` does not trim either (exact 1:1). SQL-only clients (fallback path) keep `IsActive == false → Inactive`, matching `GetClients()`'s own SQL fallback. Four Round 1 tests that asserted the old archived / `!IsActive → Inactive` override were updated to the Client Management rule.
  - *Phase 1 verification:* `dotnet build` clean; `dotnet test FOMS.Tests` **928 / 928 passed**; `foms-frontend` `npm run build` (tsc + vite) passed, `eslint` clean on touched files; related vitest suites 31 / 33 passed — the 2 failures in `integrationQaDefects.test.tsx` fail identically on an untouched baseline (pre-existing). Sample PDFs (9-waybill, 2 pages; and 0-line-item fallback) were rendered and visually checked. New unit tests are left for Phase 3.1.

### Phase 2: STARS Fullstack Fixes (`STARS`)
- [x] **2.1 (Integ 1 / Defect #103 — Dedicated "Completed Endorsements" Section):**
  - Update `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx`:
    - Add `isEndorsementCompleted(item)` (`endorsementStatus === 'Endorsed' || endorsementStatus === 'Completed' || taskStatus === 'Completed'`).
    - Split endorsements into 3 mutually exclusive sub-tabs matching `FomsGraphRoutingPanel`:
      1. `Awaiting STARS Task` (`!isItemCreatedAsTask(item) && !isEndorsementCompleted(item)`)
      2. `Active Endorsement Tasks` (`isItemCreatedAsTask(item) && !isEndorsementCompleted(item)`)
      3. `Completed Endorsements` (`isEndorsementCompleted(item)`, sorted newest first by `actualReceivedDate || lastSyncedAt`, displaying Invoice & Client, Invoice Value + PDF preview/download, Received Date & 30-Day Due Date, Signed Receiving Copy link, FOMS Sync Status badge with Retry action if `Failed`, and View Task action).
    - Keep the `Sync Failed` banner visible across `active` and `completed` tabs whenever any record has `fomsSyncStatus === 'Failed'`.
  - *Done:* `isEndorsementCompleted` is an exported module-level helper (also treats `taskStatus` `done` as completed, case-insensitive). The Completed tab reuses the Active table (same columns: invoice/client, value + PDF card, received & 30-day due, signed copy, FOMS sync badge + per-row Retry, task/courier), and the task action reads `View Task` there. `initialSubTab` now accepts `'completed'` (`types.ts`). The Active tab's filter-chip counts are computed from the Active rows only, since completed rows no longer live there. Four existing tests that rendered completed/endorsed records under `initialSubTab="active"` were updated to the new tab (`FomsEndorsementIntegration.test.tsx` ×3 incl. one now also asserting the Completed tab, `FomsQaDec21Phase3.test.tsx` ×2 Retry-All tests). New dedicated #103 tests are left for Phase 3.2.
- [x] **2.2 (Integ 2 / Defect #104 — Remove `Invoice Status` Column):**
  - Update `frontend/src/components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx` (lines 1495–1535):
    - Remove `<th>Invoice Status</th>` and the corresponding `inv.invoiceStatus` `<td>` cell from the `Recent Invoices` table, and update the empty-state `colSpan` from `8` to `7`.
  - *Done:* exactly as planned; `invoiceStatus` stays on the DTO/type (still used elsewhere), only the column is gone.
- [x] **2.3 (Integ 3 / Defect #99 — Remove Completed Alerts from "Awaiting STARS Task" & Wire Real FOMS Outcome Dispatch):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`SendCollectionOutcomeAsync`):
    - Clear `InvoiceStatus = string.Equals(outcome, "Settled", StringComparison.OrdinalIgnoreCase) ? "Settled" : "Overdue"` on **all** matching `FomsClientFinancialStatuses` rows for `collectionDetail.InvoiceNumber` in the same save before dispatching the FOMS webhook, so completed collection tasks never remain staged as `CollectionAlert`.
  - Update `backend/Controllers/FomsIntegrationController.cs` (`LinkTaskToCollection` & `GetAllCollectionAlerts`):
    - In `LinkTaskToCollection`: clear `CollectionAlertInvoiceStatus` on **all** matching `FomsClientFinancialStatuses` rows for `upperInv` (not just `FirstOrDefaultAsync`).
    - In `GetAllCollectionAlerts`: track the latest completion timestamp per invoice (`closedCompletedAtByInvoice`); only allow an explicit `CollectionAlert` row to appear under `Awaiting STARS Task` if no completed task exists for that invoice **or** `statusItem.LastUpdatedFromFoms > latestCompletedAt` (i.e., a genuinely newer alert pushed by FOMS after completion).
  - Update `frontend/src/components/TaskView/TaskView.tsx` & `frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx`:
    - Replace the fake toast-only `Mark Settled` button in `TaskView.tsx` (lines 3337–3345) with a real `POST /api/foms-integration/tasks/${task.taskId}/collection-outcome` call (`outcome: 'Settled'`, `actionTaken: 'Settlement Confirmed'`, `notes: 'Marked as settled in STARS.'`) with loading state, error toast on failure, and local status transition to `Completed` on success.
    - Replace the fake toast-only `Promised Payment` and `Log Call Attempt` buttons in `TaskView.tsx` so they open the real Collection Outcome modal pre-filled with the matching outcome/action instead of firing fake toasts.
    - Add `"Settled"` as an explicit outcome option in the Collection Outcome modal in both `TaskView.tsx` and `FomsGraphRoutingPanel.tsx`.
  - *Done:* `SendCollectionOutcomeAsync` loads all staged `CollectionAlert` rows for the invoice (case-insensitive, same match as `LinkTaskToCollection`) and flips them in the same `SaveChangesAsync` as the task completion + comment, before the FOMS webhook. `GetAllCollectionAlerts` builds `closedCompletedAtByInvoice` in the existing single pass over `result` (both result shapes already expose `completedAt`), so no extra query. In `TaskView`, `Log Call Attempt` opens the modal pre-filled with `Unreachable` / `Phone Call`, `Promised Payment` with `Promised to Pay` (+3 days) / `Phone Call`; `Mark Settled` shows a spinner, is disabled while sending, and all quick buttons are disabled meanwhile. Follow-up fix: when only the FOMS webhook fails, the backend has already saved the task as `Completed`. `SendCollectionOutcomeAsync` now tags those three post-save failures (not configured, FOMS HTTP error, exception) with `Code = "FOMS_SYNC_FAILED"` (`CollectionOutcomeSyncFailedCode`; `IsSuccess` stays false, so M2M callers and existing tests are unaffected). The new `services/fomsCollectionOutcome.ts` classifies the response as synced / syncFailed / error. On syncFailed, `TaskView` (modal and `Mark Settled`) shows the task as Completed, shows an error toast, and replaces the concluded note with a `Retry Sync to FOMS` button that re-posts the same payload; `FomsGraphRoutingPanel` marks the row Completed, closes the form and points to the new **Resend Outcome to FOMS** action. That action is on every completed route that has a recorded outcome and re-posts the saved outcome unchanged (no form, so Round 1's "completed routes cannot record a different outcome" rule holds). It survives a refresh because the outcome is rebuilt from the latest `[Collection Outcome]` task comment. A resend does not repeat task history: when the task is already `Completed` and its latest `[Collection Outcome]` comment equals the new comment text, `SendCollectionOutcomeAsync` skips the comment and the `UpdatedAt` bump (so the completion time that gates re-shown FOMS alerts does not move) and only re-sends to FOMS; the audit log records it as "Resent collection outcome …". A different outcome is still recorded as a new comment. No schema change (one extra query filtered by task, run only for already completed tasks). Test: `SendCollectionOutcomeAsync_ResendOfSameOutcome_DoesNotRepeatTaskHistory`. Persisted sync status (user-approved migration, see Guardrails): `TaskFomsCollectionDetail` gains nullable `FomsSyncStatus` (`Pending` / `Synced` / `Failed`), `LastSyncedAt`, `LastSyncError` (500), same names as the invoice endorsement detail; legacy rows stay null. `SendCollectionOutcomeAsync` sets `Pending` in the save that completes the task, then a local `RecordSyncResultAsync` stores `Synced` (+ `LastSyncedAt`, clears the error) or `Failed` (+ error) on every exit path, with its own save failure only logged. `GetAllCollectionAlerts` returns the three fields (same query, no extra round trip); the new `GET /api/foms-integration/tasks/{taskId}/collection-sync` returns them plus the saved outcome (parsed from the latest `[Collection Outcome]` comment). The Graph Routing Completed tab shows a `FOMS Sync Failed` badge (error in the tooltip), updated locally after a submit or resend. `TaskView` calls the new endpoint once per completed collection task (keyed on a stable boolean, since `fomsCollection` is re-parsed on every render) and restores the `Retry Sync to FOMS` banner after a refresh. Tests: service tests assert the stored `Failed` → `Synced`; `FomsQaDec19Phase3Tests.CollectionSyncStatus_FailedSync_IsExposedWithTheSavedOutcome` (feed + endpoint + 404); TaskView "retry after a refresh"; Graph panel badge shown, then cleared after resend. Validation errors (nothing saved) still leave the task open. The TaskView retry button itself is session-only; after a refresh the Graph Routing resend covers it. Tests: backend HTTP-failure test asserts the code; `TaskViewFomsCollection.test.tsx` +2 (sync failed → Completed + retry; not saved → stays open); `FomsQaDec19Phase4.test.tsx` +1 (completed-route resend). Re-verified after the persisted sync status: backend **2,207 / 2,207** (earlier run: the known load-sensitive `Perf_SafeFormulaParser` timing test failed once at 59 ms vs 50 ms and passes alone), full vitest **102 files / 1,099 tests**, build passes, tsc 214 = baseline. `TaskViewFomsCollection.test.tsx`'s quick-action test asserted the old toast-only behaviour (the #99 bug itself) and now asserts the pre-filled modal instead.
  - *Phase 2 verification:* `dotnet build` 0 errors (only the pre-existing CS8604 at `FomsIntegrationService.cs:2462`); `dotnet test --filter "FullyQualifiedName!~Dms"` **2,205 / 2,205 passed**. Frontend `npm run build` passed; `tsc --noEmit` 214 errors = the recorded baseline, none in new code; full `vitest run` **102 files / 1,095 tests passed**.

### Phase 3: Verification, Regression & Edge-Case Tests, Archive, Report & PRs
- [x] **3.1 (FOMS Backend & Frontend Verification):**
  - Run `dotnet build` and `dotnet test` in `FOMS-System-Repository/foms-backend`. Add/update unit tests for:
    - `InvoicePdfBuilder` / `GenerateInvoicePdfAsync` producing the Speedex FOMS invoice layout (`Speedex Courier & Forwarder, Inc.`, `INVOICE`, `Bill To:`, waybill breakdown, `Computation breakdown`, `Authorized Signatory`).
    - `ProcessCollectionOutcomeAsync` with `Outcome = "Settled"` and AuditLog fallback when `_fomsDb` has no row, plus `GetStarsAccountsReceivable` returning `status = "Settled"` with `latestOutcome`, `followUpNotes`, and `coordinatorName`.
    - `GetClientSyncPayloadsAsync` & `SyncClientToStarsAsync` matching `ClientsController.GetClients()` status counts 1:1 (including archived-flag edge cases) and `ArchiveClient` syncing `Status = "Inactive"` / `"Active"`.
  - Run `npm run build`, `npm run lint` (touched files), and `npm test` (relevant + regression suites) in `FOMS-System-Repository/foms-frontend`.
  - *Done (FOMS `eb4a1494`):* new `FOMS.Tests/StarsQaDec21Round2Tests.cs`, 13 cases. **PDF:** Speedex layout strings, no legacy `FOMS OFFICIAL SALES INVOICE`, 0-waybill fallback with and without `_fomsDb`, unknown invoice → null, 30-waybill multi-page `Page N of N`. Content streams are uncompressed, so the tests assert on the text operators; parentheses are escaped (`Subtotal \(2 items\)`). **Settled:** AR `Settled` / `Settled - Confirmed by STARS`, task `Completed`, structured audit JSON, balances unchanged. **AR feed:** audit-only (`_fomsDb` null during the callback) → `status = Settled` with outcome / action / notes / coordinator; `status=Settled` filter; legacy audit row without JSON; a newer non-Settled task outcome wins; an endorsed `Paid` invoice stays `Paid`. **Clients:** payload counts equal the `ClientManagement.tsx` rule (incl. archived-only, `IsActive=false`-only, `active` / `ACTIVE`); single push = batch status; `ArchiveClient` archive/restore keeps `Status` / `IsActive` in step and syncs twice; archive with an outstanding balance → 409, nothing changes. `GetClients()` goes through MediatR, so parity is asserted against the frontend counting rule directly. Observation (no change, outside scope): `ResolveLiveArStatus` returns `Pending Endorsement` before `Paid` for an unendorsed invoice, so the "Paid wins" guard only applies once the invoice is received. Verification: `dotnet build` 0 errors; `dotnet test` **941 / 941**; `npm run build` OK; eslint clean on touched files; related vitest: 3 failures (`integ1And3And4Fixes` ×1, `integrationQaDefects` ×2). The same 3 fail on a clean `origin/develop` checkout, so they are pre-existing.
- [x] **3.2 (STARS Backend & Frontend Verification):**
  - Run `dotnet build` and `dotnet test --filter "FullyQualifiedName!~Dms"` in `STARS/backend`. Add/update unit tests for:
    - `SendCollectionOutcomeAsync` clearing `CollectionAlert` marker so a completed collection task appears ONLY in `Completed Collection Routes` and never in `Awaiting STARS Task`.
    - A genuinely newer FOMS re-push (`LastUpdatedFromFoms > completedAt`) still surfacing in `Awaiting STARS Task` (Integ 3 / #102 regression).
    - `LinkTaskToCollection` clearing multiple matching `CollectionAlert` rows.
  - Run `npm run build` and `npm test` in `STARS/frontend`. Add/update unit tests for:
    - `FomsEndorsementPanel` 3-tab separation (`Awaiting STARS Task`, `Active Endorsement Tasks`, `Completed Endorsements`) and automatic transfer on completion (#103).
    - `FomsFinancialMetricsView` `Recent Invoices` table no longer rendering `Invoice Status` column (#104).
    - `TaskView` `Mark Settled` dispatching real `POST /api/foms-integration/tasks/{taskId}/collection-outcome` with `outcome: 'Settled'` and updating status to `Completed`, plus error handling on failure (#99).
    - Full regression check across Integrations 1, 2, 3, 4, and 5.
  - *Done (STARS `da697ea`):* new `backend/Tests/FomsIntegration/FomsQaDec21Round2Tests.cs`, 7 cases. An outcome (`Settled` / `Promised to Pay` / `Unreachable`) consumes both staged rows (one with different casing) and sets them to `Settled` / `Overdue`; the invoice then appears only as a Completed route with `fomsSyncStatus = Synced`. FOMS HTTP 500 → `FOMS_SYNC_FAILED`, marker still consumed, route shows `Failed`. A newer re-push after completion reappears under Awaiting (the earlier route is kept). A stale marker older than the completion stays hidden. `LinkTaskToCollection` consumes both rows. Frontend: new `src/test/FomsQaDec21Round2.test.tsx`, 6 cases: `isEndorsementCompleted`; three mutually exclusive tabs; a sign-off that returns `Endorsed` moves the row to Completed automatically; Completed + `Failed` shows the badge and a per-row Retry, which clears it; #104 headers are exactly the 7 columns and each row has 7 cells. `TaskViewFomsCollection.test.tsx` +1: a successful `Mark Settled` posts the exact Settled payload, calls `onUpdate` with `Completed`, shows the success toast and the concluded note. Coverage already in Phase 2 was not duplicated: sync failed → Completed + retry; not saved → task stays open; Graph resend. Verification: `dotnet build` 0 errors; `dotnet test --filter "FullyQualifiedName!~Dms"` **2,214 / 2,214**; `npm run build` OK; `tsc --noEmit` 214 = baseline (none in new files); full vitest **103 files / 1,105 tests**, 0 failed. DMS tests were not run.
- [x] **3.3 (Edge-Case Verification):**
  - Invoice with 0 linked waybills still renders a valid, clean Speedex FOMS PDF without crashing (Integ 1).
  - Endorsement with `endorsementStatus === 'Completed'` and `fomsSyncStatus === 'Failed'` appears in `Completed Endorsements` AND still allows retrying the FOMS callback (Integ 1 / #103).
  - Collection task completed via `Mark Settled` when FOMS webhook returns HTTP 500 surfaces an error toast instead of falsely claiming sync success (Integ 3 / #99).
  - FOMS re-pushing an overdue alert *after* an earlier collection task was completed still appears under `Awaiting STARS Task` (Integ 3 / #102 regression).
  - Unvalidated DMS/FOMS payments remain blocked from syncing to STARS, and `"Settled"` collection outcomes never zero out unvalidated GL balances (Integ 2 regression).
  - Archiving or deactivating a client in FOMS updates both FOMS Client Management and STARS to `Inactive` with 0 status count drift (Integ 4 / #100).
  - *Done:* each edge case has a test. 0 waybills → FOMS `GenerateInvoicePdfAsync_ZeroLinkedWaybills_RendersValidInvoiceLevelSummary`. Completed + Failed → STARS `lists a completed endorsement with a failed FOMS sync under Completed and still allows Retry`. Mark Settled + FOMS 500 → STARS backend `SendCollectionOutcomeAsync_FomsDown_StillConsumesMarker_AndRecordsFailedSync` and frontend `shows Completed with Retry Sync to FOMS when Mark Settled is saved in STARS but FOMS sync fails`. Re-push after completion → `NewerFomsRePush_AfterCompletedOutcome_SurfacesAgainUnderAwaitingTask`. Integ 2 gate → FOMS `ProcessCollectionOutcomeAsync_Settled_…_AndKeepsBalances`, `ArFeed_SettledOutcomeOnlyInAuditLog_…` (balance unchanged) and Round 1 `ArFeed_LiveMode_IgnoresLegacyRows_AndUnvalidatedDmsPayments_…`. Archive / deactivate → `ArchiveClient_ArchiveAndRestore_…`, `ClientSync_StatusCounts_MatchClientManagement_…`.
- [x] **3.4 (Archive Plan & Write Report):**
  - Check off all completed phases and move this plan to `docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_PLAN.md`.
  - Write comprehensive report to `docs/reports/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_REPORT.md` documenting all modified/created files, root causes, edge cases, and test results.
  - *Done:* plan archived here; report at `docs/reports/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_REPORT.md`.
- [x] **3.5 (Pull Requests via `gh`):**
  - Push feature branches and open PRs using `gh` (no AI/Claude attribution anywhere):
    - **STARS:** `fix/stars-foms-qa-dec21-r2-defects-99-100-103-104-and-perf` → `main`
    - **FOMS:** `fix/foms-stars-qa-dec21-r2-integ-1-3-4-and-perf` → `develop`
  - *Done:* both branches pushed (`git -c http.schannelCheckRevoke=false push`). FOMS PR [#42](https://github.com/crystalyjoyce/FOMS-System-Repository/pull/42); the STARS PR is linked in the report.
