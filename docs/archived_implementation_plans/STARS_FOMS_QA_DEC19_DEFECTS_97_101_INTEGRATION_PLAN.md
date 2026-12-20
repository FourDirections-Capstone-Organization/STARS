# Implementation Plan: STARS ↔ FOMS Integration QA Dec 19 & Defects #97–#101 Fix + Performance Optimization

> **Status:** Implemented and verified (all phases complete)  
> **STARS Target Base Branch:** `origin/main`  
> **STARS Backup Branch:** `backup/main-before-stars-foms-defects-97-101-fix`  
> **STARS Feature Branch:** `fix/stars-foms-defects-97-101-and-perf`  
> **FOMS Target Base Branch:** `origin/develop`  
> **FOMS Backup Branch:** `backup/develop-before-foms-stars-qa-dec19-fix`  
> **FOMS Feature Branch:** `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STARS_FOMS_QA_DEC19_DEFECTS_97_101_INTEGRATION_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/STARS_FOMS_QA_DEC19_DEFECTS_97_101_INTEGRATION_REPORT.md`

---

## 1. Stack & Verification Commands

| Repo | Stack | Build / Typecheck / Lint | Tests |
| :--- | :--- | :--- | :--- |
| **STARS** | .NET / C# (`STARS.sln`), React 18 + TypeScript + Vite 8 (`frontend`) | `dotnet build backend/Backend.csproj` · `npm run build` (in `frontend`) | `dotnet test backend/Tests/Backend.Tests.csproj` · `npm test` (in `frontend`) |
| **FOMS** | .NET / C# (`FOMS.sln`), React 19 + TypeScript + Vite 8 (`foms-frontend`) | `dotnet build foms-backend/FOMS.Api/FOMS.Api.csproj` · `npm run build` · `npm run lint` (in `foms-frontend`) | `dotnet test foms-backend/FOMS.Tests/FOMS.Tests.csproj` · `npm test` (in `foms-frontend`) |

---

## 2. Historical Context & Root Cause Analysis

### Recent Integration Commits Reviewed
- **STARS `aef4d64` (PR #139)** & **FOMS `1669a74b` (PR #37):** Added authenticated invoice PDF proxy (Integ 1 / #95), stricter pending-payment validation gate (Integ 2), and `TinId` + archived-with-balance client sync parity (Integ 4 / #92).
- **STARS `3c6c369` / `6160ed5` (PR #72/#75)** & **FOMS `94afd4c6` (PR #29):** QA V.4 fixes for pending-endorsement overdue guard, payments pagination, coordinator scoping, and liquidation role aliases.

### Verified Root Causes (FOMS Dec 19 QA Report ↔ STARS Defects #97–#101)

#### Integration 1 — STARS Defect #97 (FOMS QA: Passed)
- **Reported:** In the **"Record Client Receiving Endorsement"** form, the **"Signed Receiving Copy URL (Storage Link / Scan)"** field requires/accepts a URL instead of a file upload.
- **Root Cause:**
  1. `frontend/src/components/TaskView/TaskView.tsx` (lines 5030–5041) and `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx` (lines 1419–1428) both render `<input type="url" ... />` instead of a file picker (`<input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" />`).
  2. `AttachmentController.Upload` (`POST api/tasks/{taskId}/attachments`) is restricted to `CoordinatorAndAbove`, so assigned operational employees cannot upload endorsement/receipt proof through it. Meanwhile, `FomsIntegrationService` already has `BuildSignedAttachmentUrl(attachmentId, fileName)` and `GetLatestTaskOrCommentAttachmentAsync(taskId)` for FOMS-accessible signed downloads.
- **Optimal Solution:** Add ONE lightweight `[Authorize]` endpoint on `FomsIntegrationController` (`POST api/foms-integration/tasks/{taskId:guid}/upload-proof`) that checks task access (assignee, creator, Coordinator, or Manager), saves the file via existing `IAttachmentService.UploadAsync`, and returns `{ attachmentId, fileName, signedUrl }`. Reuse it for **both** Defect #97 (Signed Receiving Copy) and Defect #101 (Corrected Receipt).

#### Integration 2 — FOMS QA: Failed & STARS Defect #98
- **Reported:** Data did not synchronize between FOMS and STARS; updates made on one system are not reflected on the receiving system.
- **Root Causes:**
  1. **Stale FOMS Pull Source (`foms-backend/FOMS.Api/Controllers/IntegrationController.cs`, line 849):** `GET api/integration/stars/accounts-receivable` queries the legacy `_fomsDb.AccountsReceivable` table instead of `_context.Invoices` (the active table updated by `InvoicesController`, `PaymentsController`, and `FinancePaymentsController`). Updates to invoices/payments in FOMS never show up when STARS pulls live AR.
  2. **Missed Push on Null Invoice Fallback (`foms-backend/FOMS.Api/Controllers/PaymentsController.cs`, line 1282):** `ApprovePaymentInternal` only calls `TryNotifyStarsOfPaymentStatusAsync(inv.InvoiceNo)` when `inv != null`, skipping notifications when `payment.InvoiceNo` is present (e.g., DMS/fallback payments).
  3. **STARS Inbound Webhook Does Not Invalidate AR Pull Cooldown (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, line 722):** `ProcessPaymentStatusWebhookAsync` saves to `FomsClientFinancialStatuses` without clearing `FomsArSyncCooldownKey`, and `GetPaymentsAsync` (line 1881) never triggers a live FOMS refresh when the cache is cold.
  4. **STARS Coordinator Payment Visibility Locked to Empty `AssignedCoordinatorId` (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, line 1898):** `GetPaymentsAsync` filters by `FomsClientAccounts.Where(c => c.AssignedCoordinatorId == requestingUserId)` — returning `0` rows when clients have no `AssignedCoordinatorId` (and Defect #100 removes `AssignedCoordinatorId` in favor of FOMS `AccountHandler`).
- **Optimal Solution:**
  - In FOMS `GET api/integration/stars/accounts-receivable`, query `_context.Invoices` (non-void, non-draft, non-review; parity with `ReceivablesController`), merge any SQL-only `_fomsDb.AccountsReceivable` records without duplicates, and attach client/follow-up metadata in single `O(N + M)` dictionary lookups.
  - In FOMS `PaymentsController.ApprovePaymentInternal`, fallback to `payment.InvoiceNo ?? payment.InvoiceId` if `inv == null`.
  - In STARS `ProcessPaymentStatusWebhookAsync`, invalidate `FomsArSyncCooldownKey`. In `GetPaymentsAsync`, ensure live sync runs when cooldown is expired (reusing the same lightweight sync helper) and remove the broken `AssignedCoordinatorId`-only filter so Coordinators see synced payments consistent with `GetDashboardFinancialSummaryAsync`.

#### Integration 3 — FOMS QA: Failed (FOMS Defect) & STARS Defect #99
- **Reported:**
  - **FOMS Issue 1:** Collection details modal in FOMS (`STARS Collection Details`) is inaccurate and incomplete — missing spec fields (**Invoice Number, Client Account ID, client name, due date, amount due, aging bucket, and client contact details and address**).
  - **FOMS Issue 2 & STARS #99-1:** Collection outcome sent by STARS is not reflected in FOMS's **Accounts Receivable Sync Feed**.
  - **STARS #99-2:** No dedicated section/tab for **Completed Collection Routes** in STARS.
- **Root Causes:**
  1. **FOMS `GET api/integration/stars/accounts-receivable` (`IntegrationController.cs`, lines 849–930):** Omits `clientContactPerson`, `clientContactNumber`, `clientEmail`, `clientAddress`, and does not join `_fomsDb.InvoiceFollowUpLogs` (latest outcome, action taken, promised date, notes, coordinator name).
  2. **FOMS `ProcessCollectionOutcomeAsync` (`StarsIntegrationService.cs`, lines 1392–1419):** Only updates `StarsCollectionTasks` if `existingTask != null`. Alerts pushed via **"Push AR to STARS"** have no `StarsCollectionTasks` row, so the STARS outcome is never reflected in the FOMS task list or Sync Feed.
  3. **FOMS `StarsCollectionWorkflow.tsx` (lines 1805–1875):** The `STARS Collection Details` modal omits `Client Account ID`, `Contact Person`, `Contact Number`, `Email`, and `Address`, and the Follow-Up & Outcome column only checks `linkedTask` instead of also reading `rec.latestOutcome` / `rec.followUpNotes` / `rec.coordinatorName` from the AR feed.
  4. **STARS `FomsGraphRoutingPanel.tsx` (line 62):** Only has `'pending' | 'active'` sub-tabs (no `'completed'` sub-tab for Completed Collection Routes), and `TaskFomsCollectionDetail` / `GetCollectionAlertsAsync` does not persist/return `Outcome`, `ActionTaken`, `PromisedPaymentDate`, `Notes`, `CompletedAt`, or `FomsSyncStatus` for completed routes.
- **Optimal Solution:**
  - Enrich FOMS `GET api/integration/stars/accounts-receivable` with `clientCode` (Client Account ID), `clientContactPerson`, `clientContactNumber`, `clientEmail`, `clientAddress`, and latest follow-up outcome (`latestOutcome`, `latestActionTaken`, `promisedPaymentDate`, `followUpNotes`, `coordinatorName`, `followUpDate`) via `O(N + M)` lookups.
  - Upsert `StarsCollectionTask` in FOMS `ProcessCollectionOutcomeAsync` when no task row exists for the invoice so both the task cards/table and AR Sync Feed reflect STARS outcomes immediately.
  - Update FOMS `StarsCollectionWorkflow.tsx` modal & table to display all spec-required fields (Client Account ID, contact details, address, accurate due date/amount due/aging, and STARS outcome/remarks/coordinator).
  - Persist outcome metadata on STARS `TaskFomsCollectionDetail` (with idempotent migration/startup column guard if needed, or via existing `TaskFomsCollectionDetail` + `TaskComments` projection — check model first before adding columns) and add a dedicated **Completed Collection Routes** sub-tab/section in `FomsGraphRoutingPanel.tsx` (and `CollectionFollowUpList.tsx`).

#### Integration 4 — FOMS QA: Failed & STARS Defect #100
- **Reported:**
  - **FOMS QA & STARS #100-1:** FOMS has **169** client accounts (**166 active, 3 inactive**), while STARS displays **187** client accounts, **all marked active** (though newly created clients still sync).
  - **STARS #100-2:** The Assigned Coordinator section displays `"FR-011"` and is incorrect; remove the **Assigned Coordinator** field and display the **Account Handler** synced directly from FOMS.
- **Root Causes:**
  1. **FOMS `GetClientSyncPayloadsAsync` (`StarsIntegrationService.cs`, lines 2186–2243):** After loading `_context.Clients` (which matches FOMS Client Management's 169 accounts), it appends extra legacy rows from `_fomsDb.Clients` that are not shown on FOMS Client Management! Also, clients whose `Status` is `"Inactive"` / `"Suspended"` / `"Archived"` or `!IsActive` must consistently map to `"Inactive"`.
  2. **STARS `GetClientAccountsAsync` (`FomsIntegrationService.cs`, lines 2690–2715):**
     - Backfills phantom `"Active"` clients from `FomsClientFinancialStatuses` (`arClients`), inflating the count (169 → 187) with phantom active rows!
     - Never reconciles/removes stale `FomsClientAccounts` rows that no longer exist in FOMS's authoritative full client list (e.g., old numeric IDs superseded by `ClientCode` or archived zero-balance clients).
     - Forces Coordinator scoping via `c.AssignedCoordinatorId == userId` (hiding clients from Coordinators).
  3. **STARS Frontend (`ClientManagementView.tsx`, `ClientAccountsList.tsx`, `ClientDetailModal.tsx`):**
     - Displays `Assigned Coordinator (FR-011)`, `Unassigned Accounts` KPI card, `Unassigned` filter chip, `Assign Now` button, and `ManagerCoordinatorAssignmentDrawer`, while **never** displaying `accountHandlerEmployeeNumber` / `accountHandlerName` from FOMS!
- **Optimal Solution:**
  - **FOMS:** Make `GetClientSyncPayloadsAsync` match `ClientsController.GetClients()` 1:1 (authoritative `_context.Clients` filtered by `!c.Archived || c.CurrentBalance > 0m`, with legacy `_fomsDb.Clients` fallback ONLY when `_context.Clients` is empty, matching `ClientsController` lines 135–160), and map `Status` accurately (`Inactive` when `c.Archived || !c.IsActive || string.Equals(c.Status, "Inactive", ...)` else `Active`).
  - **STARS Backend:**
    - Remove the phantom `FomsClientFinancialStatuses` backfill in `GetClientAccountsAsync`.
    - When a full pull (`GET api/integration/stars/clients`) or full batch webhook (`ProcessClientBatchSyncWebhookAsync`) succeeds with authoritative FOMS records, reconcile stale non-test `FomsClientAccounts` not present in the authoritative set (marking/removing duplicates & obsolete IDs) so STARS Total / Active / Inactive counts match FOMS 1:1 (169 total = 166 active + 3 inactive).
    - Return `AccountHandler` (name/employee string from FOMS) cleanly on `FomsClientAccountResponseDTO`, and allow Coordinators to view synchronized FOMS client accounts without blocking on `AssignedCoordinatorId`.
  - **STARS Frontend:**
    - Remove the `Assigned Coordinator (FR-011)` field, `Unassigned Accounts` KPI card, `Unassigned` filter chip, and coordinator assignment button/column from `ClientManagementView.tsx`, `ClientAccountsList.tsx`, and `ClientDetailModal.tsx`.
    - Display **Account Handler** (from FOMS) in the table, card view, detail modal, and search filter, and remove the `"FR-011"` label text from the UI.

#### Integration 5 — FOMS QA: Passed (FOMS Defect) & STARS Defect #101
- **Reported:**
  - **FOMS QA (Figure 5):** Remarks or comments submitted by STARS are not displayed in FOMS liquidation details.
  - **STARS #101-1:** FOMS does not have a priority classification for liquidation corrections — remove it on STARS.
  - **STARS #101-2:** Corrected Receipt Reference should allow users to upload an actual file instead of providing a URL.
- **Root Causes:**
  1. **STARS Callback Drops User Remarks/Comments (`FomsIntegrationService.cs`, line 3217):** `SendLiquidationCorrectionCallbackAsync` uses `detail.ResolutionRemarks ?? "Liquidation correction verified and completed in STARS by {completedByName}"`. If the user submitted comments in `TaskComments` or sent `resolutionRemarks` (missing from `SubmitLiquidationCorrectionDTO`, which only has `Remarks`), `detail.ResolutionRemarks` is `null` and STARS sends only the generic boilerplate string seen in Figure 5!
  2. **FOMS `LiquidationValidation.tsx` (lines 1761–1764 & 1899):**
     - `Previous Remarks` renders all concatenated remarks in one inline `<span>` without `white-space: pre-wrap`.
     - The `STARS Submission Info` banner only renders when `viewRecord.status === 'Under Review'`, whereas `ProcessLiquidationCorrectionCallbackAsync` sets status to `'Submitted - Pending Finance Review'`!
     - `LiquidationValidation.tsx` only shows the STARS Tracking panel when `activeTracking` is loaded or status is `For Correction`/`Rejected`, hiding STARS remarks when status transitions to `Submitted - Pending Finance Review` if tracking wasn't matched.
  3. **STARS Priority & URL Input (`LiquidationCorrectionsView.tsx`, `LiquidationTasksList.tsx`, `SubmitCorrectionModal.tsx`):**
     - `LiquidationTasksList.tsx` renders a `priorityFilter` dropdown, `Request & Priority` column, and `priority-badge`; `LiquidationCorrectionsView.tsx` renders a Priority selector in the Create Task modal and `Urgent Priority Flag` subtext.
     - `SubmitCorrectionModal.tsx` requires an `http(s)://` URL text input instead of a file upload control.
- **Optimal Solution:**
  - **STARS Backend:** Accept both `Remarks` and `ResolutionRemarks` on `SubmitLiquidationCorrectionDTO`; in `SendLiquidationCorrectionCallbackAsync`, resolve remarks from `detail.ResolutionRemarks` → latest user `TaskComment` on the task → fallback string; reuse the new `POST api/foms-integration/tasks/{taskId:guid}/upload-proof` endpoint for file upload.
  - **STARS Frontend:** Remove priority classification UI from `LiquidationCorrectionsView.tsx` and `LiquidationTasksList.tsx`; replace the URL text input in `SubmitCorrectionModal.tsx` with a file upload control (PDF/PNG/JPG/WEBP) that uploads via `upload-proof` and submits the returned signed URL.
  - **FOMS Frontend (`LiquidationValidation.tsx`):** Show `STARS Submission Info` + parsed STARS remarks/comments cleanly for both `'Submitted - Pending Finance Review'` and `'Under Review'`, and format `Previous Remarks` with `white-space: pre-wrap` and a dedicated callout when STARS remarks are present.

---

## 3. Execution Guardrails
- **Minimal & Straightforward:** No new npm/NuGet packages, no overengineered abstractions, surgical diffs only.
- **Fullstack Alignment:** Every backend DTO/endpoint change is paired with its exact frontend consumer in both repos.
- **Performance First:** Single-pass `AsNoTracking()` + `Dictionary`/`ToLookup` joins (`O(N + M)`), no N+1 queries, cooldown invalidation on inbound webhooks.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on the same issue, **STOP**, report the exact error and findings, and write a blocker report instead of retrying blindly.
- **Clean PRs & Commits:** Never include "Claude", "AI", or any AI attribution in commit messages, PR titles, or PR bodies.
- **Branching & Backup:** Always branch off `origin/main` (STARS) and `origin/develop` (FOMS) after creating and pushing backup branches.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Points & Feature Branches
- [x] **0.1** Fetch latest `origin` in both `STARS` and `FOMS-System-Repository`.
- [x] **0.2** In `STARS`: note pre-existing unrelated local edit on `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (keep unstaged/out of scope or stash cleanly before switching branches); create and push backup branch `backup/main-before-stars-foms-defects-97-101-fix` from `origin/main`; checkout new branch `fix/stars-foms-defects-97-101-and-perf` from `origin/main`.
- [x] **0.3** In `FOMS-System-Repository`: create and push backup branch `backup/develop-before-foms-stars-qa-dec19-fix` from `origin/develop`; checkout new branch `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf` from `origin/develop`.

### Phase 1: FOMS Backend Fixes & Query Optimizations (`FOMS-System-Repository`)
- [x] **1.1 (Integ 2 & 3 — Live AR Feed + Spec Fields + Follow-Up Outcomes):**
  - Update `foms-backend/FOMS.Api/Controllers/IntegrationController.cs` (`GetStarsAccountsReceivable`):
    - Query `_context.Invoices.AsNoTracking()` (excluding `Draft`, `For Review`, `Void`/`Voided`/`Cancelled`, matching `ReceivablesController`), merging any unmatched `_fomsDb.AccountsReceivable` rows without duplicates.
    - Join `_context.Clients.AsNoTracking()` (and `_fomsDb.Clients` fallback) via `Dictionary` (`O(N + M)`) to return `clientCode` (Client Account ID), `clientContactPerson`, `clientContactNumber`, `clientEmail`, and `clientAddress`.
    - Join latest `_fomsDb.InvoiceFollowUpLogs.AsNoTracking()` and `_fomsDb.StarsCollectionTasks.AsNoTracking()` via `Dictionary` (`O(N + M)`) to return `latestOutcome`, `latestActionTaken`, `promisedPaymentDate`, `followUpNotes`, `coordinatorName`, and `followUpDate`.
- [x] **1.2 (Integ 2 — Payment Approval Sync Guard):**
  - Update `foms-backend/FOMS.Api/Controllers/PaymentsController.cs` (`ApprovePaymentInternal`): always invoke `TryNotifyStarsOfPaymentStatusAsync(inv?.InvoiceNo ?? payment.InvoiceNo ?? payment.InvoiceId)` when an invoice reference exists (even if `inv` was null on a DMS/fallback payment).
- [x] **1.3 (Integ 3 — Upsert Collection Task on STARS Outcome):**
  - Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`ProcessCollectionOutcomeAsync`): when `_fomsDb != null` and no matching `StarsCollectionTask` exists for `cleanNo`, insert a completed `StarsCollectionTask` record with STARS's `Outcome`, `ActionTaken`, `PromisedPaymentDate`, `ExecutionNotes`, `ExecutedBy`, `ExecutedAt`, and `StarsDispatchStatus = "Synced"` so both the task list and AR Sync Feed reflect STARS outcomes immediately.
- [x] **1.4 (Integ 4 — Authoritative 1:1 Client Sync Parity):**
  - Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`GetClientSyncPayloadsAsync`):
    - Use `_context.Clients.AsNoTracking().Where(c => !c.Archived || c.CurrentBalance > 0m)` as the single authoritative source (matching `ClientsController.GetClients()` 1:1); only fall back to `_fomsDb.Clients` if `_context.Clients` returns 0 rows.
    - Ensure `Status` accurately emits `"Inactive"` whenever `c.Archived || !c.IsActive || string.Equals(c.Status, "Inactive", StringComparison.OrdinalIgnoreCase) || string.Equals(c.Status, "Suspended", StringComparison.OrdinalIgnoreCase)`.
- [x] **1.5 (Integ 5 — Liquidation Remarks Parity):**
  - Verify `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`ProcessLiquidationCorrectionCallbackAsync`) and `foms-backend/FOMS.Api/Controllers/LiquidationsController.cs` (`GetAll`/`GetById`) return clean, non-truncated `remarks` and `starsRemarks` (extracted from `StarsLiquidationCorrectionTasks` via `O(N + M)` lookup in `GetAll`).

> **Phase 0–1 implementation notes (FOMS commit `4637980a` on `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf`, local, not yet pushed):**
> - **0.2:** the unrelated local edit to `OpAdmin_Dashboard.tsx` conflicted with `origin/main` on stash-pop; `origin/main` version was kept and the edit remains in `git stash` (`wip-opadmin-dashboard`).
> - **1.1:** the endpoint already appended FOMS-only invoices (capped at 300). It now reads the live invoice table once (cap 2000), overlays stale legacy AR rows with live amounts/status, drops legacy rows whose live invoice is void/draft/for-review/disputed, keeps archived and disputed live-only invoices excluded (FR-034 and existing tests), and replaces the reflection-based projection with a typed row. Status filter is now applied after the overlay.
> - **1.4:** the `_context.Clients` filter already matched `ClientsController`; the fix was to stop merging legacy `_fomsDb.Clients` unless the authoritative list is empty, and map `Suspended`/`Archived` to `Inactive`. Test `..._MergesPostgresAndSqlServerClients_WithoutSkippingSql` asserted the old inflating behavior and was rewritten.
> - **1.5:** `starsRemarks` did not exist; added `starsRemarks`, `starsCorrectedReceiptsUrl`, `starsSubmittedAt` to `LiquidationsController.GetAll`/`GetById` (one batched lookup, only for tasks in `Corrected` status). `ProcessLiquidationCorrectionCallbackAsync` already stores remarks untruncated.
> - **Verification:** `dotnet build` clean; `dotnet test FOMS.Tests` 890/890 passed (3 tests added, 1 rewritten). FOMS frontend work (Phase 2) not started.

### Phase 2: FOMS Frontend Fixes & Alignment (`FOMS-System-Repository`)
- [x] **2.1 (Integ 3 — Complete Collection Details Modal & AR Sync Feed Outcome Display):**
  - Update `foms-frontend/src/services/integrationService.ts` (type definitions for `StarsArRecord` to include `clientContactPerson`, `clientContactNumber`, `clientEmail`, `clientAddress`, `latestOutcome`, `latestActionTaken`, `promisedPaymentDate`, `followUpNotes`, `coordinatorName`, `followUpDate`).
  - Update `foms-frontend/src/pages/StarsCollectionWorkflow.tsx`:
    - In the **AR Sync Feed** table (`Follow-Up & Outcome` column), display `linkedTask?.outcome || rec.latestOutcome`, `promisedPaymentDate`, `coordinatorName`, and `followUpNotes` so outcomes submitted by STARS are immediately visible.
    - In the **STARS Collection Details** modal, display all required Integration 3 specification fields: **Invoice Number**, **Client Account ID (`clientCode`)**, **Client Name**, **Due Date**, **Amount Due (Outstanding Balance)**, **Aging Bucket**, **Client Contact Person / Phone / Email**, **Client Address**, **Coordinator**, and **Remarks / Follow-Up Outcome**.
- [x] **2.2 (Integ 5 — Display STARS Remarks & Comments in Liquidation Details):**
  - Update `foms-frontend/src/pages/LiquidationValidation.tsx`:
    - Format `Previous Remarks` with `whiteSpace: 'pre-wrap'` so multi-line STARS remarks are clearly legible.
    - Show the **STARS Submission Info** & **STARS Remarks / Comments** callout for both `'Submitted - Pending Finance Review'` and `'Under Review'` statuses (using `activeTracking?.remarks`, `viewRecord.starsRemarks`, or parsed `[STARS Submission ...]` entries from `viewRecord.remarks`).
    - Ensure the `STARS Liquidation Correction Task Tracking` panel also renders when `viewRecord.status === 'Submitted - Pending Finance Review'` and STARS submission data exists.

> **Phase 2 implementation notes (FOMS commit `0da72de5` on `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf`, local, not yet pushed):**
> - **2.1:** `StarsArRecordItem` gained the contact and follow-up fields the Phase 1 endpoint returns (`clientContactPerson/Number/Email/Address`, `latestOutcome`, `latestActionTaken`, `promisedPaymentDate`, `followUpNotes`, `coordinatorName`, `followUpDate`). The Follow-Up & Outcome column falls back to these when there is no linked task (the "Push AR to STARS" case) and when a linked task has no outcome yet. The details modal now shows Invoice Number, Client Account ID, Client Name, Due Date, Amount Due, Aging Bucket (split from AR Status), Contact Person/Number/Email, Address, Coordinator, and a remarks block combining outcome, action taken, promised date and notes.
> - **2.2:** Added `starsRemarks`, `starsCorrectedReceiptsUrl`, `starsSubmittedAt` to the `Liquidation` type (matches Phase 1.5 API). `Previous Remarks` uses `pre-wrap`. A new standalone "STARS Submission Info — Remarks / Comments" callout (from `starsRemarks` plus parsed `[STARS Submission ...]` log lines) shows for `Under Review` and `Submitted - Pending Finance Review` regardless of whether tracking loaded. The tracking-panel banner now covers both statuses, and the panel renders for submitted liquidations that have a `starsTaskId`.
> - **Verification:** `npm run build` and eslint on touched files clean; new `qaDec19StarsPhase2.test.tsx` 7/7 pass. 4 failures in related existing files (integrationQaDefects x2, integ1And3And4Fixes, fmCrudSync) fail identically on a stashed baseline, so are pre-existing. Full-suite run not done.

### Phase 3: STARS Backend Fixes & Optimizations (`STARS`)
- [x] **3.1 (Integ 1 & 5 — Shared Authenticated Proof File Upload Endpoint):**
  - Add `POST api/foms-integration/tasks/{taskId:guid}/upload-proof` in `backend/Controllers/FomsIntegrationController.cs` (`[Authorize]`):
    - Verify the caller is an active Manager, Coordinator, task creator, or assigned user on `taskId`.
    - Validate file extension (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`) and size (≤ 10 MB), save via existing `IAttachmentService.UploadAsync`, and return `{ attachmentId, fileName, signedUrl }` using `_fomsService.BuildSignedAttachmentUrl(attachmentId, fileName)`.
- [x] **3.2 (Integ 2 — Live Payment Sync & Coordinator Visibility):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - In `ProcessPaymentStatusWebhookAsync`, invalidate `FomsArSyncCooldownKey` after saving so the next read reflects the update immediately.
    - In `GetPaymentsAsync`, reuse the cooldown-guarded live FOMS AR sync when stale, and remove the restrictive `AssignedCoordinatorId`-only filter so Coordinators see synced payments consistently with `GetDashboardFinancialSummaryAsync`.
- [x] **3.3 (Integ 3 — Completed Collection Route Data, Zero Schema Migration):**
  - Update `GetAllCollectionAlerts` in `backend/Controllers/FomsIntegrationController.cs` (line 304):
    - Batch-query latest `[Collection Outcome]` entries from `_db.TaskComments.AsNoTracking()` for all returned collection `taskIds` in a single `O(N + M)` lookup (no DB schema migration required on `TaskFomsCollectionDetail`).
    - Return `outcome`, `actionTaken`, `promisedPaymentDate`, `outcomeNotes`, and `completedAt` (`Task.UpdatedAt` when `Task.Status == Completed`) alongside `taskStatus` so the frontend **Completed Collection Routes** sub-tab displays full outcome details.
- [x] **3.4 (Integ 4 — Authoritative Client Reconciliation & Account Handler):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - Remove the phantom `FomsClientFinancialStatuses` backfill loop in `GetClientAccountsAsync` (lines 2690–2715).
    - Reconcile stale non-test `FomsClientAccounts` not present in FOMS's authoritative full list during `GetClientAccountsAsync` live pull and `ProcessClientBatchSyncWebhookAsync` (so Total / Active / Inactive counts match FOMS 1:1 — e.g. 169 total = 166 active + 3 inactive).
    - Allow Coordinators to view synchronized FOMS client accounts (no longer hidden by empty `AssignedCoordinatorId`), and ensure `AccountHandlerEmployeeNumber` / `AccountHandlerName` (raw FOMS handler value when no STARS user match exists) are returned on `FomsClientAccountResponseDTO`.
- [x] **3.5 (Integ 5 — Preserve STARS Remarks & Comments in FOMS Callback):**
  - Update `backend/Models/DTOs/FomsIntegrationDTOs.cs` (`SubmitLiquidationCorrectionDTO`): accept both `Remarks` and `ResolutionRemarks` (coalesced in service).
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`SendLiquidationCorrectionCallbackAsync`): resolve callback `Remarks` in order: `detail.ResolutionRemarks` → latest user-authored `TaskComment` on the task → fallback `"Liquidation correction verified and completed in STARS by {completedByName}"`.

> **Phase 3 implementation notes (STARS branch `fix/stars-foms-defects-97-101-and-perf`, local, not yet pushed):**
> - **3.1:** `POST api/foms-integration/tasks/{taskId}/upload-proof` (`FomsIntegrationController.UploadProof`) takes a multipart `file`, rejects non pdf/png/jpg/jpeg/webp and files over 10 MB, requires an active user who is the task creator, an assignee, a Coordinator or a Manager (403 otherwise, 404 for an unknown task), reuses `IAttachmentService.UploadAsync` (so magic-byte validation still applies) and returns `{ attachmentId, fileName, signedUrl }` inside the usual `ApiResponseDTO` (`data`). `BuildSignedAttachmentUrl` was added to `IFomsIntegrationService`; the controller now takes `IAttachmentService` (3 test call sites updated).
> - **3.2:** `ProcessPaymentStatusWebhookAsync` now drops `FomsArSyncCooldownKey`. The live AR pull was extracted from the dashboard method into `SyncLiveAccountsReceivableAsync` (same logic and cooldown handling) and `GetPaymentsAsync` calls it when the cooldown is cold. Coordinator payments filter changed from "only my assigned clients" to "everything except clients assigned to a different Coordinator", mirroring the dashboard.
> - **3.3:** `GetAllCollectionAlerts` reads every `[Collection Outcome]` comment in one query, keeps the newest per task and parses it, adding `outcome`, `actionTaken`, `promisedPaymentDate`, `outcomeNotes` and `completedAt` (comment time, else `Task.UpdatedAt`, only when the task is Completed) to the detail-backed and detail-less task rows; pending-AR rows do not carry them (frontend must treat them as optional). **Deviation:** `fomsSyncStatus` is not returned: no column stores it and the plan forbids a migration, so Phase 4.2 should not claim a sync state it cannot know.
> - **3.4:** the phantom `FomsClientFinancialStatuses` backfill is gone. After a complete FOMS pull (no malformed rows, and the declared `count` equals the array length) and after every batch webhook, non-test client rows absent from FOMS, plus case-duplicates, are deleted (`RemoveStaleClientAccounts`); a partial or malformed pull never deletes. Coordinators are no longer scoped by `AssignedCoordinatorId` in `GetClientAccountsAsync` or `GetClientAccountByIdAsync`. `AccountHandlerName` falls back to the raw FOMS handler value (`AccountHandlerEmployeeNumber`) when no STARS user matches. `AssignedCoordinatorId/Name` stay on the DTO for compatibility; Phase 4.3 removes them from the UI.
> - **3.5:** `SubmitLiquidationCorrectionDTO` accepts `ResolutionRemarks` as well as `Remarks` (`EffectiveRemarks`, ResolutionRemarks wins). The callback remarks resolve as stored `ResolutionRemarks` → latest comment that does not start with `[` (all system comments do) → the generic text, trimmed to the FOMS 1000-char limit.
> - **Verification:** `dotnet build` clean. DMS tests were excluded as instructed: 2,168 non-DMS tests, 2,167 pass; the one failure is the known timing-sensitive `Perf_SafeFormulaParser_1000CustomFormulaEvaluations_AreMemoizedAndFast`, which passes when run alone. New file `FomsQaDec19Phase3Tests.cs` adds 25 tests; `GetClientAccountsAsync_CoordinatorRole_ScopesToAssignedClientsOnly_FR011` was rewritten as `..._SeesAllSynchronizedClients_Defect100` because it asserted the removed scoping. Phase 4 (frontend) not started.

### Phase 4: STARS Frontend Fixes & Alignment (`STARS`)
- [x] **4.1 (Integ 1 / Defect #97 — File Upload in "Record Client Receiving Endorsement"):**
  - Update `frontend/src/components/TaskView/TaskView.tsx` (lines 5030–5045) and `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx` (lines 1419–1428):
    - Replace the URL text input with a clean file upload input (`<input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" />`) showing selected filename, file size, clear button, and upload progress.
    - On submit (or file select), upload via `POST /api/foms-integration/tasks/{taskId}/upload-proof` and pass the returned `signedUrl` as `signedCopyUrl` to `PUT /api/foms-integration/tasks/{taskId}/sign-endorsement`.
- [x] **4.2 (Integ 3 / Defect #99 — Dedicated "Completed Collection Routes" Section):**
  - Update `frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx` (and `CollectionFollowUpList.tsx` / `types.ts`):
    - Add a dedicated **Completed Collection Routes** sub-tab (`'pending' | 'active' | 'completed'`) with count badge displaying completed collection route tasks, their recorded `Outcome`, `Action Taken`, `Promised Payment Date`, `Notes`, `Completed At`, and FOMS sync status.
    - Move completed tasks out of Active into Completed automatically upon submitting an outcome.
- [x] **4.3 (Integ 4 / Defect #100 — Remove Assigned Coordinator / FR-011 & Display FOMS Account Handler):**
  - Update `frontend/src/components/ClientManagement/ClientManagementView.tsx`, `ClientAccountsList.tsx`, `ClientDetailModal.tsx`, and `types.ts`:
    - Remove the `Assigned Coordinator (FR-011)` label/field, `Unassigned Accounts` KPI card, `Unassigned` filter chip, Coordinator-only `FR-011` scoping banner/client-side filter, and `Assign Coordinator` action button/column.
    - Display **Account Handler** (synced directly from FOMS: `accountHandlerName || accountHandlerEmployeeNumber || 'Unassigned'`) in the table, card view, detail modal, and search filter.
- [x] **4.4 (Integ 5 / Defect #101 — Remove Priority Classification & Add File Upload for Corrected Receipts):**
  - Update `frontend/src/components/LiquidationCorrections/LiquidationCorrectionsView.tsx` and `LiquidationTasksList.tsx`:
    - Remove the Priority filter dropdown, `Urgent Priority Flag` subtext, `Request & Priority` column label (→ `Request ID`), priority badges, and Priority selector in the Create Task modal.
  - Update `frontend/src/components/LiquidationCorrections/SubmitCorrectionModal.tsx`:
    - Replace the `Corrected Receipts Reference / URL *` text input with a direct file upload control (`<input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" />`) that uploads via `POST /api/foms-integration/tasks/{taskId}/upload-proof` and submits the returned `signedUrl` + `resolutionRemarks` / `remarks` to `POST /api/foms-integration/liquidation-tasks/{taskId}/submit-correction`.

> **Phase 4 implementation notes (STARS branch `fix/stars-foms-defects-97-101-and-perf`, local, not yet pushed):**
> - **Shared pieces:** `frontend/src/services/fomsProofUpload.ts` (client-side check mirroring the backend: pdf/png/jpg/jpeg/webp, non-empty, ≤ 10 MB; `uploadFomsProof` posts multipart `file` to `upload-proof` with progress and returns `{ attachmentId, fileName, signedUrl }`) and `frontend/src/components/ProofFileInput/ProofFileInput.tsx` (file picker with file name, size, clear button, progress bar). Used by all three upload points.
> - **4.1:** `TaskView` and `FomsEndorsementPanel` replace the `type="url"` box with `ProofFileInput`. On submit the file is uploaded first and its `signedUrl` goes to `sign-endorsement` as `signedCopyUrl`; if the upload fails, `sign-endorsement` is not called. With no new file the stored URL (shown as a "View current signed copy" link) is sent, or nothing, so the backend's existing latest-task-attachment fallback still applies.
> - **4.2:** `FomsGraphRoutingPanel` has a third sub-tab, **Completed Collection Routes**, with a count badge. Active now excludes completed tasks. Completed rows show outcome, action taken, promised date, notes, coordinator and completion time in place of the routing column, and do not offer "Record Collection Outcome". After a successful outcome submit, the row moves to Completed right away and the refetch confirms it. `CollectionFollowUpList` gains an All / Active / Completed filter and shows the outcome under the status pill. `FomsOverdueAlertItem` gained the Phase 3 outcome fields plus an `isCollectionAlertCompleted` helper. **Deviation (follows the Phase 3 note):** no FOMS sync status is shown because the API does not return one.
> - **4.3:** Removed the coordinator scoping banner, Unassigned KPI, Unassigned chip, client-side `assignedCoordinatorId` filter, the Assign/Reassign buttons and the `Assigned Coordinator (FR-011)` field. `ManagerCoordinatorAssignmentDrawer.tsx` and its two index exports were deleted, along with the now-unused `AssignCoordinatorPayload`, `CoordinatorOption` and `onAssignCoordinator` types. The table column, card, detail modal and search now use **Account Handler** through `getAccountHandlerLabel` (`accountHandlerName || accountHandlerEmployeeNumber || 'Unassigned'`). The same label replaced "Managing Coordinator" in `TaskForm.tsx` and `AIAssignmentView.tsx`, which the plan did not list. `assignedCoordinatorId/Name` stay on the type because the API still returns them.
> - **4.4:** Removed the priority filter, the priority badge, the `Request & Priority` header (now `Request ID`), the Create Task Priority selector ("Schedule & Priority" is now "Schedule") and the "Urgent Priority Flag" subtext. Rejected or overdue rows keep their highlight. STARS tasks still need a priority, so liquidation tasks are created with the previous default (`High` / level 2). `SubmitCorrectionModal` uploads the file and submits its `signedUrl` with `resolutionRemarks` and `remarks`. A resubmission whose task already has `correctedReceiptsUrl` can keep it without uploading again. Because `TaskView` uses the same modal, it gets the upload too.
> - **Verification:** `npm run build` clean. `npx tsc --noEmit`: 214 errors against a 215 `git stash` baseline, none in touched files. Full `npx vitest run`: 101 files, 1,082 tests, all passing. New `FomsQaDec19Phase4.test.tsx` adds 15 tests. Tests rewritten because they asserted removed behavior: liquidation priority badge and URL submit (`FomsLiquidationIntegration`), FR-011 coordinator scoping and the assign drawer (`FomsClientSyncIntegration`, now 5 Account Handler tests), and the drawer test in `QaV4Phase4Defects`. No backend change in this phase, so backend and DMS tests were not run.

### Phase 5: Regression, Edge-Case & Performance Verification, Archive, Report & PRs
- [x] **5.1 (FOMS Backend Verification):** Run `dotnet build` and `dotnet test` in `FOMS-System-Repository/foms-backend`. Add unit/regression tests covering:
  - `GetStarsAccountsReceivable` reading active `_context.Invoices` with client ID, contact details, address, and latest `InvoiceFollowUpLog` outcome (`O(N+M)` performance verified).
  - `ProcessCollectionOutcomeAsync` upserting `StarsCollectionTask` when none existed (Push AR to STARS flow).
  - `GetClientSyncPayloadsAsync` exact count & Active/Inactive parity with `ClientsController` (no legacy `_fomsDb` inflation).
  - `ApprovePaymentInternal` notifying STARS even when `inv` fallback uses `payment.InvoiceNo`.
- [x] **5.2 (FOMS Frontend Verification):** Run `npm run build`, `npm run lint` (on touched files), and `npm test` in `FOMS-System-Repository/foms-frontend`. Add tests for:
  - `StarsCollectionWorkflow` displaying all Integration 3 spec fields (Client Account ID, contact details, address, due date, amount due, aging bucket) and STARS outcome in Sync Feed.
  - `LiquidationValidation` displaying STARS remarks/comments cleanly for `Submitted - Pending Finance Review`.
- [x] **5.3 (STARS Backend Verification):** Run `dotnet build` and `dotnet test` in `STARS/backend`. Add unit/regression tests covering:
  - `POST api/foms-integration/tasks/{taskId}/upload-proof` (valid PDF/image upload by assignee & coordinator, rejects invalid extension / unauthorized user, returns signed URL).
  - `ProcessPaymentStatusWebhookAsync` invalidating AR sync cooldown and `GetPaymentsAsync` returning synced payments for both Manager and Coordinator.
  - `GetClientAccountsAsync` & `ProcessClientBatchSyncWebhookAsync` reconciling stale clients and preserving exact Active/Inactive counts without phantom AR backfill, plus returning `AccountHandler`.
  - `SendLiquidationCorrectionCallbackAsync` preserving `ResolutionRemarks` and falling back to latest user `TaskComment` before boilerplate.
  - Regression: verify existing Integration 1 PDF proxy (#95), pending-payment gate (Integ 2), and TIN ID (#92) tests remain green.
- [x] **5.4 (STARS Frontend Verification):** Run `npm run build` and `npm test` in `STARS/frontend`. Add/update tests for:
  - Endorsement modal file upload (Defect #97) in `TaskView` and `FomsEndorsementPanel`.
  - Completed Collection Routes sub-tab (Defect #99) in `FomsGraphRoutingPanel`.
  - Account Handler display & removal of `Assigned Coordinator (FR-011)` (Defect #100) in `ClientManagementView`, `ClientAccountsList`, and `ClientDetailModal`.
  - Priority removal & Corrected Receipt file upload (Defect #101) in `LiquidationCorrectionsView`, `LiquidationTasksList`, and `SubmitCorrectionModal`.
- [x] **5.5 (Edge-Case Checklist):**
  - Oversized (>10 MB) or disallowed file extension (`.exe`, `.sh`) rejected cleanly in both endorsement and liquidation upload modals.
  - Pending-validation payments remain blocked from syncing to STARS (Integ 2 regression), while validated/approved payments sync immediately.
  - Disputed/excluded invoices remain gated by FR-034 in FOMS collection dispatch (Integ 3 regression).
  - Newly created FOMS clients continue syncing immediately to STARS while inactive/deactivated clients reflect `Inactive` status (Integ 4).
  - Liquidation submission with empty `ResolutionRemarks` but existing task comments forwards the actual task comment to FOMS (Integ 5).
- [x] **5.6 (Archive & Report):**
  - Check off all phases, move this plan to `docs/archived_implementation_plans/STARS_FOMS_QA_DEC19_DEFECTS_97_101_INTEGRATION_PLAN.md`.
  - Create comprehensive report at `docs/reports/STARS_FOMS_QA_DEC19_DEFECTS_97_101_INTEGRATION_REPORT.md` documenting all modified/created files, root causes, edge cases, and verification results.
- [x] **5.7 (Pull Requests via `gh`):**
  - Push feature branches and open PRs using `gh` (strictly no mention of Claude or any AI in commit messages, PR titles, or PR descriptions):
    - **STARS:** `fix/stars-foms-defects-97-101-and-perf` → `main`
    - **FOMS:** `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf` → `develop`

> **Phase 5 implementation notes (FOMS commit `0c410e58`; STARS test-only commit; both local until 5.7):**
> - **5.1:** Writing the `ApprovePaymentInternal` test exposed a gap in the Phase 1.2 fix: `InvoiceNo` is stored as an empty string (not null) for DMS/no-invoice payments, so `payment.InvoiceNo ?? payment.InvoiceId` never fell through and STARS still was not notified. Added `PickInvoiceRef` (first non-blank reference) and used it at all four STARS notify call sites in `PaymentsController`. New `QaDec19PaymentApprovalStarsNotifyTests` (3 tests: DMS payment with `InvoiceNo`, DMS payment with only `InvoiceId`, regular invoice payment). The other 5.1 bullets were already covered by the Phase 1 tests (live AR feed + contact/outcome fields, task upsert, client sync parity). `dotnet build` clean; `dotnet test FOMS.Tests` 893/893.
> - **5.2:** Existing `qaDec19StarsPhase2.test.tsx` (7 tests) already covers the collection details modal, Sync Feed outcome and liquidation remarks, so no new frontend test was added. `npm run build` and eslint on touched files clean. Full `npx vitest run`: 46 failures on a detached `origin/develop` baseline vs 53 on this branch in a loaded full run. Seven differed from baseline; re-running those files alone, five pass (load timeouts) and the other two (`emp001Flow`, `fmCrudSync` test 8) are in the baseline list. No regression attributable to this work.
> - **5.3:** The Phase 3 test file (25 tests) already covers upload-proof, webhook cooldown invalidation, coordinator payments, client reconcile + Account Handler and callback remarks fallback. Non-DMS `dotnet test`: 2,168/2,168 passed (DMS tests excluded as instructed). The existing #95 PDF proxy, pending-payment gate and TIN ID tests are in that run and green.
> - **5.4:** `npm run build` clean; full `npx vitest run` 101 files, 1,084 tests, all passing. Added two tests to `FomsQaDec19Phase4.test.tsx` for edge case 5.5: the endorsement sign-off panel and the corrected-receipt modal reject `.exe`/`.sh` and oversized files without uploading or submitting (TaskView and the oversize receipt case were already covered).
> - **5.5:** Pending-validation gate (FOMS `StarsIntegrationQaRemediationTests`), FR-034 dispatch exclusion (existing FOMS tests, still green), new-vs-inactive client sync (`GetClientSyncPayloadsAsync_*`), and empty-`ResolutionRemarks` forwarding the latest task comment (`Callback_WithoutResolutionRemarks_UsesLatestUserTaskComment_NotBoilerplate`) are all covered by passing tests.
> - **5.6:** Plan archived to `docs/archived_implementation_plans/` and report written to `docs/reports/`.
