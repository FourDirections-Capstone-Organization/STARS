# Implementation Plan: STARS ↔ FOMS Dec 9 QA Defects (91–93, FOMS-001, STARS-002/004/005) & STARS CI Issues (#115, #116)

> **Status:** COMPLETED — all phases verified  
> **Scope:**  
> 1. **STARS GitHub Issues #115 & #116** — Resolve the failing frontend Vitest assertion on `main` / `fix/frontend-ui-defects-dec10`, publish report to `docs/reports/`, push directly to `origin/main`, and close both issues.  
> 2. **STARS ↔ FOMS Integration Defects & Performance Optimizations** — Resolve **Defect 91** (Integ 1 premature endorsement sync), **FOMS-001** (Integ 1 invoice amount inconsistency on `INV-2026-096`), **STARS-002** (Integ 2 payment auto-sync blocking gate), **Defect 92 / STARS-004** (Integ 4 client sync & reconciliation), and **Defect 93 / STARS-005** (Integ 5 liquidation correction remaining active in STARS after sync).  
> **Zero new NuGet or npm packages.**

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, backup and feature branches are created directly from `origin/main` (STARS) and `origin/develop` (FOMS). GitHub Issues #115 & #116 are resolved first and pushed directly to `origin/main` per user instruction before cutting the STARS integration branches so the integration branch starts from a green `origin/main`.

| Workstream / Repo | Base / Target Branch | Backup Branch | Working / Feature Branch |
| :--- | :--- | :--- | :--- |
| **STARS CI Issues (#115, #116)** (`STARS`) | `origin/main` (direct push) | `backup/main-before-ci-issues-115-116-fix` | Direct push to `origin/main` + close #115 & #116 |
| **STARS Integration Fix** (`STARS`) | `origin/main` | `backup/main-before-stars-foms-dec9-defects-fix` | `fix/stars-foms-dec9-defects-91-93-and-perf` |
| **FOMS Integration Fix** (`FOMS-System-Repository`) | `origin/develop` | `backup/develop-before-foms-stars-dec9-defects-fix` | `fix/foms-stars-dec9-defects-and-perf` |

- **CI Issues Report Destination:** `docs/reports/GITHUB_ISSUES_115_116_FRONTEND_CI_FIX_REPORT.md`
- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`
- **Integration Report Destination (Post-Verification):** `docs/reports/STARS_FOMS_DEC9_DEFECTS_91_93_AND_PERF_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Compact, Optimal, Straightforward Code:** Keep edits tightly scoped to the exact controllers, services, and React components involved. No unnecessary abstractions, no spaghetti code, no new packages.
- **Fullstack Alignment:** Every backend gate, DTO field, or endpoint change is paired directly with its frontend consumer in both STARS and FOMS so UI state and backend state stay strictly synchronized.
- **Testing Rules:**
  - **DO NOT run unit tests for DMS** (strictly prohibited per user instruction).
  - Run **FOMS backend regression tests** (`dotnet test`) and **FOMS frontend regression tests & build** (`npm test`, `npm run build`).
  - Run **STARS backend regression tests** (`dotnet test`) and **STARS frontend regression tests & build** (`npm test`, `npm run build`).
  - Verify every edge case listed in Phase 4.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a failure report explaining the errors and root cause, and notify the user instead of retrying indefinitely.
- **Archival, Reporting & PR Rules:**
  - **Issues #115 & #116:** Fix optimally → verify `npm test` + `npm run build` → write report to `STARS/docs/reports/GITHUB_ISSUES_115_116_FRONTEND_CI_FIX_REPORT.md` → push directly to `origin/main` → close `#115` and `#116` with `gh issue close`.
  - **STARS ↔ FOMS Integration Fixes:** Once all phases are verified and every checkbox is checked:
    1. Archive this plan to `docs/archived_implementation_plans/STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`.
    2. Write comprehensive report to `docs/reports/STARS_FOMS_DEC9_DEFECTS_91_93_AND_PERF_REPORT.md` (files created/modified, root causes, regression/edge-case/performance results, PR URLs).
    3. Open PRs via `gh pr create` to **`origin/main`** (STARS) and **`origin/develop`** (FOMS) with **zero AI/Claude attribution** anywhere in commits, PR titles, or PR bodies, and push both backup branches to `origin`.

---

## 2. Forensic Root-Cause Analysis

### 2.1 GitHub Issues #115 & #116 — STARS Frontend CI Failure (`EmployeeDashboardEdgeCases.test.tsx`)

- **CI Evidence:** GitHub Actions run `48372919131` (commit `4b7a9b6c240e77819f7d4ff6543ddc3d0c1fb431`): **917 passed, 1 failed**.
- **Exact Root Cause:** `frontend/src/test/EmployeeDashboardEdgeCases.test.tsx:368` asserts `/only managers can access this organizational overview/i`, while the `EmployeeDashboard` component's 403 UI text was updated to `"You do not have permission to view this employee dashboard. Only Managers or the assigned Coordinator can access this organizational overview."`
- **Fix:** Align the test assertion in `EmployeeDashboardEdgeCases.test.tsx:368` to match the updated Coordinator-inclusive access restriction message and verify all 918 frontend tests + Vite build pass cleanly.

---

### 2.2 Defect 91 (STARS-view: INTEG 1) — Invoice Endorsement Auto-Sent on `Pending Review` Before Coordinator Approval

- **Symptom:** When the assigned employee submits the signed receiving copy / moves the task to `Pending Review`, STARS immediately dispatches the invoice endorsement callback to FOMS instead of waiting for Coordinator approval (`DonePendingReview → Completed`).
- **Verified Root Causes:**
  1. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs:1984-2006`):** `SubmitSignedEndorsementAsync` unconditionally sets `detail.EndorsementStatus = "Endorsed"` and **immediately calls `SendInvoiceEndorsementCompletionAsync(taskId, userId, dto)`**, bypassing Coordinator approval completely.
  2. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs:166-178, 427-465`):** `SendInvoiceEndorsementCompletionAsync` does not enforce that `task.Status == TaskStatus.Completed` when invoked from normal user flows, and `SyncTaskAttachmentToFomsAsync` (L166–178) can re-dispatch based on `FomsSyncStatus` even if the task is not `Completed`. Meanwhile, `TaskWorkflowService.ReviewTaskAsync` (L351) **already** dispatches `SendInvoiceEndorsementCompletionAsync(taskId, reviewerId)` upon Coordinator approval (`DonePendingReview → Completed`)!
  3. **STARS Frontend (`frontend/src/components/TaskView/TaskView.tsx:1304-1347`):** After `PUT /api/foms-integration/tasks/{taskId}/sign-endorsement`, the UI optimistically sets `endorsementStatus: 'Endorsed'` / `fomsSyncStatus: 'Synced'` and displays `"Signed receiving copy recorded! 30-day payment term activated in FOMS"`, misleading the employee and exposing the resend button prior to Coordinator approval.

---

### 2.3 FOMS-001 (FOMS-view: INTEG 1) — Invoice Amount Inconsistency (`INV-2026-096`: ₱210.60 vs ₱294.48)

- **Symptom:** On invoice `INV-2026-096` (linked waybill `PN-2026-446185`), FOMS displays a warning: *"The current item calculations total ₱210.60 (`Subtotal ₱180.00 + VAT 12% ₱21.60 + Surcharge 5% ₱9.00`), which differs from the invoice total saved by the billing system (₱294.48)."* Unpaid AR balance is `₱294.48` (difference `₱83.88`).
- **Verified Root Causes:**
  1. **FOMS Backend (`foms-backend/FOMS.Api/Controllers/InvoicesController.cs:704-768`):**
     - `CreateInvoice` computes each waybill's `wbBreakdown` using `fuelRate = rate?.FuelSurchargeRate ?? fuelSurchargeRate`, then **discards `waybillBreakdowns.Sum(b => b.FuelSurcharge)`** and recomputes `surcharge` on L765 using the global `fuelSurchargeRate` (`0.15m` default)!
     - `numericClientId` (L706–710) defaults to `1` whenever `resolvedClientId` is not purely numeric after stripping `CL-`/`CA-` (e.g., `CLI-...`), causing `GetEffectiveRateAsync(1, wbArea, effDate)` to look up Client #1's rate or fall back to backend defaults (`MinimumRate = 200m, FuelSurchargeRate = 0.15m`).
     - `MapToFrontend` (L187–250) returns `waybillBreakdown` (when loaded in `GetById`), `freightCharges`, `otherCharges`, `subtotal`, `vatAmount`, `surchargeAmount`, `fuelSurchargeRate`, and `totalAmount`, but never returns `appliedRates`.
  2. **FOMS Frontend (`foms-frontend/src/components/InvoiceDocument.tsx:183-245` & `src/utils/billing.ts:85-116`):**
     - `InvoiceDocument.tsx` ignores the authoritative backend `waybillBreakdown` and saved invoice totals, instead recomputing line items client-side via `computeFreightCost(waybill, ratesToUse)`.
     - `billing.ts:89` (`clientRates.find(r => r.region.toUpperCase() === area.toUpperCase() && r.status === 'Active')`) does not prioritize matching `clientId` first, and its fallback `standardRates` (`NCR: minRate 110, excess 20, fuel 0.05` → `180 + 21.60 + 9.00 = ₱210.60`) contradicts the backend defaults (`minRate 200, excess 20, fuel 0.15`), guaranteeing a permanent mismatch warning between line items and the saved invoice/AR balance.

---

### 2.4 STARS-002 (FOMS-view: INTEG 2) — Payment Auto-Sync Lacks Expected Blocking Condition

- **Symptom:** QA reports payment auto-sync occurs before the required approval/validation gate is satisfied.
- **Verified Root Causes:**
  1. **FOMS Backend (`foms-backend/FOMS.Api/Controllers/PaymentsController.cs:805, 843`):**
     - `POST /api/payments` (`CreatePayment`, L805) calls `await TryNotifyStarsOfPaymentStatusAsync(...)` **immediately upon payment creation**, even when the payment is still `"Pending Validation"` / `"Pending Finance Validation"` (unapproved!).
     - `PUT /api/payments/{id}` (`UpdatePayment`, L843) also calls `TryNotifyStarsOfPaymentStatusAsync(...)` unconditionally on notes/remarks edits of unvalidated payments.
  2. **FOMS Backend (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs:683-694`):** `NotifyPaymentStatusChangeAsync` blocks `Draft` and `For Review` invoices, but does not guard against unendorsed invoices awaiting client receipt (`PendingEndorsement` / `EndorsementRequested` with no `ReceivedDate`) when payment has not been validated.

---

### 2.5 Defect 92 (STARS-view: INTEG 4) & STARS-004 (FOMS-view: INTEG 4) — Client Accounts Out of Sync / Newly Created Client Missing in STARS

- **Symptom:** FOMS has more clients than STARS displays, and a newly created client in FOMS does not appear in STARS.
- **Verified Root Causes (Updated after STARS commits `63ebb41`, `4f381e8`, `2dbf721`):**
  1. **FOMS Backend (`foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs:1833-2062`):**
     - `SyncClientToStarsAsync` and `DispatchBatchSyncPayloadAsync` perform a single fire-and-forget HTTP attempt with **zero transient retry** (a single Azure cold-start timeout or transient 5xx permanently drops the new client from STARS).
     - `SyncAllClientsToStarsAsync` (L1954) queries `_context.Clients.Where(c => !c.Archived).ToListAsync()` **without `.AsNoTracking()`**, adding unnecessary EF change-tracker overhead on full-load syncs.
  2. **FOMS Frontend (`foms-frontend/src/pages/ClientManagement.tsx`):** When `POST /api/clients` returns `starsSyncStatus: "Failed"`, the UI does not clearly alert the user with the failure reason or prompt an immediate retry.
  3. **FOMS ↔ STARS Contract Gap (`63ebb41`):** The other STARS developer already added live pull with 60s cooldown + `forceSync` on `GET /api/foms-integration/clients` and wired `ClientManagementView.tsx` `Sync Refresh` (and fixed count accuracy via `hasFetched`). **However**, STARS commit `63ebb41` calls **`GET {BaseUrl}/api/integration/stars/clients`**, which **does not exist in FOMS** (FOMS only exposes `POST /api/integration/stars/sync-clients`), causing live pulls to 404 silently! Exposing `GET /api/integration/stars/clients` in FOMS (using `.AsNoTracking()` and the exact sanitized DTO) connects STARS's live pull end-to-end with zero duplicate endpoints or UI buttons.

---

### 2.6 Defect 93 (STARS-view: INTEG 5) & STARS-005 (FOMS-view: INTEG 5) — Liquidation Correction Task Remains Active in STARS After Sent to FOMS

- **Symptom:** After a Liquidation Correction is completed and successfully sent back to FOMS, the task still appears under **Active Tasks** / retains active status in STARS instead of being marked completed and removed from the active list.
- **Verified Root Causes (Updated after STARS commit `4f381e8`):**
  1. **STARS Backend (`backend/Modules/FomsIntegration/FomsIntegrationService.cs:3065-3200`):** `SendLiquidationCorrectionCallbackAsync` sets `task.Status = TaskStatus.Completed`, `detail.CorrectionStatus = "Corrected"` (not `"Completed"`), and `detail.FomsSyncStatus = "CallbackSuccess"`, **but never sets `task.IsApproved = true` and never updates `detail.LiquidationStatus = "Completed"`** (leaving `LiquidationStatus` stuck on `"For Correction"` or `"Rejected"`).
  2. **STARS Frontend (`4f381e8` already aligned UI structure):** Commit `4f381e8` already matched the `Awaiting STARS Task` / `Active Tasks` toggle to Invoice Endorsement, added the `Active | Completed | All` task status filter toggle inside `LiquidationTasksList.tsx`, and removed `FOMS CALLBACK SYNC` from `TaskView.tsx`.
  3. **Remaining Frontend Gaps (`LiquidationCorrectionsView.tsx` & `LiquidationTasksList.tsx`):**
     - `LiquidationTasksList.tsx` (L333–346) still only renders `Rejected` or `For Correction` badges in the Liquidation Status column (never a `Completed` badge when `isCompleted` is true), and `isCompletedTask` should also check `fomsSyncStatus === 'CallbackSuccess'` / `liquidationStatus === 'Completed'`.
     - `LiquidationCorrectionsView.tsx` `Active Tasks` tab counter still counts completed tasks inside `activeLiquidations.length`.

---

## 3. Authoritative Standards & Credible References (Zero Invented Values)

| Decision / Optimization | Concrete Implementation | Authoritative Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Transient Retry w/ Exponential Backoff on Client Sync (`Defect 92 / STARS-004`)** | Bounded 2-retry loop (500ms → 1500ms) on HTTP 5xx / `HttpRequestException` / `TaskCanceledException` in `StarsIntegrationService.SyncClientToStarsAsync` & `DispatchBatchSyncPayloadAsync` using pooled `IHttpClientFactory`. | **Microsoft Learn (`IHttpClientFactory` & HTTP Resilience)**: Reuse pooled handlers via `IHttpClientFactory` to avoid socket exhaustion (`TIME_WAIT`), and protect idempotent outbound webhooks against transient Azure App Service cold starts / 5xx blips with bounded exponential backoff. | [Microsoft Learn: Use IHttpClientFactory](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/http-requests) · [Microsoft Learn: Build resilient HTTP apps](https://learn.microsoft.com/en-us/dotnet/core/resilience/http-resilience) |
| **Push + Anti-Entropy Reconciliation (`Defect 92 / STARS-004`)** | Combine real-time push on FOMS client create/update with idempotent batch reconciliation (`STARS POST /api/foms-integration/clients/sync-from-foms` → `FOMS POST /api/integration/stars/sync-clients` → `STARS /client-sync/batch`). | **Martin Fowler / Enterprise Integration Patterns (Idempotent Receiver & Reconciliation)**: Event-driven webhooks alone drift after transient outages; pairing idempotent receivers with state-based reconciliation guarantees eventual parity without data duplication. | [Martin Fowler: Patterns of Distributed Systems — Idempotent Receiver](https://martinfowler.com/articles/patterns-of-distributed-systems/idempotent-receiver.html) · [Microservices.io: Transactional Outbox](https://microservices.io/patterns/data/transactional-outbox.html) |
| **Read-Only Query Optimization (`.AsNoTracking()`)** | Add `.AsNoTracking()` to `SyncAllClientsToStarsAsync` and `InvoicesController.GetEffectiveRateAsync` / read paths in FOMS, and avoid redundant DB roundtrips in `STARS` endorsement/liquidation status updates. | **Microsoft Learn (EF Core Performance — Tracking vs. No-Tracking)**: Disabling change tracking on read-only queries avoids entity snapshot allocation and reduces CPU/memory overhead on bulk sync and billing lookups. | [Microsoft Learn: EF Core Tracking vs. No-Tracking Queries](https://learn.microsoft.com/en-us/ef/core/querying/tracking) |
| **Server-Side Workflow Gate Enforcement (`Defect 91` & `STARS-002`)** | Enforce Coordinator approval (`task.Status == TaskStatus.Completed`) server-side before dispatching FOMS endorsement callbacks, and enforce payment validation status (`Validated`/`Approved`/`Paid`) server-side in FOMS before auto-syncing payment status to STARS. | **OWASP Access Control / Business Logic Security**: Workflow state transitions and approval gates must be enforced authoritatively on the server — never solely in client UI — to prevent unauthorized or premature state propagation. | [OWASP: Authorization Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) |

---

## 4. Target End-to-End Architecture

```mermaid
flowchart LR
    subgraph Integ1["Integ 1: Endorsement Gate (Defect 91)"]
        E1["Employee uploads signed copy<br/>& sets Pending Review"] --> E2["STARS saves evidence only<br/>(EndorsementStatus = PendingReview)<br/>NO FOMS dispatch"]
        E2 --> E3["Coordinator Approves Task<br/>(DonePendingReview -> Completed)"]
        E3 --> E4["STARS dispatches Endorsement<br/>Callback to FOMS"]
    end

    subgraph Integ4["Integ 4: Client Sync + Reconciliation (Defect 92)"]
        C1["FOMS Create/Update Client"] -->|"Pooled HttpClient + 2x Backoff Retry"| C2["STARS /client-sync<br/>(Idempotent Upsert)"]
        C3["STARS Manager clicks<br/>Sync from FOMS"] -->|"POST /clients/sync-from-foms"| C4["FOMS /sync-clients<br/>(AsNoTracking Batch)"]
        C4 -->|"POST /client-sync/batch"| C2
    end

    subgraph Integ5["Integ 5: Liquidation Completion (Defect 93)"]
        L1["STARS Callback Succeeds<br/>(CallbackSuccess)"] --> L2["Set Task.Status = Completed,<br/>Task.IsApproved = true,<br/>LiquidationStatus = Completed"]
        L2 --> L3["Removed from Active Tasks tab;<br/>Moved to Completed tab w/ Synced badge"]
    end
```

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 0: Resolve STARS GitHub Issues #115 & #116 (Direct Push to `origin/main`)
- [x] **0.1** Fetch latest `origin` in `STARS`, create backup branch `backup/main-before-ci-issues-115-116-fix` from `origin/main` and push it to `origin`, then checkout `main` fast-forwarded to `origin/main`.
- [x] **0.2** Update `frontend/src/test/EmployeeDashboardEdgeCases.test.tsx` (line 368) to assert `/only managers or the assigned coordinator can access this organizational overview/i` (matching the live `EmployeeDashboard` 403 copy).
- [x] **0.3** Verify `npm test` (all 86 files / 918 tests pass) and `npm run build` in `STARS/frontend`.
- [x] **0.4** Write comprehensive report at `docs/reports/GITHUB_ISSUES_115_116_FRONTEND_CI_FIX_REPORT.md`, commit cleanly (zero AI attribution), push directly to `origin/main`, and close Issues `#115` and `#116` via `gh issue close` referencing the fix commit and report.

---

### Phase 1: Git Hygiene, Backup Branches & Feature Branches (STARS & FOMS)
- [x] **1.1** In **STARS**:
  - Create and push backup branch `backup/main-before-stars-foms-dec9-defects-fix` from updated `origin/main`.
  - Checkout new feature branch `fix/stars-foms-dec9-defects-91-93-and-perf` from `origin/main`.
- [x] **1.2** In **FOMS** (`FOMS-System-Repository`):
  - Fetch latest `origin`; create and push backup branch `backup/develop-before-foms-stars-dec9-defects-fix` from `origin/develop`.
  - Checkout new feature branch `fix/foms-stars-dec9-defects-and-perf` from `origin/develop`.

---

### Phase 2: FOMS Backend & Frontend Fixes (`FOMS-System-Repository`)
- [x] **2.1 (FOMS-001 — Reconcile Invoice Billing Computation & Rate Lookup):**
  - In `foms-backend/FOMS.Api/Controllers/InvoicesController.cs`:
    - Add `.AsNoTracking()` in `GetEffectiveRateAsync` and resolve client rates accurately without blindly defaulting non-numeric `resolvedClientId` to `1` (resolve via client lookup when needed, and only fall back to global active rate for the delivery area if no client-specific rate exists).
    - In `CreateInvoice` (lines 718–768): compute `surcharge` from `waybillBreakdowns.Sum(b => b.FuelSurcharge)` when waybills are present and derive `invoice.FuelSurchargeRate = freightCharges > 0 ? Math.Round(surcharge / freightCharges, 4) : fuelSurchargeRate` so `BillingComputationService.RecalculateInvoice(invoice)` produces the **exact** same surcharge, subtotal, VAT, total, and AR balance as the itemized waybill breakdowns (zero drift!).
  - In `foms-frontend/src/utils/billing.ts` & `foms-frontend/src/components/InvoiceDocument.tsx`:
    - In `billing.ts`, prefer client-specific active rates (`r.clientId === waybill.clientId || r.clientId === waybill.clientCode`) before falling back to region/global rates, and align fallback defaults with `BillingComputationService` (`minRate`, `fuelSurchargeRate`).
    - In `InvoiceDocument.tsx`, when the backend returns authoritative `invoice.waybillBreakdown` (matching the linked waybills), render those authoritative breakdown values directly instead of recomputing with stale client-side fallback rates; when `waybillBreakdown` is absent, use `invoice.fuelSurchargeRate` so calculated line totals agree with `invoice.totalAmount` and `invoice.balance`.
- [x] **2.2 (STARS-002 — Payment Auto-Sync Blocking Condition):**
  - In `foms-backend/FOMS.Api/Controllers/PaymentsController.cs`:
    - Gate `TryNotifyStarsOfPaymentStatusAsync` in `CreatePayment` (L805) and `UpdatePayment` (L843) so it is **only** invoked when the payment status is finalized/validated (`Validated`, `Approved`, `Paid`, `Rejected`, or `Reversed`), never when `Pending Validation` / `Pending Finance Validation` / `Unvalidated`.
  - In `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`:
    - In `NotifyPaymentStatusChangeAsync` (L683–694), also block auto-sync when an invoice is unapproved/draft or `Voided`/`Cancelled` unless explicitly finalized.
- [x] **2.3 (Defect 92 / STARS-004 — Resilient Client Sync & Query Optimization):**
  - In `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`:
    - Add `.AsNoTracking()` to `_context.Clients` and `_fomsDb.Clients` queries in `SyncClientToStarsAsync` and `SyncAllClientsToStarsAsync`.
    - Add a small shared transient-retry helper (max 2 retries with 500ms / 1500ms exponential backoff on HTTP 5xx, `HttpRequestException`, or timeout) to `SyncClientToStarsAsync` and `DispatchBatchSyncPayloadAsync`.
  - In `foms-frontend/src/pages/ClientManagement.tsx`:
    - When `createClient` succeeds in FOMS but returns `starsSyncStatus === 'Failed'`, display a clear warning toast with `starsSyncMessage` so staff immediately know and can click Sync to STARS.
- [x] **2.4 (Defect 92 / STARS-004 — Expose `GET /api/integration/stars/clients` in FOMS for STARS Live Pull `63ebb41`):**
  - In `foms-backend/FOMS.Api/Controllers/IntegrationController.cs` (and `StarsIntegrationService.cs` if needed):
    - Add `[HttpGet("api/integration/stars/clients")]` guarded by `AuthorizeStarsAccess(requireWriteOrDecide: false)` (supports STARS M2M `X-Api-Key`), querying non-archived clients with `.AsNoTracking()` and returning the sanitized `FomsClientSyncDto` list (matching `SyncAllClientsToStarsAsync`, excluding rates/balances/terms) so STARS commit `63ebb41`'s live pull (`GetClientAccountsAsync`) no longer receives `404 Not Found`.

---

### Phase 3: STARS Backend & Frontend Fixes (`STARS`)
- [x] **3.1 (Defect 91 — Gate Invoice Endorsement Callback on Coordinator Approval):**
  - In `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - In `SubmitSignedEndorsementAsync` (L1939–2008): load the associated `Task`; **do NOT** dispatch `SendInvoiceEndorsementCompletionAsync` and **do NOT** mark `EndorsementStatus = "Endorsed"` when `task.Status != Models.Enums.TaskStatus.Completed`! Instead, persist `ActualReceivedDate`, `SignedReceivingCopyUrl`, and `DeliveryRemarks`, set `detail.EndorsementStatus = "PendingReview"`, and return a clear message (`"Signed endorsement copy saved. Awaiting Coordinator approval before forwarding to FOMS."`).
    - In `SendInvoiceEndorsementCompletionAsync` (L428–465): enforce a server-side approval gate (`task.Status == Models.Enums.TaskStatus.Completed` unless explicitly dispatched via M2M admin/test trigger `reviewerId == null && explicitSubmission != null` — preserving existing M2M contract tests) and set `detail.EndorsementStatus = "Endorsed"` only upon approved dispatch.
    - In `SyncTaskAttachmentToFomsAsync` (L166–179): only auto-re-sync endorsement attachments when `taskStatus == Models.Enums.TaskStatus.Completed`.
  - In `frontend/src/components/TaskView/TaskView.tsx` (L1304–1347):
    - Reflect the backend response (`saved.endorsementStatus` / `saved.fomsSyncStatus`) instead of hardcoding `'Endorsed'` / `'Synced'`.
    - When the task is not yet `Completed`, show `"Signed receiving copy saved. Forwarded to FOMS once the Coordinator approves this task."` and gate the manual `"Resend Endorsement Callback"` action to Coordinators/Managers on `Completed` tasks.
    - Preserve commit `4f381e8`'s removal of the `FOMS CALLBACK SYNC` UI block.
- [x] **3.2 (Defect 92 / STARS-004 — Align Existing STARS Live Client Pull `63ebb41` with FOMS):**
  - Verify `GetClientAccountsAsync` (`backend/Modules/FomsIntegration/FomsIntegrationService.cs:2504`) and `ClientManagementView.tsx` (`Sync Refresh` with `forceSync=true` from commit `63ebb41`) cleanly parse and upsert the response from FOMS's new `GET /api/integration/stars/clients` endpoint (preserving `AssignedCoordinatorId`, deduplicating case-insensitively, and surfacing clear status without adding duplicate endpoints or buttons).
- [x] **3.3 (Defect 93 / STARS-005 — Complete Liquidation Status on Backend & Align Filter/Badge on Frontend):**
  - In `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`SendLiquidationCorrectionCallbackAsync`, L3065–3200):
    - On `res.IsSuccessStatusCode`, set `task.Status = Models.Enums.TaskStatus.Completed`, `task.IsApproved = true`, `detail.LiquidationStatus = "Completed"`, `detail.CorrectionStatus = "Completed"`, and `detail.FomsSyncStatus = "CallbackSuccess"`, then persist cleanly in one `SaveChangesAsync()`. (Keep failed callbacks retryable without prematurely marking `Completed` if the task was not already `Completed`.)
  - In `frontend/src/components/LiquidationCorrections/LiquidationCorrectionsView.tsx` & `LiquidationTasksList.tsx`:
    - **Preserve** commit `4f381e8`'s two top-level tabs (`Awaiting STARS Task` & `Active Tasks` using `pre-delivery-nav-tabs`) and the `Active | Completed | All` task status filter toggle inside `LiquidationTasksList.tsx`.
    - Update `isCompletedTask` in `LiquidationTasksList.tsx` to also recognize `fomsSyncStatus === 'CallbackSuccess'` and `liquidationStatus === 'Completed'`, render a green **`Completed`** badge in the Liquidation Status column when `isCompleted` is true (instead of `For Correction` / `Rejected`), and ensure the `Active Tasks` tab count reflects active (non-completed) tasks accurately.

> [!NOTE]
> **Phase 3 implementation notes (2026-12-10):**
> - **3.1:** On a successful approved dispatch, `EndorsementStatus` stays `"Completed"` (existing contract asserted by `SendInvoiceEndorsementCompletionAsync_SendsCallback_UpdatesStatusToCompleted`), not `"Endorsed"`. `SubmitSignedEndorsementAsync` on an already-`Completed` task (evidence update) still forwards to FOMS immediately. The Failed-sync "Retry Sync to FOMS" banner is kept as is (a `Failed` state only exists after an approved dispatch); only the routine "Resend Callback to FOMS" button is restricted to Coordinator/Manager/Admin on `Completed` tasks.
> - **3.2:** The STARS parser already matched FOMS's `{ isSuccess, count, data: FomsClientSyncDto[] }` response. It was hardened so a malformed row (non-object, or a numeric `clientAccountId`) can't abort the whole pull. `Sync Refresh` now shows a success toast with the synced count, or an error toast on failure (before this, the view's `error` state was never rendered).
> - **3.3 / edge case 4.5:** On a failed callback the backend keeps its existing behavior: the task stays `Completed` (asserted by `..._FomsUnavailable_MarksFailedAndPreservesCompletedStatus`), and `LiquidationStatus`/`CorrectionStatus` are left unchanged. The shared frontend helper `isLiquidationTaskCompleted` (`types.ts`) treats `fomsSyncStatus === 'Failed'` as **not** completed, so these tasks stay under `Active` with only `Retry FOMS Sync` available, never re-authorize.

---

### Phase 4: Regression, Edge-Case & Performance Verification
> [!WARNING]
> **DO NOT run unit tests for DMS.** Verify STARS and FOMS only.

- [x] **4.1 (FOMS Backend Regression & New Unit Tests):**
  - Add/update tests in `FOMS.Tests/` covering:
    - `FOMS-001`: `CreateInvoice` with waybills produces identical itemized breakdown total, `invoice.TotalAmount`, `invoice.Surcharge`, and `invoice.Balance` (0.00 drift, including non-numeric client IDs).
    - `STARS-002`: `PaymentsController.CreatePayment` / `UpdatePayment` does **NOT** call `NotifyPaymentStatusChangeAsync` when payment is `Pending Validation`, and **DOES** call it once validated/approved.
    - `STARS-004`: `SyncClientToStarsAsync` retries on transient 503 and succeeds on attempt 2; `SyncAllClientsToStarsAsync` runs with `.AsNoTracking()`; `GET /api/integration/stars/clients` returns sanitized non-archived clients with `X-Api-Key` and rejects unauthorized callers.
  - Run `dotnet test` in `FOMS-System-Repository/foms-backend` (confirm zero regressions).
- [x] **4.2 (FOMS Frontend Regression & Build):**
  - Add/update Vitest test in `foms-frontend/src/__tests__/` confirming `InvoiceDocument` renders authoritative backend `waybillBreakdown` with zero mismatch warning on `INV-2026-096`-style payloads.
  - Run `npm test` and `npm run build` in `FOMS-System-Repository/foms-frontend`.
- [x] **4.3 (STARS Backend Regression & New Unit Tests):**
  - Add/update tests in `STARS/backend/Tests/` covering:
    - `Defect 91`: `SubmitSignedEndorsementAsync` on an `InProgress`/`DonePendingReview` task saves evidence (`EndorsementStatus = "PendingReview"`) and does **NOT** call FOMS; `ReviewTaskAsync(IsApproved: true)` transitions to `Completed` and **DOES** dispatch FOMS callback.
    - `Defect 92`: `GetClientAccountsAsync(..., forceSync: true)` pulls from FOMS `GET /api/integration/stars/clients` with `X-Api-Key`, upserts missing clients while preserving `AssignedCoordinatorId`, and handles FOMS errors cleanly.
    - `Defect 93`: `SendLiquidationCorrectionCallbackAsync` sets `Task.Status = Completed`, `Task.IsApproved = true`, `LiquidationStatus = "Completed"`, and `CorrectionStatus = "Completed"` upon FOMS 200 OK.
  - Run `dotnet test` in `STARS/backend/Tests`.
- [x] **4.4 (STARS Frontend Regression & Build):**
  - Add/update Vitest tests in `STARS/frontend/src/test/` covering:
    - `Defect 91`: Submitting signed endorsement on a non-completed task shows awaiting-approval status (no premature FOMS activation toast).
    - `Defect 92`: `ClientManagementView` `Sync Refresh` passes `forceSync: 'true'` to `GET /api/foms-integration/clients` and renders exact synced client counts without falling back to `fallbackClients` after fetch.
    - `Defect 93`: Completed / `CallbackSuccess` liquidation tasks are filtered out under the `Active` task status filter, appear under the `Completed` filter with a `Completed` badge, and are excluded from the `Active Tasks` count.
  - Run `npm test` and `npm run build` in `STARS/frontend`.
- [x] **4.5 (Edge-Case Checklist):**
  - Rework loop on Defect 91: Coordinator rejects `DonePendingReview` → `InProgress` → employee re-uploads signed copy → still does NOT dispatch to FOMS until Coordinator approves.
  - Partial/unvalidated payment in FOMS (`STARS-002`): creating a pending payment never pushes to STARS; approving it pushes exact balance/status.
  - Client sync idempotency (`Defect 92`): running `Sync from FOMS` twice produces zero duplicate clients and preserves existing `AssignedCoordinatorId`.
  - Liquidation callback failure (`Defect 93`): if FOMS returns 500/400, task remains retryable with visible error and is NOT prematurely hidden in `Completed`.

---

> [!NOTE]
> **Phase 4 verification notes (2026-12-10):**
> - **4.1:** New `FOMS.Tests/StarsDec9DefectsTests.cs` (FOMS-001 drift, STARS-002 gate and void/cancelled exclusion, STARS-004 retry and no-tracking; the `GET /api/integration/stars/clients` test already existed). Full FOMS backend: 853 passed, 0 failed.
> - **4.2:** New `invoiceDocumentAuthoritativeTotals.test.tsx`. FOMS frontend full run has 23 failures in 7 files that all pre-exist on `origin/develop` (the 2 in `integrationQaDefects` re-verified with this branch's InvoiceDocument/billing/ClientManagement changes reverted). The new and neighbouring invoice tests pass and `npm run build` succeeds.
> - **4.3 / 4.4:** Tests came with the Phase 3 commit. STARS backend 2098/2098 and STARS frontend 925/925 plus build pass.
> - **4.5:** Rework loop, pending-payment gate, client-pull upsert preserving coordinator, and failed liquidation callback staying retryable are each asserted by the tests above.

### Phase 5: Archive Plan, Comprehensive Report & Pull Requests
- [x] **5.1** Mark all phases checked and move this plan to `docs/archived_implementation_plans/STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`.
- [x] **5.2** Create comprehensive verification report at `docs/reports/STARS_FOMS_DEC9_DEFECTS_91_93_AND_PERF_REPORT.md` documenting all created/modified files, root causes resolved, regression/edge-case/performance results, and PR links.
- [x] **5.3** Push feature branches and open PRs using `gh pr create` (**zero AI/Claude attribution** in commits, PR titles, or PR bodies):
  - **STARS:** `fix/stars-foms-dec9-defects-91-93-and-perf` → `main`
  - **FOMS:** `fix/foms-stars-dec9-defects-and-perf` → `develop`
