# Implementation Plan: STARS ↔ FOMS Integration QA Dec 21 & Defects #97, #98, #100, #102 Fix + Performance Optimization

> **Status:** Completed (2026-12-21) — all phases implemented, verified and archived  
> **STARS Target Base Branch:** `origin/main`  
> **STARS Backup Branch:** `backup/main-before-stars-foms-qa-dec21-fix`  
> **STARS Feature Branch:** `fix/stars-foms-qa-dec21-defects-97-98-100-102-and-perf`  
> **FOMS Target Base Branch:** `origin/develop`  
> **FOMS Backup Branch:** `backup/develop-before-foms-stars-qa-dec21-fix`  
> **FOMS Feature Branch:** `fix/foms-stars-qa-dec21-integ-2-3-4-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_REPORT.md`

---

## 1. Stack & Verification Commands

| Repo | Stack | Build / Typecheck / Lint | Tests |
| :--- | :--- | :--- | :--- |
| **STARS** | .NET / C# (`STARS.sln`), React 18 + TypeScript + Vite 8 (`frontend`) | `dotnet build backend/Backend.csproj` · `npm run build` (in `frontend`) | `dotnet test backend/Tests/Backend.Tests.csproj` · `npm test` (in `frontend`) |
| **FOMS** | .NET / C# (`FOMS.sln`), React 19 + TypeScript + Vite 8 (`foms-frontend`) | `dotnet build foms-backend/FOMS.Api/FOMS.Api.csproj` · `npm run build` · `npm run lint` (in `foms-frontend`) | `dotnet test foms-backend/FOMS.Tests/FOMS.Tests.csproj` · `npm test` (in `foms-frontend`) |

---

## 2. Historical Context & Verified Root Cause Analysis

### Recent Commits & Why Issues Persisted
- **FOMS `3598ffe8` (PR #39 — `4637980a`, `0da72de5`, `0c410e58`):** Merged to `develop` (live AR feed, collection task upsert, client sync parity, liquidation remarks).
- **STARS `a32abb0`, `601ae20`, `1c19be8`:** Implemented on `fix/stars-foms-defects-97-101-and-perf` (not yet merged into `origin/main`, whose HEAD is `3a2c236`). Even with those commits, four concrete root causes remain in the codebase:

### Verified Root Causes (FOMS Dec 20/21 QA Report ↔ STARS Defects #97, #98, #100, #102)

#### 1. Integration 1 — STARS Defect #97 (`Reopened`: `"fix the FE"`; FOMS QA: Passed)
- **Status:** Second defect (file upload for Signed Receiving Copy) is fixed; `"fix the FE"` remains reopened.
- **Verified Root Causes:**
  1. **Button Overlap in Task Details (`frontend/src/components/TaskView/TaskView.tsx`, lines 3440–3465 & `TaskView.css`):** `InvoicePdfCard` (`Preview` + `Download` buttons) is rendered inline inside the narrow `INVOICE NUMBER` `.tv-foms-stat-group` cell, causing the buttons to overflow horizontally directly on top of the `30-DAY PAYMENT DUE` (`Triggers on client sign-off`) column (verified in screenshot 3).
  2. **Button Spacing & Test Noise in Endorsement Table (`frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx`):** The `INVOICE VALUE` column stacks `Preview` + `Download` buttons tightly against the `BILLING & DUE DATE` column (screenshot 4) and displays E2E test invoices (`INV-2026-LIVE-7577`, `INV-2026-LIVE-9789`, `INV-2026-LIVE-8423`).
  3. **Error Swallowing & Stale State (`FomsEndorsementPanel.tsx`):** `handleSubmitSignedCopy` (lines 679–714) catches and ignores API failures while falsely marking items `Endorsed`/`Synced`; `handleRetryAllFailed` (lines 750–770) marks all `Failed` items `Synced` regardless of outcome; `localStorage.getItem('stars_created_endorsements')` can override backend Pending vs. Active state.

#### 2. Integration 2 — FOMS QA (`Passed; FOMS Defect`) & STARS Defect #98 (`Reopened`: `"remove all test data"` + Total Outstanding Mismatch: STARS ₱9,574,870.23 / 440 invoices vs. FOMS ₱1,230,814.04)
- **FOMS Defect (PDF Figures 1 & 2):** FOMS **Payment Summary** only shows a single combined `Aging & Due Indicator` pill (`Paid`) and does not explicitly display **Aging Status**, **Due Date**, and **Last Updated Date** as separate rows (consistent with STARS).
  - **Root Cause:** `PaymentsController.cs` (`MapPayment`, lines 354–405) returns `dueDate` and `agingBucket`, but omits `lastUpdatedAt` (`p.ValidatedAt ?? p.RejectedAt ?? p.DateRecorded ?? p.SubmittedAt`). `foms-frontend/src/pages/Payments.tsx` (lines 2762–2795) renders only `Aging & Due Indicator`.
- **STARS Defect #98 (`remove all test data` + Total Outstanding / Invoice Count Mismatch — Screenshots 1 & 2):**
  - **Root Causes:**
    1. **FOMS AR Feed Overlays Legacy SQL Rows (`foms-backend/FOMS.Api/Controllers/IntegrationController.cs`, `GetStarsAccountsReceivable`):** FOMS's own **Accounts Receivable** page (`ReceivablesController.GetArRecords` — **₱1,230,814.04**) reads only `_context.Invoices`, whereas `GET api/integration/stars/accounts-receivable` also overlays legacy `_fomsDb.AccountsReceivable` rows (introducing stale/seeded/test rows like `INV-DMS-ON-2026-...` for ₱1,000,000.00).
    2. **STARS Double-Counts Local Task Tables in Dashboard Totals (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, lines 1605–1710):** `GetDashboardFinancialSummaryAsync` sums `FomsClientFinancialStatuses` and **then adds** amounts from `TaskFomsInvoiceDetails`, `TaskFomsCollectionDetails`, and `generalFomsTasks` on top — inflating `TotalOutstanding` to **₱9,574,870.23** and `OverdueExposure` to **₱5,895,651.08**!
    3. **STARS Test-Record Filter Too Narrow (`FomsIntegrationService.cs`, line 3495):** `IsTestMockFomsRecord` only matches `[INTEGRATION-TEST]`, leaving `INV-2026-LIVE-*` (visible in Screenshot 4), `PROBE-*`, `CLI-LIVE-E2E-*`, `INV-LIVE-*`, `LIQ-2026-LIVE-*`, `INV-TEST-*`, and `CLI-TEST-*` in totals and lists.
    4. **No AR Snapshot Reconciliation & Paid Balance Not Clamped (`SyncLiveAccountsReceivableAsync`):** Stale/deleted/voided rows remain in `FomsClientFinancialStatuses` (440 rows accumulated) and `Paid` rows can keep a non-zero `OutstandingBalance`.

#### 3. Integration 3 — FOMS QA (`Failed`) & STARS Defect #102 (`Opened`: STARS does not receive or display AR / Collection Alerts sent from FOMS)
- **Verified Root Causes:**
  1. **Live AR Pull Clobbers Staged Alerts (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`):** `ProcessOverdueAlertWebhookAsync` stages alerts in `FomsClientFinancialStatuses` with `CurrentStatus = "Overdue"`, `DueStatus = "Overdue"`. Immediately afterward, `SyncLiveAccountsReceivableAsync` pulls `GET api/integration/stars/accounts-receivable` from FOMS (where the invoice status is `"Pending Endorsement"` / `"Sent"` / `"Current"` with a future `dueDate`) and **overwrites** `CurrentStatus`, `DueStatus`, and `NextDueDate`. `GetAllCollectionAlerts` (line 586) filters `CurrentStatus == "Overdue" || NextDueDate < nowUtc`, so **the alert disappears from STARS**.
  2. **Completed-Task Shadowing (`backend/Controllers/FomsIntegrationController.cs`, line 575):** `GetAllCollectionAlerts` excludes every invoice present in `TaskFomsCollectionDetails` — **including Completed and Cancelled tasks** — hiding newly pushed alerts for invoices that had a prior completed task.
  3. **FOMS Silent Skip on Manual Re-Push (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`, line 1196):** `SendOverdueAlertAsync` skips posting to STARS whenever `trackedTask.StarsDispatchStatus == "Synced"`, even when the user explicitly clicks **"Push AR to STARS"**.
  4. **STARS Frontend Fallback & Error Masking (`frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx`, lines 210–230):** When `GET /api/foms-integration/collection-alerts` returns `[]`, it falls back to `/api/Task?search=[Collection Follow-up]` (which cannot see staged `pending-ar-*` alerts) and silently swallows fetch errors.

#### 4. Integration 4 — FOMS QA (`Failed`) & STARS Defect #100 (`Reopened`: 169 = 166 Active + 3 Inactive in FOMS vs. 187 all Active in STARS)
- **Verified Root Causes:**
  1. **FOMS Drops Archived Zero-Balance Inactive Clients (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`, line 2223 vs. `ClientsController.cs`, line 159):** Finance Manager (`CanViewArchivedRecords == true`) sees **all 169** clients in FOMS Client Management (166 Active + 3 Inactive, including archived zero-balance clients). `GetClientSyncPayloadsAsync` filtered `.Where(c => !c.Archived || c.CurrentBalance > 0m)`, **omitting** those 3 Inactive clients so STARS never received them as `Inactive`.
  2. **STARS Test/Redundant Client Rows Retained (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, line 2374):** `RemoveStaleClientAccounts` skips rows matching `IsTestMockFomsRecord` and does not prune legacy E2E/test/duplicate rows absent from FOMS's authoritative list, leaving inflated client counts in STARS.

#### 5. Integration 5 — Passed on Both FOMS and STARS
- No functional changes required; run full regression tests to guarantee zero breakage.

---

## 3. Execution Guardrails
- **Minimal & Optimal:** No new NuGet/npm packages, no DB schema migrations, surgical diffs only.
- **Performance First:** Single-pass `AsNoTracking()` + `Dictionary`/`HashSet` reconciliation (`O(N + M)`), no N+1 queries, no redundant HTTP calls.
- **Fullstack Alignment:** Backend DTO/query changes are paired 1:1 with their frontend consumers in both repos.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on the same issue, **STOP**, report the exact error, and write a blocker report instead of retrying blindly.
- **Clean PRs & Commits:** Never include "Claude", "AI", or any AI attribution in commit messages, PR titles, or PR bodies.
- **Branching & Backup:** Always branch off `origin/main` (STARS) and `origin/develop` (FOMS) after creating and pushing backup branches.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Points & Feature Branches
- [x] **0.1** Fetch latest `origin` in both `STARS` and `FOMS-System-Repository`.
- [x] **0.2** In `STARS`: confirm whether PR for `fix/stars-foms-defects-97-101-and-perf` is merged into `origin/main` (if not, include its verified commits or merge first per user preference); keep pre-existing local edit on `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` unstaged/out of scope; create and push backup branch `backup/main-before-stars-foms-qa-dec21-fix` from `origin/main`; checkout `fix/stars-foms-qa-dec21-defects-97-98-100-102-and-perf` from `origin/main`.
- [x] **0.3** In `FOMS-System-Repository`: create and push backup branch `backup/develop-before-foms-stars-qa-dec21-fix` from `origin/develop`; checkout `fix/foms-stars-qa-dec21-integ-2-3-4-and-perf` from `origin/develop`.
  - **Phase 0 notes (done 2026-12-21):** PR #142 (`fix/stars-foms-defects-97-101-and-perf`) was already merged; `origin/main` is now `12661f1`, so commits `a32abb0`/`601ae20`/`1c19be8` are in the base. The `OpAdmin_Dashboard.tsx` local edit was no longer present. FOMS `origin/develop` is now `762ac7c0` (PR #40). Both backup branches pushed; both feature branches created from the fresh bases.

### Phase 1: FOMS Fullstack Fixes (`FOMS-System-Repository`)
- [x] **1.1 (Integ 2 — Payment Summary Backend Fields):**
  - Update `foms-backend/FOMS.Api/Controllers/PaymentsController.cs` (`MapPayment`): return `lastUpdatedAt` (`ManilaTime.FormatTimestampIso(p.ValidatedAt ?? p.RejectedAt ?? p.DateRecorded ?? p.SubmittedAt)`) alongside `dueDate` and `agingBucket` / `derivedAgingBucket`.
- [x] **1.2 (Integ 2 — Payment Summary Frontend Separate Rows):**
  - Update `foms-frontend/src/types/entities.ts` (add optional `lastUpdatedAt?: string` on payment type if missing) and `foms-frontend/src/pages/Payments.tsx` (lines 2762–2795):
    - Replace the single combined `Aging & Due Indicator` row in the **Payment Summary** card with three explicit, separate rows matching STARS:
      1. **Aging Status** (derived bucket / `Current` / `Paid` / `Pending Validation` badge)
      2. **Due Date** (formatted `viewPayment.dueDate` or `—`)
      3. **Last Updated Date** (formatted `viewPayment.lastUpdatedAt || viewPayment.validatedAt || viewPayment.dateRecorded` or `—`)
- [x] **1.3 (Integ 3 — Allow Manual Re-Push of AR Alert to STARS):**
  - Update `foms-backend/FOMS.Application/Interfaces/IStarsIntegrationService.cs`, `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`SendOverdueAlertAsync`), and `foms-backend/FOMS.Api/Controllers/IntegrationController.cs` (`TriggerOverdueAlert`):
    - Add `bool forceResend = false` to `SendOverdueAlertAsync` (default `false` preserves automatic idempotency).
    - Pass `forceResend: true` from `POST api/integration/stars/trigger-overdue-alert/{invoiceNo}` so clicking **"Push AR to STARS"** always transmits the alert to STARS instead of silently skipping.
- [x] **1.4 (Integ 2 & 3 — Authoritative FOMS AR Feed Matching `ReceivablesController` Total):**
  - Update `foms-backend/FOMS.Api/Controllers/IntegrationController.cs` (`GetStarsAccountsReceivable`):
    - Use `_context.Invoices.AsNoTracking()` (non-draft, non-review, non-void, `(!i.Archived || i.Balance > 0m)` — matching `ReceivablesController.GetArRecords` 1:1) as the authoritative source; only fall back to legacy `_fomsDb.AccountsReceivable` when `_context.Invoices` is empty, so legacy/test SQL rows never inflate STARS's Total Outstanding above FOMS's `TOTAL AR` (₱1,230,814.04).
- [x] **1.5 (Integ 4 — Authoritative 1:1 Client Sync Including Inactive/Archived Clients):**
  - Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`GetClientSyncPayloadsAsync`):
    - Query all `_context.Clients.AsNoTracking()` (excluding explicit test/mock records, matching Finance Manager's 169-client view in `ClientsController.GetClients()`) instead of dropping archived zero-balance clients.
    - Map `Status = (c.Archived || !c.IsActive || Status in {"Inactive", "Suspended", "Archived"}) ? "Inactive" : "Active"` so FOMS sends all **169 clients (166 Active, 3 Inactive)** accurately.
  - **Phase 1 notes (done 2026-12-21, FOMS commit `1ba494e4`, not pushed yet — push/PR is step 4.5):**
    - 1.1: `DateRecorded` is a string column, so `lastUpdatedAt` = ISO `ValidatedAt ?? RejectedAt`, else `DateRecorded`, else ISO `SubmittedAt`.
    - 1.2: Rows carry `data-testid` `payment-summary-aging-status` / `-due-date` / `-last-updated` for the Phase 4.1 test. `Payment` type gained optional `dueDate`, `agingBucket`, `derivedAgingBucket`, `lastUpdatedAt`.
    - 1.3: STARS does not dedupe inbound overdue alerts by `Idempotency-Key`, so a forced resend keeps the same correlation id. Automatic callers (`CreateCollectionFollowUpTaskAsync`) keep `forceResend: false`.
    - 1.4: Feed loads `_context.Invoices` with `(!Archived || Balance > 0)` and no `Take(2000)` cap. Draft / review / void / cancelled / disputed stay excluded (FR-034). Legacy AR rows are read only when `_context.Invoices` has no rows. In live mode, DMS payment rows are listed only when settled (Approved / Validated / Paid, 0 balance), since unvalidated ones are not in `TOTAL AR` and must not reach STARS (Integ 2 gate). Remaining difference: FOMS `TOTAL AR` also counts Draft / Disputed invoices with a balance, which STARS deliberately never receives.
    - 1.5: FOMS has no test-record convention, so the explicit markers are `[INTEGRATION-TEST]`, `CLI-LIVE-E2E`, `CLI-TEST-`, `PROBE-` (code or name). The legacy SQL fallback now triggers on an empty client table (not an empty filtered result). `SyncClientToStarsAsync` now also maps `Suspended` to Inactive, so a single push can't flip a batch-synced status.
    - Tests: 4 existing tests encoded the old archived-exclusion contract and were updated. FOMS backend 911/911 pass. `npm run build` (tsc + vite) and eslint on touched files pass. Payments-related vitest: 14 failures in `emp001Flow` / `fmCrudSync`, identical on a `git stash` baseline (pre-existing).

### Phase 2: STARS Backend Fixes, Alert Protection & Test-Data Reconciliation (`STARS`)
- [x] **2.1 (Integ 2 / Defect #98 — Unified Test-Record Filter, AR Reconciliation & Exact Total Parity):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - Expand `IsTestMockFomsRecord` to match explicit E2E/probe/test markers (`[INTEGRATION-TEST]`, `PROBE-`, `CLI-LIVE-E2E`, `INV-2026-LIVE-`, `INV-LIVE-`, `LIQ-2026-LIVE-`, `INV-TEST-`, `CLI-TEST-`) consistently across all FOMS read endpoints (`GetDashboardFinancialSummaryAsync`, `GetPaymentsAsync`, `GetClientAccountsAsync`, `GetAllEndorsements`, `GetAllCollectionAlerts`, `GetAllLiquidationCorrections`).
    - In `SyncLiveAccountsReceivableAsync`:
      - When FOMS returns a complete live AR snapshot (`count` matches array length, 0 skipped rows), remove stale/test/redundant `FomsClientFinancialStatuses` rows absent from FOMS (preserving active non-test `InvoiceStatus == "CollectionAlert"` rows) in `O(N + M)`.
      - Clamp `Paid` rows (`string.Equals(paymentStatus, "Paid", ...)` or `string.Equals(status, "Paid", ...)`) to `OutstandingBalance = 0m` so STARS never displays a Paid invoice with a non-zero balance (Figure 2).
    - In `GetDashboardFinancialSummaryAsync` (lines 1605–1710):
      - When `FomsClientFinancialStatuses` has live synced records from FOMS (`records.Count > 0`), compute `TotalOutstanding`, `OverdueExposure`, `TrackedInvoices`, `OverdueInvoices`, and `ClientSummaries` strictly from the reconciled `FomsClientFinancialStatuses` without double-counting `TaskFomsInvoiceDetails`, `TaskFomsCollectionDetails`, or `generalFomsTasks` on top — ensuring STARS `TOTAL OUTSTANDING` matches FOMS `TOTAL AR` 1:1. (Retain task-table fallback only when `records.Count == 0`.)
- [x] **2.2 (Integ 3 / Defect #102 — Protect Staged Collection Alerts & Fix Visibility):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - In `ProcessOverdueAlertWebhookAsync`: set `InvoiceStatus = "CollectionAlert"` (alongside `CurrentStatus = "Overdue"`, `DueStatus = "Overdue"`) on the staged `FomsClientFinancialStatuses` row so live AR pulls cannot clobber it.
    - In `SyncLiveAccountsReceivableAsync`: preserve `InvoiceStatus = "CollectionAlert"` while `outBal > 0m`; clear it only when the invoice is settled (`outBal <= 0m` or `Paid`).
  - Update `backend/Controllers/FomsIntegrationController.cs` (`GetAllCollectionAlerts`):
    - Include `fs.InvoiceStatus == "CollectionAlert"` in the `pendingOverdueStatuses` query (`fs.OutstandingBalance > 0 && (fs.InvoiceStatus == "CollectionAlert" || fs.CurrentStatus == "Overdue" || fs.DueStatus == "Overdue" || (fs.NextDueDate != null && fs.NextDueDate < nowUtc))`).
    - Exclude from `pendingOverdueStatuses` ONLY invoices that have an **active** (non-`Completed`, non-`Cancelled`) `TaskFomsCollectionDetail`, so newly pushed alerts for previously completed invoices are never shadowed.
- [x] **2.3 (Integ 4 / Defect #100 — Complete Client Count & Status Parity):**
  - Update `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`RemoveStaleClientAccounts`):
    - When reconciling against a complete authoritative FOMS client list (`GetClientAccountsAsync` and `ProcessClientBatchSyncWebhookAsync`), remove **all** stale, duplicate, and test/redundant `FomsClientAccounts` rows not present in FOMS's authoritative ID set so STARS Total / Active / Inactive counts match FOMS 1:1 (169 total = 166 Active + 3 Inactive).
  - **Phase 2 notes (done 2026-12-21, STARS backend only, not pushed yet — push/PR is step 4.5):**
    - 2.1 filter: `IsTestMockFomsRecord` (now `public`) matches `[INTEGRATION-TEST]` / `CLI-LIVE-E2E` anywhere, and `PROBE-`, `INV-2026-LIVE-`, `INV-LIVE-`, `LIQ-2026-LIVE-`, `INV-TEST-`, `CLI-TEST-` as id prefixes (in task titles: as the prefix of any word). Prefix matching keeps real ids such as `INV-DMS-WB-LIVE-938377` and `INV-PROBE-1`. SQL-side twins: `ExcludeTestFinancialStatuses` (`GetPaymentsAsync`, so paging stays correct) and the same loop in `GetClientAccountsAsync`. Endorsement title-parsed tasks and `GetLiquidationTasksAsync` now also run the shared filter; alerts / dashboard already did.
    - 2.1 deliberate contract change: an older test asserted that `INV-2026-LIVE-*` invoices of real clients are real data. Per this plan (QA: "remove all test data", Screenshot 4) they are now hidden; that test and 4 others encoding the old contract were updated (live-prefix ids replaced by real-looking ids; test client rows now removed by reconcile).
    - 2.1 AR reconcile: runs only when the FOMS payload has a numeric `count` equal to the array length, no malformed rows, and at least one row (FOMS's feed always sends `{isSuccess, count, items}`). A payload without `count`, a mismatch, an HTTP error or an empty list never deletes. Kept despite absence: non-test `CollectionAlert` rows with a balance. Paid clamp: `status` or `paymentStatus` Paid ⇒ `OutstandingBalance = 0`.
    - 2.1 dashboard: when non-test AR rows exist, totals / counts / client summaries come only from them. Task tables are not even queried then, except for Coordinators (needed to work out managed clients), and are emptied before aggregation. Fallback to task tables only when there are no AR rows.
    - 2.2 alert protection: the staged row gets `InvoiceStatus = "CollectionAlert"` (constant `FomsIntegrationService.CollectionAlertInvoiceStatus`). While the balance is open the AR pull keeps the alert's `CurrentStatus` / `DueStatus` / `NextDueDate` / `AgingBucket` (amounts still follow FOMS); when FOMS reports it settled the marker is replaced by the FOMS status. `ProcessPaymentStatusWebhookAsync` keeps the marker on unpaid updates too. A re-pushed alert on a row marked Paid with a balance resets `PaymentStatus` to Unpaid, so the AR pull's "never regress Paid" guard can't freeze it.
    - 2.2 shadowing: only an active task hides a pending row. To avoid every completed collection task's still-overdue invoice reappearing as "Awaiting Task", a Completed / Cancelled task still hides a plain overdue row, but never an explicit `CollectionAlert`. `LinkTaskToCollection` consumes the marker (`InvoiceStatus = "Overdue"`), so a handled alert doesn't come back after completion while a fresh FOMS push does. The pending query also matches `DueStatus == "Overdue"`.
    - 2.3: the test-row exemption in `RemoveStaleClientAccounts` is gone (FOMS now sends Inactive / archived clients, Phase 1.5). Blank-id rows are removed too. The batch webhook reconciles only when every row in the batch is valid (edge case 4.3); the pull path already required a complete list.
    - Tests: new `backend/Tests/FomsIntegration/FomsQaDec21Phase2Tests.cs` (25 cases: filter markers, payments filter, complete / incomplete / HTTP-error AR snapshots, Paid clamp, no double count + fallback, alert surviving the pull and a prior completed task, alert cleared on Paid, link consumption / no resurfacing / fresh push, payment webhook keeping the marker, 169 = 166 + 3 batch, malformed batch). FOMS-filtered suite 144/144; full STARS backend (DMS tests excluded) 2,193/2,193.

### Phase 3: STARS Frontend Fixes & Alignment (`STARS`)
- [x] **3.1 (Integ 1 / Defect #97 — Fix Endorsement Button Overlap, Spacing & State Integrity):**
  - Update `frontend/src/components/TaskView/TaskView.tsx` (lines 3440–3465) and `frontend/src/components/TaskView/TaskView.css`:
    - Move `InvoicePdfCard` (`Preview` + `Download` buttons) out of the cramped `INVOICE NUMBER` `.tv-foms-stat-group` cell into its own dedicated **Invoice Document (PDF)** grid item inside `.tv-foms-grid` (next to `Signed Receiving Copy`) so the buttons never overlap `30-DAY PAYMENT DUE` (`Triggers on client sign-off`) (Screenshot 3).
    - Add `min-width: 0; overflow-wrap: anywhere` on `.tv-foms-stat-group` so adjacent stat cells can never collide on any viewport width.
  - Update `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx` and `frontend/src/components/FomsFinancialMetrics/InvoicePdfCard.tsx`:
    - Ensure the `INVOICE VALUE` column in `Invoices Awaiting STARS Task Assignment` has adequate `min-width` and clean `Preview` / `Download` button spacing (`gap: 6px; margin-top: 6px; white-space: nowrap`) so buttons never crowd `BILLING & DUE DATE` (Screenshot 4).
    - In `handleSubmitSignedCopy`: stop swallowing API errors; on failure show `toastError(...)` and keep the modal open without falsely mutating local state to `Endorsed`/`Synced`.
    - In `handleRetryAllFailed`: only update `fomsSyncStatus` to `'Synced'` for endorsements whose `resend` call actually succeeded.
    - Remove `localStorage` (`stars_created_endorsements`) override from `isItemCreatedAsTask` so Pending vs. Active endorsement tabs always reflect authoritative backend state.
- [x] **3.2 (Integ 3 / Defect #102 — Reliable Collection Alert Display):**
  - Update `frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx`:
    - When `GET /api/foms-integration/collection-alerts` succeeds (even with `[]`), use its response directly instead of falling back to `/api/Task?search=[Collection Follow-up]` (only fall back on actual HTTP error, and display an inline error banner with Retry).
    - Ensure staged `Awaiting Task` alerts (`pending-ar-*`, `starsTaskId === null`) always appear in the **Pending / Awaiting STARS Task** sub-tab with accurate client contact, address, aging, and amount due.
  - **Phase 3 notes (done 2026-12-21, STARS frontend + one backend field, not pushed yet — push/PR is step 4.5):**
    - 3.1 Task Details: the PDF card left the `INVOICE NUMBER` stat and is now its own `Invoice Document (PDF)` grid item (`data-testid="tv-invoice-document-pdf"`, full file card) placed right before `Signed Receiving Copy`. `.tv-foms-stat-group` got `min-width: 0; overflow-wrap: anywhere`, and `.tv-foms-grid-item` got `min-width: 0`.
    - 3.1 Endorsement tables: both `INVOICE VALUE` columns (Awaiting and Active) use class `foms-invoice-value-col` (`min-width: 190px; padding-right: 18px`). The compact `InvoicePdfCard` is now a wrapping block row (`display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px`) and every button is `white-space: nowrap`. The E2E invoices in Screenshot 4 (`INV-2026-LIVE-*`) were already hidden by the Phase 2.1 backend filter.
    - 3.1 State integrity: `handleSubmitSignedCopy` shows `toastError` on a failed save (HTTP error or `isSuccess: false`), keeps the modal open and leaves the row unchanged. On success it applies what the backend saved (`endorsementStatus`, `fomsSyncStatus`, `actualReceivedDate`, `signedReceivingCopyUrl`, `lastSyncedAt`) instead of always writing `Endorsed` / `Synced`; the backend returns `PendingReview` until the Coordinator approves (Defect 91). `handleRetryAllFailed` marks as `Synced` only the task ids whose resend succeeded. It shows a success toast when all of them resent, and an error toast naming how many still failed otherwise.
    - 3.1 Pending vs Active: the `localStorage` (`stars_created_endorsements`) read and write is gone from the panel. To give the frontend an authoritative backend signal, `GET /api/foms-integration/endorsements` now returns `isStarsTaskCreated` (no schema change). It is `false` while the detail still points at the FOMS webhook's staging task (that task and the detail are created with the same `CreatedAt`), and `true` once a STARS user's task is linked, or for an endorsement task with no detail row. The in-memory `createdItemIds` set only bridges the moment between task creation and the refetch. `AIAssignmentView` and the two dashboards still use that key for their own counters, which is outside this panel's scope.
    - 3.1 extra fix: link-endorsement keeps the webhook placeholder task when it has an assignment (the auto-routed coordinator), and that task then came back as a second row for the same invoice through the "tasks without detail" branch. That branch now skips invoices already backed by a detail row.
    - 3.2: a successful alerts response (`[]` included) is final. Only an HTTP error or `isSuccess: false` falls back to `/api/Task`, and it shows an inline `role="alert"` banner (`collection-alerts-error-banner`) with a Retry button (`collection-alerts-retry-btn`) that clears the banner on success. Rows from the endpoint are normalized (null `agingStatus` / `daysOverdue` / `amountDue` / `starsTaskId`), so a staged alert can never crash the aging filters. Every row now shows the contact person and number (`alert-contact-*`) and the address (`alert-address-*`) under the client.
    - Tests: new `frontend/src/test/FomsQaDec21Phase3.test.tsx` (11 cases: localStorage ignored / backend split, failed sign-off keeps modal, saved state applied, partial and full Retry All, PDF column layout, Task Details PDF placement, empty alerts without fallback, staged alert row details, null aging fields, HTTP error banner + fallback + Retry). New `backend/Tests/FomsIntegration/FomsQaDec21Phase3Tests.cs` (3 cases: staged = not created, linked user task = created with no duplicate placeholder row, task without detail = created). `FomsFinancialMetricsView.test.tsx` mock updated: it relied on the old "empty alerts → /api/Task" fallback, so its alerts endpoint now rejects. Results: full STARS vitest 102 files / 1,095 tests pass; `npm run build` passes; `tsc --noEmit` 214 errors both with and without the change (none in touched files); full STARS backend (DMS excluded) 2,196/2,196.
    - Follow-up (Defect #98 "remove all test data" — test rows are deleted, not only hidden): the live DB is reachable only from the deployed app, so the cleanup runs there.
      - The AR feed ingest now skips test invoices; they still count as seen, so the snapshot stays complete.
      - New `PurgeTestFomsRecordsAsync` deletes test rows from the five FOMS mirror tables: AR rows, client accounts, and endorsement / collection / liquidation details. These are leaf tables nothing references. It fetches candidates with a SQL prefilter (same markers / prefixes) and confirms each row with `IsTestMockFomsRecord`.
      - Rows younger than 1 h are skipped so a running E2E suite isn't broken; they are already hidden from totals meanwhile.
      - It runs in `GetDashboardFinancialSummaryAsync` once per sync cooldown; a failure only logs.
      - STARS tasks are never deleted.
      - Tests: `FomsTestDataCleanupTests.cs` (3 cases). Backend 2,199/2,199.

### Phase 4: Verification, Regression & Edge-Case Tests, Archive, Report & PRs
- [x] **4.1 (FOMS Backend & Frontend Verification):**
  - Run `dotnet build` and `dotnet test` in `FOMS-System-Repository/foms-backend`. Add/update tests for:
    - `MapPayment` returning `lastUpdatedAt`, `dueDate`, and `agingBucket`.
    - `SendOverdueAlertAsync(invoiceNo, forceResend: true)` transmitting even when previously `Synced` (while default `forceResend: false` preserves idempotent skip).
    - `GetClientSyncPayloadsAsync` returning all non-test clients including archived zero-balance clients with `Status = "Inactive"`.
  - Run `npm run build`, `npm run lint` (touched files), and `npm test` in `FOMS-System-Repository/foms-frontend`. Add test verifying `Payments.tsx` Payment Summary renders separate **Aging Status**, **Due Date**, and **Last Updated Date** rows.
- [x] **4.2 (STARS Backend & Frontend Verification):**
  - Run `dotnet build` and `dotnet test` in `STARS/backend`. Add/update tests for:
    - `ProcessOverdueAlertWebhookAsync` staging `InvoiceStatus = "CollectionAlert"` and surviving a subsequent `SyncLiveAccountsReceivableAsync` pull returning `"Pending Endorsement"` / future due date, then appearing in `GetAllCollectionAlerts` (including when a prior Completed task exists for the same invoice).
    - `SyncLiveAccountsReceivableAsync` reconciling stale/test rows and clamping `Paid` rows to `OutstandingBalance = 0m`.
    - `GetClientAccountsAsync` & `ProcessClientBatchSyncWebhookAsync` reconciling to exact FOMS counts (e.g., 166 Active + 3 Inactive = 169) and removing stale/test/redundant rows.
    - Regression: verify Integration 1 PDF proxy & proof upload (#95/#97), Integration 2 pending-payment gate, Integration 3 completed routes (#99), Integration 4 Account Handler & TIN ID (#92/#100), and Integration 5 remarks & receipt upload (#101) all remain green.
  - Run `npm run build` and `npm test` in `STARS/frontend`. Add/update tests for:
    - `FomsEndorsementPanel` error handling on failed sign-endorsement and partial `handleRetryAllFailed` (Defect #97).
    - `FomsGraphRoutingPanel` displaying staged `pending-ar-*` alerts cleanly without stale `/api/Task` fallback (Defect #102).
- [x] **4.3 (Edge-Case Checklist):**
  - Partial/malformed FOMS AR or client pull (e.g., `count` mismatch or HTTP 500) never deletes valid STARS records.
  - Paid invoice with previously staged `CollectionAlert` clears the alert and sets `OutstandingBalance = 0m` on next sync.
  - Pending-validation payment still blocked from syncing to STARS (Integ 2 regression).
  - Disputed/excluded invoices remain gated by FR-034 in FOMS collection dispatch (Integ 3 regression).
  - Newly created FOMS client syncs immediately to STARS while inactive/archived client reflects `Inactive` status (Integ 4).
- [x] **4.4 (Archive & Report):**
  - Mark all phases checked and move this plan to `docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_PLAN.md`.
  - Write comprehensive report at `docs/reports/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_REPORT.md` with all modified/created files, root causes, edge cases, and test results.
- [x] **4.5 (Pull Requests via `gh`):** FOMS PR [#41](https://github.com/crystalyjoyce/FOMS-System-Repository/pull/41); STARS PR opened from the feature branch together with this archived plan.
  - Push feature branches and open PRs using `gh` (strictly no mention of Claude or any AI in commit messages, PR titles, or PR descriptions):
    - **STARS:** `fix/stars-foms-qa-dec21-defects-97-98-100-102-and-perf` → `main`
    - **FOMS:** `fix/foms-stars-qa-dec21-integ-2-3-4-and-perf` → `develop`
  - **Phase 4 notes (done 2026-12-21):**
    - 4.1: new FOMS `StarsQaDec21Phase4Tests.cs` (11 cases: `lastUpdatedAt` / `dueDate` / `agingBucket` and its fallbacks, default skip vs `forceResend`, forced push still gated by FR-034 and FR-037/FR-041, manual endpoint always forces, live AR feed ignores legacy rows and unvalidated DMS payments with `count` = items, legacy fallback on an empty invoice table, full client payload with Inactive rules and test markers, no legacy fallback when only test clients exist, new client Active / suspended Inactive). New `paymentSummaryAgingDueLastUpdated.test.tsx` (2 cases). FOMS backend 922/922; `npm run build` and ESLint on touched files pass. Full vitest: 46 failures in 18 files, the same 46 on a clean `origin/develop` checkout (pre-existing, not from this branch). FOMS commit `ac048c36`.
    - 4.2: most items were already covered by the Phase 2/3 tests. New STARS `FomsQaDec21Phase4Tests.cs` (6 cases) adds the live client pull: complete 169 list → 166 Active + 3 Inactive with stale / test / duplicate rows removed, and partial / malformed / HTTP 500 / empty pulls deleting nothing; plus a staged alert whose FOMS row is Paid with a leftover balance (clamped to 0, alert cleared). STARS backend (DMS excluded) 2,205/2,205; frontend vitest 102 files / 1,095 tests; `npm run build` passes. Integration 1–5 regression suites green within those runs.
    - 4.3: every edge case maps to a test; see the report's edge-case table.
