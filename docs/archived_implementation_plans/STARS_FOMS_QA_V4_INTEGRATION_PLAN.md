# Implementation Plan: STARS ↔ FOMS Integration QA V.4 & Defect Alignment (80, 81, 82, 84, 85)

> **Status:** Completed & Archived (All Phases Verified)  
> **STARS Target Base Branch:** `origin/main`  
> **STARS Backup Branch:** `backup/main-before-stars-foms-qa-v4-fix`  
> **STARS Feature Branch:** `fix/stars-foms-qa-v4-defects-and-perf`  
> **FOMS Target Base Branch:** `origin/develop`  
> **FOMS Backup Branch:** `backup/develop-before-foms-stars-qa-v4-fix`  
> **FOMS Feature Branch:** `fix/foms-stars-qa-v4-defects-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STARS_FOMS_QA_V4_INTEGRATION_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/STARS_FOMS_QA_V4_INTEGRATION_REPORT.md`

---

## 1. Historical Context & Live Baseline

### Timeline of STARS ↔ FOMS Integration Fixes
- **2026-11-27 – 2026-12-03:** Initial implementation of Integrations 1–5 (`feat/stars-foms-integration-1..5`, `feat/foms-stars-integration-1..5`), followed by QA rounds 1–3 (`fix/stars-foms-integ-1-5-defects-and-perf`, `fix/stars-foms-qa-defects-and-perf`, `fix/stars-foms-defects-78-80-and-qa`, `fix/foms-stars-integ3-ar-sync-and-non-dms-invoices`).
- **2026-12-04 (Latest Production Merges):**
  - **STARS `origin/main`:** PR #72 (`6160ed5`) + PR #75 (`3c6c369`) — `fix(foms-integration): resolve QA Dec 3 defects 80, 81, 82, 84, 85, QA-001, QA-003`.
  - **FOMS `origin/develop`:** PR #29 (`94afd4c6`) — `fix(stars-integration): resolve QA Dec 3 defects 80, 81, 82, 84, 85, QA-001, QA-003, QA-005`.

### Live E2E Baseline (`node api-integration-tests/test-stars-foms-e2e.mjs`)
- **Result:** **35 passed, 4 failed** out of 39 checks against live Azure endpoints (`stars-h8bgfbhghzbdc9fd` & `fomsintegration-amfve2fdccbdgbgy`):
  1. **FAIL (Integ 4):** `PUT /api/foms-integration/clients/CLI-LIVE-E2E-SINGLE/assign-coordinator` → `400 {"isSuccess":false,"message":"Coordinator not found."}` (script sent `Guid.Empty` after PR #72 removed the silent fallback).
  2. **FAIL (Integ 4):** `GET /api/foms-integration/clients?role=Coordinator&coordinatorId=null` → `400` (cascading from failure #1 because `resolvedCoordinatorId` was `null`).
  3. **FAIL (Integ 5):** `POST /api/integration/foms/dispatch-liquidation-callback` → `400 FOMS returned HTTP 400: {"isSuccess":false,"message":"Liquidation 'LIQ-2026-LIVE-8044' not found."}` (script created a synthetic liquidation only in STARS after PR #29 removed the unsafe arbitrary-row fallback in FOMS).
  4. **FAIL (Integ 5):** `POST /api/integration/stars/liquidation-correction-callback` → `400 {"isSuccess":false,"message":"Liquidation 'LIQ-2026-LIVE-8044' not found."}` (same root cause as #3).

---

## 2. Aligned Root Cause Analysis (STARS Perspective ↔ FOMS Perspective)

### Defect Group A — Integration 1: Invoice Due Date & Pending-Endorsement Overdue Status
- **STARS Perspective (Defect #81 — Opened):** Billing & due date on STARS inaccurate (reported default date `11/2/2026`).
- **FOMS Perspective (QA-V4-01 — Pass w/ Remaining Observation):** Invoice `INV-2026-LIVE-3285` displays `Issue Date: Dec 3, 2026`, `Due Date: Dec 2, 2026`, `Pending Endorsement`, `Actual Client Received Date: Awaiting physical delivery`, and an invalid **`Overdue (2d)`** indicator. Per FR-028, the 30-day payment term starts only upon actual client receipt.
- **Verified Root Causes:**
  1. **FOMS Backend (`foms-backend/FOMS.Api/Controllers/InvoicesController.cs`, lines 142–146):** `MapToFrontend` calculates `isOverdue = !isPaid && i.Balance > 0m && DateTime.TryParse(i.DueDate, out var dt) && DateTime.UtcNow.Date > dt.Date` **without guarding for pending endorsement** (`i.ReceivedDate == null && endorsementLink?.ActualReceivedDate == null` when `starsStatus` is `PendingEndorsement` / `EndorsementRequested` or `DocumentStatus` is `Draft`/`For Review`/`Approved` awaiting client receipt).
  2. **FOMS Frontend (`foms-frontend/src/constants/integrationStatuses.ts` & `src/components/InvoiceModal.tsx`, lines 707–734):** `computeInvoiceAgingMetrics` / `getDueStatusDisplay` never checks pending-endorsement state, and `InvoiceModal.tsx` renders `Payment Due Date (30-Day Term)` with `invoice.dueDate` + `Overdue (Nd)` badge even when `effectiveReceivedDate` is `null` (`Awaiting physical delivery`).
  3. **FOMS Backend (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`, lines 1148–1149):** Fallback invoice creation sets `DueDate = DateTime.UtcNow.AddDays(-1)` (which can be earlier than `CreatedAt`/`IssueDate` on non-overdue records).
  4. **STARS Frontend (`frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx`, lines 217–218):** Fallback `/api/Task` mapping still injects `new Date().toISOString()` and `Date.now() + 30d` when `billingDate`/`dueDate` are null instead of preserving `null` (`—` / `30 days upon receipt`).

### Defect Group B — Integration 2 & 3: Payments Visibility in STARS & Eligible AR Records in FOMS
- **STARS Perspective (Defect #80 — Opened):** Payments records from FOMS are not appearing properly in STARS.
- **FOMS Perspective (QA-V4-02 — FAIL):** Some FOMS AR records are disputed; tester could not prepare/select an eligible AR record for STARS transmission (Integ 3 unverified). *Constraint: Do NOT bypass dispute controls (FR-034).*
- **Verified Root Causes:**
  1. **STARS Frontend (`frontend/src/components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx`, lines 145–146):** Reads `payload.totalCount` and `payload.totalPages`, whereas STARS `FomsPaymentListResultDTO` returns `{ items, total, page, pageSize }`. This truncates total counts and locks pagination to page 1.
  2. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, line 1881):** Operator precedence bug in `GetPaymentsAsync` when `status == "paid"` (`r.PaymentStatus != null && r.PaymentStatus.ToLower() == "paid" || r.CurrentStatus.ToLower() == "paid"`).
  3. **FOMS Backend (`foms-backend/FOMS.Api/Controllers/SettlementsController.cs`):** Recording/approving settlements does not dispatch `_starsService.NotifyPaymentStatusChangeAsync(invoiceNo)` (unlike `PaymentsController`, `FinancePaymentsController`, and `InvoicesController`).
  4. **FOMS Frontend (`foms-frontend/src/pages/StarsCollectionWorkflow.tsx`, lines 46–61 & 88–123):** The dispatch modal pulls only `invoicesService.list({ pageSize: 100 })` (which mixes `[INTEGRATION-TEST]`/`LIVE`/`DISP` test records and disputed invoices into the first 100 items) instead of clearly separating eligible non-disputed overdue AR records (while keeping FR-034 dispute exclusion controls strictly enforced and visible).

### Defect Group C — Integration 4: Coordinator Client Scoping, Assignment & Client Details
- **STARS Perspective (Defect #82 — Opened):**
  1. Client accounts not displaying on Coordinator side.
  2. Assigning a Coordinator handler does not work.
  3. Employee selection list should only display employees with the `Coordinator` role.
- **STARS Perspective (Defect #85 — Opened, mislabeled INTEG 5):**
  1. Duplicate client numbers from FOMS.
  2. Incomplete client account details in STARS.
- **FOMS Perspective (QA-V4-03 — Pass, historical):** Account Handler dropdown confirmed passing; retain parity check.
- **Verified Root Causes:**
  1. **STARS Frontend (`frontend/src/components/ClientManagement/ClientManagementView.tsx`, lines 64–66):** **Double-wrapped query params bug!** Calls `api.get('/api/foms-integration/clients', { params: queryParams })`, while `api.ts` already wraps the 2nd argument in `{ params }`, producing malformed `?params[role]=...&params[coordinatorId]=...`.
  2. **STARS Frontend (`frontend/src/components/ClientManagement/ManagerCoordinatorAssignmentDrawer.tsx`, lines 32–48):** Filter `.filter(u => !r || r.includes('coordinator'))` allows non-coordinator users whose `role` field is absent/numeric to appear in the list; must strictly require `role === 'coordinator'` (case-insensitive) and active status.
  3. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs` & `ClientDetailModal.tsx`):** Verify `FomsClientAccount` sync/display exposes all synced fields from FOMS (`clientAccountId`, `clientName`, `contactPerson`, `contactNumber`, `email`, `address`, `accountHandlerEmployeeNumber`, `accountHandlerName`, `status`, `assignedCoordinatorName`, `lastSyncedAt`) and preserves case-insensitive unique deduplication.
  4. **E2E Script (`api-integration-tests/test-stars-foms-e2e.mjs`, lines 544–573):** Sends `coordinatorId: "00000000-0000-0000-0000-000000000000"`, which the hardened backend now properly rejects with `400`.

### Defect Group D — Integration 5: Missing FOMS Liquidation Reports, Purpose/Expense Summary & Callback 400
- **FOMS Perspective (QA-V4-04 — FAIL):** Opening **Liquidation Reports** as `Joana Marie Ogaya` (`Asst. Finance Manager`) shows `0` pending validation and **`No liquidation reports found`**, blocking Integration 5 completely (even though live Azure FOMS has 9 tracked liquidation correction tasks including `LIQ-20261204-C3E2` / `liquidationId: 107`).
- **STARS Perspective (Defect #84 — Opened):**
  1. Inaccurate Purpose / Expense Summary information.
  2. Corrected Liquidation Task failed to send to FOMS (`Request failed with status code 400`).
- **Verified Root Causes:**
  1. **FOMS Backend (`foms-backend/FOMS.Domain/Constants/FomsRoles.cs`, lines 27–65):** `NormalizeRole()` omits common aliases used in FOMS UI/DB/JWTs: `"ASSISTANT_FM"`, `"ASSISTANT_FINANCE_MANAGER"`, `"Assistant FM"`, `"Asst. Finance Manager"`, `"Asst Finance Manager"`, `"FINANCE_MANAGER"`, `"HEAD_ACCOUNTANT"`, `"ACCOUNTANT"`. When an Assistant FM's JWT carries `"Asst. Finance Manager"` or `"ASSISTANT_FM"`, `LiquidationsController.GetAll` (line 78) returns **`403 Forbidden`**!
  2. **FOMS Frontend (`foms-frontend/src/pages/LiquidationValidation.tsx`, line 33):** `const { data: liqData, refetch } = useQuery(...)` completely ignores `error` and `isLoading`, so a `403`/`500` response silently falls back to `liquidations = []` and renders `0` pending validation + `No liquidation reports found` with no error alert or retry action!
  3. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs`, lines 2753 & 2772):** `effectivePurpose` still collapses `ExpenseSummary` and `Purpose` into one combined field (`Purpose / Expense Summary`), causing inaccurate/conflated display when both `Purpose` (category) and `ExpenseSummary` (line items) are sent by FOMS. Both fields should be stored/rendered distinctly and accurately.
  4. **STARS + FOMS Callback 400 & E2E (`test-stars-foms-e2e.mjs`, lines 685–800):**
     - FOMS `ProcessLiquidationCorrectionCallbackAsync` rightly rejects callbacks for non-existent liquidations with `400`.
     - STARS `LiquidationTasksList.tsx` / `SendLiquidationCorrectionCallbackAsync` should cleanly surface FOMS's error reason and allow retry without masking the error as a raw `Request failed with status code 400`.
     - `test-stars-foms-e2e.mjs` Section `[7]` must test both a valid FOMS liquidation callback (200 OK + idempotent replay) and a non-existent liquidation rejection (clean 400).

### Performance Bottlenecks Identified (Minimal & High-Impact)
1. **FOMS `LiquidationsController.cs` (`GetAll`, lines 118–155):** `lineItems.Where(li => li.LiquidationId == l.LiquidationId)` and `docs.Where(...)` inside `.Select(...)` perform `O(N × M)` scans; replace with `ToLookup(x => x.LiquidationId)` for `O(N + M)`.
2. **FOMS `ReceivablesController.cs` (`GetArRecords`, `GetArAging`, `GetOutstandingBalances`, `GetOutstandingSummary`):** Loads all `Invoices` with EF change tracking (missing `.AsNoTracking()`) and performs repeated LINQ passes; add `.AsNoTracking()` and single-pass bucket aggregation.
3. **FOMS `StarsCollectionWorkflow.tsx`:** Memoize overdue/eligible invoice filtering with `useMemo` to avoid re-scanning on every render.

---

## 3. Execution Guardrails
- **Minimal & Effective:** Modify only the exact backend/frontend files needed; avoid new dependencies or overengineered abstractions.
- **Fullstack Alignment:** Every backend DTO/contract change is paired with its exact frontend consumer and test assertion in both STARS and FOMS.
- **No Bypassing Controls:** Strictly preserve FR-034 dispute exclusions, inactive client gates, RBAC checks, and idempotency guards.
- **3-Failure Stop Rule:** If any build, test, or fix attempt fails 3 consecutive times, stop immediately, document the blocker, and report to the user instead of retrying blindly.
- **Branching & Backup:** Always branch off `origin/main` (STARS) and `origin/develop` (FOMS), create backup branches first, and open PRs via `gh` only after all tests and verifications pass.
- **Clean PR & Commit Authorship:** When creating commits or pushing PRs using `gh`, do **NOT** include "Powered by Claude", `Co-Authored-By` AI trailers, or any mention of Claude or any AI in PR titles, PR bodies, or commit messages.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Branches & Feature Branches
- [x] **0.1** Fetch latest `origin` in both `STARS` and `FOMS-System-Repository`.
- [x] **0.2** In `STARS`: create backup branch `backup/main-before-stars-foms-qa-v4-fix` from `origin/main` and push to `origin`; checkout new feature branch `fix/stars-foms-qa-v4-defects-and-perf` from `origin/main`.
- [x] **0.3** In `FOMS-System-Repository`: create backup branch `backup/develop-before-foms-stars-qa-v4-fix` from `origin/develop` and push to `origin`; checkout new feature branch `fix/foms-stars-qa-v4-defects-and-perf` from `origin/develop`.

### Phase 1: FOMS Backend Fixes & Query Optimizations (`FOMS-System-Repository`)
- [x] **1.1 (QA-V4-04 — Role Normalization):** Update `foms-backend/FOMS.Domain/Constants/FomsRoles.cs` `NormalizeRole()` to recognize `"ASSISTANT_FM"`, `"ASSISTANT_FINANCE_MANAGER"`, `"Assistant FM"`, `"Asst. Finance Manager"`, `"Asst Finance Manager"`, `"FINANCE_MANAGER"`, `"HEAD_ACCOUNTANT"`, and `"ACCOUNTANT"` so Assistant FM users never receive silent `403` on `/api/liquidations`.
- [x] **1.2 (QA-V4-01 — Pending Endorsement Overdue Guard):** Update `foms-backend/FOMS.Api/Controllers/InvoicesController.cs` (`MapToFrontend`) so an invoice awaiting client endorsement (`ReceivedDate == null && endorsementLink?.ActualReceivedDate == null` with pending endorsement status) is NOT marked `isOverdue = true` / `dueStatus = "Overdue"`, returning `dueStatus = "Pending Endorsement"` (or `"Inactive"` until received) per FR-028.
  - ✅ **Done.** Guard applies when there is no actual receipt AND (`starsStatus` is `PendingEndorsement`/`EndorsementRequested` OR doc status is `Draft`/`For Review`). `Approved` with no endorsement signal deliberately keeps legacy overdue behavior (existing test `TC_QAFOMS_I2_002` requires it, and it avoids hiding genuinely overdue DMS/legacy invoices). `daysUntilDue` is `null` while pending. Regression test: `TC_QAV4_01_...`.
- [x] **1.3 (QA-V4-01 — Stub Invoice DueDate Guard):** Update `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (lines 1148–1149) so fallback invoice creation never produces a `DueDate` earlier than `BillingDate`.
  - ✅ Dates were already ordered (-30d / -1d); added an explicit `DueDate >= BillingDate` clamp using shared locals.
- [x] **1.4 (Defect #80 — Settlement Payment Webhook Sync):** In `foms-backend/FOMS.Api/Controllers/SettlementsController.cs`, trigger `_starsService.NotifyPaymentStatusChangeAsync(invoiceNo)` (non-blocking / fault-tolerant, matching `PaymentsController`) when a settlement linked to an invoice is recorded/approved.
  - ⚠️ **Verified N/A — no code change.** `Settlement` (`FomsMssqlEntities.cs`) is a courier leftover-cash/reimbursement record with no invoice reference, and `SettlementsController` never alters invoice payment status, so there is no `invoiceNo` to notify. Every controller that does change invoice payment state (`PaymentsController`, `FinancePaymentsController`, `InvoicesController`) already calls `NotifyPaymentStatusChangeAsync`. The real Defect #80 causes remain the STARS-side items (3.1, 4.2).
- [x] **1.5 (Performance — `O(N+M)` Lookups & `.AsNoTracking()`):**
  - Replace `O(N × M)` `.Where(...)` inside `.Select(...)` in `LiquidationsController.GetAll` with `ToLookup(x => x.LiquidationId)`.
  - Add `.AsNoTracking()` and single-pass bucket aggregation in `ReceivablesController.cs` (`GetArRecords`, `GetArAging`, `GetOutstandingBalances`, `GetOutstandingSummary`).

### Phase 2: FOMS Frontend Fixes & Alignment (`FOMS-System-Repository`)
- [x] **2.1 (QA-V4-01 — Due Date Display While Pending Endorsement):**
  - ✅ **Done.** `computeInvoiceAgingMetrics` gained a `Pending Endorsement` state (backend `dueStatus`, `starsStatus` PendingEndorsement/EndorsementRequested, or Draft/For Review, with no receipt date) → neutral `Awaiting Receipt` badge. `InvoiceModal` shows `30 days upon client receipt` until receipt exists. Tests: `qaV4PendingEndorsementAndLiquidationErrors.test.tsx`.
  - Update `foms-frontend/src/constants/integrationStatuses.ts` (`computeInvoiceAgingMetrics` & `getDueStatusDisplay`) to recognize pending-endorsement invoices (`!actualReceivedDate && !receivedDate` when `starsStatus` is `PendingEndorsement`/`EndorsementRequested` or `dueStatus === 'Pending Endorsement'`) and return a neutral `"Awaiting Receipt"` / `"Pending Endorsement"` badge instead of `Overdue (Nd)`.
  - Update `foms-frontend/src/components/InvoiceModal.tsx` (lines 707–734) so when `!effectiveReceivedDate`, the Payment Due Date card clearly indicates `"30 days upon client receipt"` / pending endorsement without showing an invalid `Overdue` badge.
- [x] **2.2 (QA-V4-04 — Liquidation Reports Error & Loading Visibility):** Update `foms-frontend/src/pages/LiquidationValidation.tsx` to destructure `isLoading` and `error` from `useQuery('liquidations', ...)` and render explicit loading state + actionable error banner with Retry button (never silently masking a 403/500 as `No liquidation reports found`).
  - ✅ **Done.** Destructures `error`/`isLoading`; shows a role=alert banner (403-specific text) with Retry, a loading line, and suppresses the misleading empty-state/CTA while errored.
- [x] **2.3 (QA-V4-02 — Eligible AR Visibility Without Bypassing FR-034):** Update `foms-frontend/src/pages/StarsCollectionWorkflow.tsx` to memoize overdue/eligible AR filtering (`useMemo`), filter out `[INTEGRATION-TEST]` noise by default, clearly distinguish eligible overdue invoices vs. FR-034 disputed/excluded invoices in the dispatch selector, and show an informative message when all visible overdue records are disputed.
  - ✅ **Done.** `useMemo` filtering; `[INTEGRATION-TEST]` records hidden by default (toggle to show); selector split into Eligible / Excluded (FR-034) optgroups; warning shown when all visible overdue invoices are excluded. Exclusion gate unchanged.

### Phase 3: STARS Backend Fixes (`STARS`)
- [x] **3.1 (Defect #80 — Payments Pagination & Filter Precedence):**
  - Fix operator precedence in `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`GetPaymentsAsync`, line 1881) for `status == "paid"`.
  - Expose consistent pagination metadata (`Total`, `TotalCount`, `TotalPages`, `Page`, `PageSize`) in `FomsPaymentListResultDTO` so frontend pagination works cleanly across all pages.
- [x] **3.2 (Defect #84 — Distinct Purpose & Expense Summary):**
  - Update `CreateLiquidationCorrectionTaskAsync` in `backend/Modules/FomsIntegration/FomsIntegrationService.cs` so `Purpose` and `ExpenseSummary` are stored and formatted distinctly in `Task.Description` and `TaskFomsLiquidationDetail` (no conflation when both are present).
  - Ensure `SendLiquidationCorrectionCallbackAsync` returns a clean, user-readable error message extracted from FOMS's JSON response body when FOMS returns HTTP 400.

### Phase 4: STARS Frontend Fixes & Alignment (`STARS`)
- [x] **4.1 (Defect #82 — Coordinator Client Scoping & Assignment):**
  - ✅ **Done.** Flat params in `ClientManagementView`; drawer filter requires `role === 'coordinator'` and `isActive !== false`; `ClientDetailModal` already renders all synced FOMS fields (no change). Old `FomsClientSyncIntegration` assertions updated to the flat shape. Tests: `QaV4Phase4Defects.test.tsx`.
  - Fix double-wrapped params in `frontend/src/components/ClientManagement/ClientManagementView.tsx` (line 64): change `api.get('/api/foms-integration/clients', { params: queryParams })` → `api.get('/api/foms-integration/clients', queryParams)`.
  - Tighten Coordinator-only role filter in `frontend/src/components/ClientManagement/ManagerCoordinatorAssignmentDrawer.tsx` (lines 36–39): require explicit `role === 'coordinator'` (case-insensitive) and active user status so non-Coordinators never appear in the dropdown.
  - Verify `ClientDetailModal.tsx` and `ClientAccountsList.tsx` display all synced FOMS fields cleanly (Defect #85-2).
- [x] **4.2 (Defect #80 — Payments Pagination Binding):** Update `frontend/src/components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx` (lines 145–146) to read `payload.total ?? payload.totalCount ?? items.length` and `payload.totalPages ?? Math.ceil(total / 20)`.
- [x] **4.3 (Defect #81 — Endorsement Fallback Dates):** Update `frontend/src/components/FomsFinancialMetrics/FomsEndorsementPanel.tsx` (lines 217–218) so null `billingDate`/`dueDate` are never fabricated with `new Date()` / `+30d`.
- [x] **4.4 (Defect #84 — Liquidation Purpose/Expense Display & Retry Error Clarity):** Verify `LiquidationTasksList.tsx` and `LiquidationCorrectionsView.tsx` display `Purpose` and `ExpenseSummary` accurately and surface FOMS's parsed 400 error message with a working Retry button.
  - ✅ **Done.** `LiquidationCorrectionsView` now parses/renders `Purpose` and `Expense Summary` as separate fields (detail panel, create-task modal, task description); `TaskView` already rendered them distinctly. `LiquidationTasksList.handleRetry` already surfaces the server `message` (clean FOMS reason from Phase 3.2) and offers `Retry FOMS Sync`.

### Phase 5: E2E Test Alignment (`STARS/api-integration-tests/test-stars-foms-e2e.mjs`)
- [x] **5.1 (Integ 4 E2E):** Update Section `[6]` to resolve an actual active Coordinator ID (or skip with explicit notice if no Coordinator exists in target env) instead of passing `Guid.Empty`, AND add a negative assertion confirming `Guid.Empty` is rejected with `400`.
  - ✅ **Done.** Added `Guid.Empty → 400` negative check; coordinator id resolved from `STARS_COORDINATOR_ID` env or from Manager client list (tries each candidate, since deactivated ones are rightly rejected); positive assign/scoping checks skip with a notice if none is active. Scoping match is case-insensitive (legacy case-duplicate rows exist live).
- [x] **5.2 (Integ 5 E2E):** Update Section `[7]` to verify both: (a) a callback for a non-existent liquidation cleanly returns `400`, and (b) a callback against an existing FOMS liquidation record (discovered from `GET /api/integration/stars/liquidation-tasks`) succeeds with `200 OK` + idempotent replay.
  - ✅ **Done.** STARS dispatch for the synthetic liquidation now asserts a clean `400` ("not found", no raw axios line); added direct FOMS `400` negative; positive callback + replay uses a real liquidation discovered from FOMS `liquidation-tasks` (skips if none). Live run: **41 passed, 0 failed**.

### Phase 6: Unit, Regression, Performance & Live Verification
- [x] **6.1 (FOMS Backend Tests):** Run `dotnet test` in `FOMS-System-Repository/foms-backend`, adding unit/regression tests for:
  - ✅ **Done.** `dotnet test`: 773 tests, 772 pass. The 1 failure (`Phase20Rev5...CeoApprovalRecords_ImmutableTrigger`) needs a local SQL Server and fails identically on the untouched baseline (pre-existing, unrelated). New tests: `FomsRoles` aliases, `TC_QAV4_01` pending-endorsement, and `QaV4LiquidationsAndReceivablesTests.cs` (11: Asst FM alias access / 403 / 401, lookup grouping correctness, 400-row perf, aging + summary totals, no change tracking).
  - `FomsRoles.NormalizeRole` aliases (`Asst. Finance Manager`, `ASSISTANT_FM`, etc.)
  - `InvoicesController` pending-endorsement not marked overdue
  - `LiquidationsController.GetAll` `O(N+M)` lookup performance & role access
  - `ReceivablesController` `.AsNoTracking()` & aging accuracy
- [x] **6.2 (FOMS Frontend Tests & Build):** Run `npm test` and `npm run build` in `FOMS-System-Repository/foms-frontend`, adding tests for `getDueStatusDisplay` pending-endorsement behavior and `LiquidationValidation` error rendering.
  - ✅ **Done.** `npm test`: 40 files / 314 tests pass; `npm run build` (tsc + vite) succeeds.
- [x] **6.3 (STARS Backend Tests):** Run `dotnet test` in `STARS/backend`, adding unit/regression tests for `GetPaymentsAsync` pagination/filter precedence and distinct `Purpose` vs `ExpenseSummary`.
  - ✅ **Done.** `dotnet test Tests/Backend.Tests.csproj`: 1342/1342 pass (includes paid-filter/pagination, error-message parsing and distinct Purpose vs ExpenseSummary tests).
- [x] **6.4 (STARS Frontend Tests & Build):** Run `npm test` and `npm run build` in `STARS/frontend`, adding tests for `ClientManagementView` query param passing, `ManagerCoordinatorAssignmentDrawer` Coordinator-only filtering, and `FomsFinancialMetricsView` payments pagination.
  - ✅ **Done.** `npm test`: 75 files / 686 tests pass; `npm run build` succeeds (client params, Coordinator-only drawer, payments pagination covered in `QaV4Phase4Defects.test.tsx`).
- [x] **6.5 (Live E2E Verification):** Re-run `node api-integration-tests/test-stars-foms-e2e.mjs` and confirm all checks pass (0 failures).
  - ✅ **Done.** Live Azure E2E: **41 passed, 0 failed**.

### Phase 7: Archive, Comprehensive Report & Pull Requests
- [x] **7.1** Mark all phases checked and move this plan to `docs/archived_implementation_plans/STARS_FOMS_QA_V4_INTEGRATION_PLAN.md`.
- [x] **7.2** Create comprehensive verification report at `docs/reports/STARS_FOMS_QA_V4_INTEGRATION_REPORT.md` listing every created/modified file, root causes resolved, regression test results, and performance metrics.
- [x] **7.3** Push feature branches and open PRs using `gh` (**do NOT** include "Powered by Claude" or any mention of Claude or any AI in PR titles, descriptions, or commit messages):
  - `STARS`: `fix/stars-foms-qa-v4-defects-and-perf` → `main`
  - `FOMS-System-Repository`: `fix/foms-stars-qa-v4-defects-and-perf` → `develop`
