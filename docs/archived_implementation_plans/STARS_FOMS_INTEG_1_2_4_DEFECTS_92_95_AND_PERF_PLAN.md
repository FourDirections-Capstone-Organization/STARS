# Implementation Plan: STARS ↔ FOMS Integration Defects (Integ 1 / #95, Integ 2, Integ 4 / #92) & Performance Optimization

> **Status:** COMPLETED & VERIFIED  
> **Scope:** Resolve all remaining failed items from the **FOMS–STARS Integration QA Report** (Integrations 1, 2, and 4) and the **STARS Defects Tracker** (**Defect #92** and **Defect #95**), aligned full-stack across both **STARS** and **FOMS** with zero new NuGet/npm packages.

---

## 1. Repository & Branch Strategy

Following the branching convention established in `docs/archived_implementation_plans/` (e.g., `STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`), both backup and feature branches must be cut directly from their respective production/integration origin branches before any code changes begin:

| Repository | Base / Target PR Branch | Backup Branch (pushed to `origin`) | Feature / Fix Branch |
| :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-stars-foms-integ-1-2-4-fix` | `fix/stars-foms-integ-1-2-4-defects-92-95` |
| **FOMS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\FOMS-System-Repository`) | `origin/develop` | `backup/develop-before-foms-stars-integ-1-2-4-fix` | `fix/foms-stars-integ-1-2-4-defects-92-95` |

- **Active Plan Path:** `docs/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_PLAN.md`
- **Post-Verification Archive Path:** `docs/archived_implementation_plans/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_PLAN.md`
- **Post-Verification Report Path:** `docs/reports/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_REPORT.md`

---

## 2. Guardrails & Execution Rules

- **Compact, Optimal, Straightforward Code:** Keep edits strictly scoped to the affected controllers, services, DTOs, and React components. Avoid overengineering, unnecessary abstractions, or new third-party packages.
- **Fullstack Alignment:** Every FOMS backend endpoint/DTO change must be paired with its STARS backend consumer and STARS/FOMS frontend UI so nothing is disconnected.
- **Regression & Edge-Case Verification:** Run full STARS backend (`dotnet test`), STARS frontend (`npm test`, `npm run build`), FOMS backend (`dotnet test`), and FOMS frontend (`npm test`, `npm run build`) regression suites to confirm previous fixes (including Defects #91, #93, #94, and Integrations 3 & 5) remain intact.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, document the diagnostics and root cause in a failure report, and inform the user so a fresh session can address it instead of looping.
- **Archival, Reporting & PR Rules:**
  - Once all phases are verified and every checkbox is checked, move this plan to `docs/archived_implementation_plans/` and write a comprehensive report (files created/modified, root causes, test/edge-case/performance results, PR URLs) to `docs/reports/`.
  - Push backup branches and feature branches, then open PRs via `gh pr create` to **`origin/main`** (STARS) and **`origin/develop`** (FOMS). **Zero AI / Claude attribution** anywhere in commits, PR titles, or PR bodies.

---

## 3. Forensic Root-Cause Analysis (Historical Context + Current Codebase)

Historical context reviewed from `docs/reports/STARS_FOMS_DEC9_DEFECTS_91_93_AND_PERF_REPORT.md`, `docs/archived_implementation_plans/STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`, `docs/reports/STARS_FOMS_QA_V4_INTEGRATION_REPORT.md`, and recent commits on `STARS` (`92d6615`, `494b4ce`, `7652834`, `4a029e1`) and `FOMS` (PR #36: `3d2f96ba`, `d1534115`, `3d8ea0db`).

### 3.1 Integration 1 & STARS Defect #95 — Invoice Document Sent as Link / PDF Not Accessible
- **QA Symptoms:**
  - *FOMS QA Report (Integ 1 — FAILED):* Invoice details are reflected in STARS, but the invoice document is reported as not received; STARS shows an unverified URL (`https://foms.blob.core.windows.net/invoices/INV-2`) rather than an accessible attached PDF file.
  - *STARS Defect #95 (Opened):* `"Invoice document sent by the FOMS are PDF while it reflects on STARS as a link."`
- **Verified Root Causes:**
  1. **FOMS Backend (`StarsIntegrationService.cs:131-150`):** `RequestInvoiceEndorsementAsync` constructs a hardcoded placeholder Azure Blob URL (`https://foms.blob.core.windows.net/invoices/{invoice.InvoiceNo}.pdf`) where **no PDF file is ever generated or uploaded**. Fetching it returns `404 ResourceNotFound` XML.
  2. **STARS Backend (`FomsIntegrationController.cs` / `FomsIntegrationService.cs`):** Has no authenticated PDF proxy endpoint to fetch the real invoice PDF from FOMS using `X-Api-Key`, so the browser tries to fetch the dead external Blob URL directly (triggering 404/CORS and always falling back to STARS's `"Invoice PDF unavailable in FOMS storage"` summary from commit `92d6615`).
  3. **STARS Frontend (`FomsEndorsementPanel.tsx:1020-1030, 1163-1173, 1662` & `TaskView.tsx:3359-3369`):** While commit `4a029e1`/`92d6615` upgraded `AIAssignmentView.tsx` to a PDF card, **`FomsEndorsementPanel.tsx`** (table rows + create-task modal) and **`TaskView.tsx`** (endorsement header) still render raw `<a href={invoiceDocumentUrl}>` links / `<input value={documentUrl}>` text fields.

### 3.2 Integration 2 — Payments Pending Validation Synchronized to STARS
- **QA Symptom:**
  - *FOMS QA Report (Integ 2 — FAILED):* `"Payment records continue to synchronize to STARS even when their status in FOMS is Pending for Validation. Expected: Payment records should be synchronized to STARS only after FOMS completes the required payment validation. Records pending validation should not be synchronized."`
- **Verified Root Causes (Why PR #36 did not fully stop it):**
  1. **FOMS `PaymentsController.cs:1029` (`ActionOnPayment`):** Calls `await TryNotifyStarsOfPaymentStatusAsync(...)` **unconditionally** without checking `IsStarsSyncablePaymentStatus(payment.PaymentStatus)`.
  2. **FOMS `StarsIntegrationService.cs:653-676` (`NotifyPaymentStatusChangeAsync` — DMS payment fallback):** When `invoice == null && sqlInvoice == null`, it loads `dmsPayment` and **still pushes a payment status record to STARS even when `dmsPayment.PaymentStatus` is `"Pending Validation"` (`isApproved == false`)**!
  3. **FOMS `StarsIntegrationService.cs:638-703` (`NotifyPaymentStatusChangeAsync` — Invoice gate gap):** Even for standard invoices, `NotifyPaymentStatusChangeAsync` checks `invoice.DocumentStatus` (`Draft`/`For Review`/`Void`) but **never checks whether the invoice has an unvalidated/pending payment** (`Pending Validation`, `Pending for Validation`, `Pending Finance Validation`, `On Hold`, `Exception`). Thus, any call (manual `TriggerStatusSync`, invoice update, or unvalidated payment path) pushes payment status while validation is still pending.
  4. **STARS Defense-in-Depth Gap (`FomsIntegrationService.cs:650-681`):** `ProcessPaymentStatusWebhookAsync` blindly persists any inbound `PaymentStatus` without rejecting pending-validation states (`Pending Validation`, `Pending for Validation`, `Pending Finance Validation`, `Unvalidated`).

### 3.3 Integration 4 & STARS Defect #92 — Client Accounts Out of Sync, Newly Created Client Missing, TIN ID Missing
- **QA Symptoms:**
  - *FOMS QA Report (Integ 4 — FAILED):* `"FOMS contains more client accounts than STARS displays. A newly created client account also does not appear in STARS, indicating an incomplete client account synchronization."`
  - *STARS Defect #92 (Opened):* `"Client accounts are not sync. FOMS has more clients than what the STARS displays, and the newly created client does not reflect on STARS. - add TIN ID on the fields"`
- **Verified Root Causes (Why PR #36 & STARS `7652834` did not fully resolve it):**
  1. **FOMS Never Sends `TinId` (`StarsIntegrationContracts.cs:391-413`, `StarsIntegrationService.cs:1897-1908, 1975-2006`):** `FomsClientSyncDto` has **no `TinId` property**, and neither `SyncClientToStarsAsync` nor `GetClientSyncPayloadsAsync` maps `client.Tin` (even though `FOMS.Domain.Entities.Client.Tin` exists and STARS commit `7652834` added `TinId` on the STARS side).
  2. **STARS Batch Sync Drops `TinId` (`FomsIntegrationService.cs:2339-2355`):** `ProcessClientBatchSyncWebhookAsync` creates new `FomsClientAccount` entities **without setting `TinId = clientDto.TinId?.Trim()`**.
  3. **Dual-DB & Active-Balance Split in FOMS (`StarsIntegrationService.cs:1962-2007` vs `ClientsController.cs:135-160`):**
     - `GetClientSyncPayloadsAsync` only reads `_fomsDb.Clients` when `_context.Clients.Count == 0`. Any clients existing in `_fomsDb.Clients` while `_context.Clients` is non-empty are silently dropped.
     - `ClientsController.GetClients()` includes archived clients with `CurrentBalance > 0m`, whereas `GetClientSyncPayloadsAsync` strictly filters `!c.Archived`, causing FOMS UI to display more client accounts than STARS receives.
  4. **STARS Pull Cooldown Stale Cache (`FomsIntegrationService.cs:2465, 2654`):** `ProcessClientSyncWebhookAsync` / `ProcessClientBatchSyncWebhookAsync` do not invalidate `FomsClientsSyncCooldownKey`, and a failed live pull caches the failure cooldown, hiding newly created FOMS clients on subsequent loads until the cooldown expires.

---

## 4. Target End-to-End Architecture & Performance Design

```mermaid
flowchart LR
    subgraph Integ1["Integ 1 & Defect #95: Real Invoice PDF Endorsement"]
        F1["FOMS RequestInvoiceEndorsementAsync<br/>(Real PDF Endpoint URL)"] --> S1["STARS TaskFomsInvoiceDetail<br/>(/api/foms-integration/endorsements/{inv}/document.pdf)"]
        S1 --> S2["STARS Authenticated PDF Proxy<br/>(Pooled HttpClient + X-Api-Key + 5m IMemoryCache)"]
        S2 --> F2["FOMS GET /api/integration/stars/invoices/{inv}/document.pdf<br/>(Zero-Dep Pure C# PDF Builder, AsNoTracking, <5ms)"]
        S2 --> UI1["STARS UI: AIAssignmentView, FomsEndorsementPanel, TaskView<br/>(Shared PDF File Card w/ Inline Preview & Download)"]
    end

    subgraph Integ2["Integ 2: Strict Payment Validation Gate"]
        P1["FOMS Payment Created / Updated<br/>(Pending Validation)"] -->|"Blocked at Controller & Service"| X1["NO STARS Push"]
        P2["FOMS Finance Manager Validates/Approves<br/>(Validated / Approved / Paid / Rejected)"] -->|"Allowed"| S3["STARS POST /payment-status<br/>(Defense-in-Depth Pending Guard)"]
    end

    subgraph Integ4["Integ 4 & Defect #92: Complete Client Sync + TIN ID"]
        C1["FOMS Create/Update Client<br/>(Includes TinId + 2x Backoff Retry)"] --> C2["STARS /client-sync<br/>(Upserts TinId + Invalidates Cooldown)"]
        C3["STARS Live Pull / FOMS Batch Sync<br/>(Merged _context + _fomsDb, AsNoTracking, Includes TinId)"] --> C4["STARS ClientManagementView<br/>(Full Parity + TIN ID Display & Search)"]
    end
```

### Performance Optimizations Included
- **Zero-Dependency On-Demand PDF Stream (`InvoicePdfBuilder`):** Generates a valid `%PDF-1.4` document in memory in <5 ms using `.AsNoTracking()` queries—no external Blob Storage network roundtrips, no disk I/O, and zero new NuGet packages.
- **Short-TTL `IMemoryCache` on STARS PDF Proxy (5 min):** Repeated PDF previews and downloads by Coordinators/Assignees are served directly from memory without re-hitting FOMS.
- **Single-Pass `AsNoTracking()` Client Merge:** `GetClientSyncPayloadsAsync` uses `.AsNoTracking()` and a case-insensitive `Dictionary` to merge `_context.Clients` and `_fomsDb.Clients` in $O(N)$ time with zero EF change-tracking overhead.
- **Targeted Cooldown Invalidation:** Invalidating `FomsClientsSyncCooldownKey` on inbound client webhooks keeps live sync fresh without increasing unnecessary polling traffic.

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 1: Git Hygiene, Backup Points & Feature Branches
- [x] **1.1 (STARS):** Fetch `origin`; create and push backup branch `backup/main-before-stars-foms-integ-1-2-4-fix` from `origin/main`; checkout new branch `fix/stars-foms-integ-1-2-4-defects-92-95` from `origin/main`.
- [x] **1.2 (FOMS):** Fetch `origin` in `FOMS-System-Repository`; create and push backup branch `backup/develop-before-foms-stars-integ-1-2-4-fix` from `origin/develop`; checkout new branch `fix/foms-stars-integ-1-2-4-defects-92-95` from `origin/develop`.

---

### Phase 2: FOMS Backend & Frontend Implementation (`FOMS-System-Repository`)
- [x] **2.1 (Integ 1 / Defect #95 — Real Invoice PDF Builder & Endpoint):**
  - Add compact, zero-dependency `foms-backend/FOMS.Infrastructure/Services/InvoicePdfBuilder.cs` that generates a valid `%PDF-1.4` invoice document (Invoice No, Billing/Due dates, Payment Terms, Client Name/TIN/Contact/Email/Address, Waybill/Charge Breakdown, Subtotal, VAT, Fuel Surcharge, Total Amount, Status).
  - Add `GenerateInvoicePdfAsync(string invoiceNo)` to `IStarsIntegrationService` and `StarsIntegrationService` using `.AsNoTracking()` queries against `_context.Invoices` (with `_fomsDb.Invoices` fallback), `_context.Clients`, and linked waybills.
  - Expose `[HttpGet("api/integration/stars/invoices/{invoiceNo}/document.pdf")]` in `IntegrationController.cs` guarded by `AuthorizeStarsAccess(requireWriteOrDecide: false)`, returning `File(pdfBytes, "application/pdf", $"{invoiceNo}.pdf")` with `Content-Disposition: inline` and `Cache-Control: private, max-age=300`.
  - Update `StarsIntegrationService.RequestInvoiceEndorsementAsync` (L131–150) so `InvoiceDocumentUrl` points to the real FOMS PDF endpoint (`{baseUrl}/api/integration/stars/invoices/{invoice.InvoiceNo}/document.pdf`) when `_options.InvoiceDocumentBaseUrl` is not explicitly configured to a live document host (eliminating the dead `foms.blob.core.windows.net` default).
- [x] **2.2 (Integ 2 — Strict Payment Validation Gate Everywhere):**
  - In `foms-backend/FOMS.Api/Controllers/PaymentsController.cs`:
    - Gate `ActionOnPayment` (L1029) with `if (IsStarsSyncablePaymentStatus(payment.PaymentStatus))` before calling `TryNotifyStarsOfPaymentStatusAsync`.
  - In `foms-backend/FOMS.Api/Controllers/FinancePaymentsController.cs`:
    - Gate `TryNotifyStarsOfPaymentStatusAsync` calls (L560, L888, L1050) so only finalized payment statuses (`Validated`, `Approved`, `Paid`, `Rejected`, `Reversed`) trigger STARS sync.
  - In `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs` (`NotifyPaymentStatusChangeAsync`, L638–703):
    - In the DMS payment fallback (L653–676): if `dmsPayment.PaymentStatus` is NOT a finalized status (e.g., `Pending Validation`, `Pending for Validation`, `Pending Finance Validation`, `On Hold`, `Exception`), return `(false, "Payment is pending validation and cannot be synchronized to STARS.")` instead of pushing.
    - For standard invoices: query the latest payment for the invoice (`.AsNoTracking()`); if the latest payment is in a pending-validation state (`Pending Validation`, `Pending for Validation`, `Pending Finance Validation`, `Unvalidated`), block synchronization and return `(false, ...)` so pending-validation payments can never sync to STARS until validated/approved/rejected. (Invoices with zero payments continue to sync normally on invoice approval/dispatch/receipt.)
- [x] **2.3 (Integ 4 / Defect #92 — Client Sync Parity & `TinId` Field):**
  - Add `public string? TinId { get; set; }` to `FomsClientSyncDto` in `foms-backend/FOMS.Application/Contracts/StarsIntegrationContracts.cs`.
  - Populate `TinId = client?.Tin` (and `sqlClient?.Tin` if present on SQL entity) in both `SyncClientToStarsAsync` and `GetClientSyncPayloadsAsync` in `StarsIntegrationService.cs`.
  - Update `GetClientSyncPayloadsAsync` to include every non-archived client (plus archived clients with `CurrentBalance > 0m`, matching `ClientsController.GetClients()`) from `_context.Clients.AsNoTracking()` **merged** with any missing clients from `_fomsDb.Clients.AsNoTracking()` (deduplicated case-insensitively by `ClientCode`/`Id`).
  - Verify `ClientsController.CreateClient` and `UpdateClient` pass the canonical `client.ClientCode ?? client.Id` to `SyncClientToStarsAsync` and return accurate `starsSyncStatus` / `starsSyncMessage` to `foms-frontend/src/pages/ClientManagement.tsx`.

---


> **Phase 1-2 implementation notes (FOMS commit 1669a74b on fix/foms-stars-integ-1-2-4-defects-92-95):** develop already contained `InvoicePdfBuilder`, the signed `/api/invoices/{id}/document` endpoint, the `ActionOnPayment` `IsStarsSyncablePaymentStatus` gate and the DMS-fallback pending block, so those were reused rather than rewritten. Added: `GenerateInvoicePdfAsync` + `GET api/integration/stars/invoices/{invoiceNo}/document.pdf`; endorsement URL now targets it; gate also covers `Pending for Validation`/`Unvalidated` and a pending latest payment; `TinId` in sync DTO/payloads; archived-with-balance parity; canonical `ClientCode` sync and `starsSyncStatus` on update. FinancePaymentsController calls only run after a payment is set to Paid and are covered by the central service gate. FOMS full suite: 865 pass, 2 pre-existing failures (AiDuplicateScan Security_DisguisedPdf..., QaDefectRemediation DEF04) also failing on origin/develop. No FOMS frontend change was needed.

### Phase 3: STARS Backend & Frontend Implementation (`STARS`)
- [x] **3.1 (Integ 1 / Defect #95 — Authenticated PDF Proxy & Unified PDF UI):**
  - **STARS Backend (`FomsIntegrationService.cs` & `FomsIntegrationController.cs`):**
    - Add `GetEndorsementInvoicePdfAsync(string invoiceNumber)` to `IFomsIntegrationService` / `FomsIntegrationService`: fetches `GET {_settings.BaseUrl}/api/integration/stars/invoices/{Uri.EscapeDataString(invoiceNumber)}/document.pdf` using pooled `IHttpClientFactory` + `X-Api-Key`, validates PDF magic bytes (`%PDF-`), and caches the bytes in `IMemoryCache` for 5 minutes.
    - Expose `[HttpGet("api/foms-integration/endorsements/{invoiceNumber}/document.pdf")]` (`[Authorize]`) in `FomsIntegrationController.cs` returning `File(pdfBytes, "application/pdf")` with `Content-Disposition: inline; filename="{invoiceNumber}.pdf"`.
    - In `CreateEndorsementTaskAsync`: normalize `InvoiceDocumentUrl` to `/api/foms-integration/endorsements/{Uri.EscapeDataString(cleanInvoice)}/document.pdf` when the incoming URL is empty or points to the legacy dead `foms.blob.core.windows.net` placeholder (or FOMS's API-key-protected PDF endpoint), so every endorsement detail resolves cleanly in the browser.
  - **STARS Frontend (`invoicePdfFallback.ts`, `AIAssignmentView.tsx`, `FomsEndorsementPanel.tsx`, `TaskView.tsx`):**
    - Update `resolveEndorsementInvoicePdf` in `frontend/src/utils/invoicePdfFallback.ts` to request the STARS authenticated proxy `/api/foms-integration/endorsements/{encodeURIComponent(invoiceNumber)}/document.pdf` via the authenticated `api` client (`responseType: 'blob'`), validating `%PDF-` / `application/pdf` before falling back to `jsPDF` only when FOMS is unreachable.
    - Wire `AIAssignmentView.tsx` to use the real proxy URL so the genuine FOMS Invoice PDF renders cleanly in Preview & Download without showing the "unavailable" banner.
    - Update `FomsEndorsementPanel.tsx` (table rows L1020–1030, L1163–1173, and modal L1662) and `TaskView.tsx` (L3359–3369) to replace raw URL links/inputs with a clean **Invoice PDF** file card/button supporting inline PDF Preview modal and direct PDF Download.
- [x] **3.2 (Integ 2 — Defense-in-Depth Pending Payment Guard):**
  - In `backend/Modules/FomsIntegration/FomsIntegrationService.cs` (`ProcessPaymentStatusWebhookAsync`, L650–681): reject any payload whose `PaymentStatus` or `CurrentStatus` is a pending-validation status (`Pending Validation`, `Pending for Validation`, `Pending Finance Validation`, `Unvalidated`) and return `ApiResponseDTO<bool>.Failure(...)` without writing to `FomsClientFinancialStatuses`.
- [x] **3.3 (Integ 4 / Defect #92 — Complete `TinId` Sync, Cache Invalidation & UI Alignment):**
  - In `backend/Modules/FomsIntegration/FomsIntegrationService.cs`:
    - Set `TinId = clientDto.TinId?.Trim()` when inserting new `FomsClientAccount` rows inside `ProcessClientBatchSyncWebhookAsync` (L2339–2355).
    - Invalidate `FomsClientsSyncCooldownKey` after successful `ProcessClientSyncWebhookAsync` and `ProcessClientBatchSyncWebhookAsync` so newly pushed FOMS clients are immediately visible without stale cooldown interference.
    - Reduce `FomsSyncFailureCooldown` (e.g., to 10 seconds) so transient FOMS errors do not stall subsequent client refreshes.
  - In `frontend/src/components/ClientManagement/ClientAccountsList.tsx` & `ClientDetailModal.tsx`:
    - Verify `TIN ID` column/field displays `client.tinId || '—'` cleanly and include `tinId` in client search filtering.

> **Phase 3 implementation notes (STARS, branch `fix/stars-foms-integ-1-2-4-defects-92-95`):**
> - **Backend:** `GetEndorsementInvoicePdfAsync` (X-Api-Key, `%PDF-` magic-byte check, 5 min `IMemoryCache`, failures never cached) + `GET api/foms-integration/endorsements/{invoiceNumber}/document.pdf` (`[Authorize]`, inline, `Cache-Control: private, max-age=300`). `CreateEndorsementTaskAsync` now stores the proxy path when the incoming URL is empty, the dead `foms.blob.core.windows.net` placeholder, or FOMS's key-protected `/api/integration/stars/invoices/...` URL (FOMS Phase 2 now sends the latter). Other absolute URLs are kept as-is.
> - **Integ 2:** `ProcessPaymentStatusWebhookAsync` rejects `Pending Validation` / `Pending for Validation` / `Pending Finance Validation` / `Unvalidated` in `PaymentStatus` or `CurrentStatus` (case-insensitive) before any DB write.
> - **Integ 4:** batch webhook now persists `TinId`; both client webhooks remove `FomsClientsSyncCooldownKey`; failure cooldown 15 s → 10 s. The live pull (`GetClientAccountsAsync`) and `ApplyClientSyncUpdate` already carried `TinId` and kept `AssignedCoordinatorId` (STARS commit `7652834`), so only tests were added there. `ClientAccountsList`/`ClientDetailModal` already rendered TIN ID; added `tinId` to the list search filter.
> - **Frontend:** `resolveEndorsementInvoicePdf` tries the authenticated proxy via `api` (`responseType: 'blob'`, PDF content-type check) → direct absolute URL → jsPDF fallback only when FOMS is unreachable. Relative STARS paths are no longer plain-`fetch`ed (they need the JWT). New shared `FomsFinancialMetrics/InvoicePdfCard.tsx` (file card + Preview modal + Download) replaces the raw links/inputs in `FomsEndorsementPanel` (2 table rows + create-task modal) and `TaskView`; `AIAssignmentView` picks up the proxy through the resolver unchanged (its documentUrl is now the `/api/...` path, so the PDF card shows).
> - **Tests added:** 16 backend cases (FomsIntegrationTests: PDF proxy fetch/cache/non-PDF/unreachable, URL normalization x4, pending-payment rejection x5 + accept after validation, batch TinId + cooldown, single-webhook cooldown, live pull TinId + coordinator preserved), plus frontend (resolver rewritten proxy-first, `InvoicePdfCard.test.tsx`, TIN display/search/detail). STARS backend full suite 2,243 pass; vitest 1,053/1,054 — the one failure (`DeliveryAnalyticsClickThrough`, OpAdmin "Clear Driver Filter") is caused by the user's uncommitted edit to `OpAdmin_Dashboard.tsx` (removed an `onClick`), not this work; it passes with that file stashed. `npm run build` OK; `tsc` error count 214 (baseline ~222), none in touched files.
> - Items 4.3/4.4 are therefore already written and green; 4.1/4.2/4.5/4.6 remain.

---

### Phase 4: Regression, Edge-Case & Performance Verification, Archival & PRs
> **3-Failure Stop Rule:** If any build or test fails 3 consecutive times, stop immediately, write a failure report, and notify the user.

- [x] **4.1 (FOMS Backend Tests & Regression):**
  - Add unit tests in `FOMS.Tests/` covering:
    - **Integ 1:** `InvoicePdfBuilder` / `GenerateInvoicePdfAsync` / `GET /api/integration/stars/invoices/{invoiceNo}/document.pdf` returns valid `%PDF-1.4` bytes with invoice number, client details, and totals; rejects unauthorized callers (401/403).
    - **Integ 2:** `NotifyPaymentStatusChangeAsync` blocks when latest payment is `Pending Validation` / `Pending for Validation` (both standard and DMS fallback) and succeeds once validated/approved; `PaymentsController.ActionOnPayment` and `FinancePaymentsController` do not push unvalidated payments.
    - **Integ 4:** `SyncClientToStarsAsync` and `GetClientSyncPayloadsAsync` include `TinId` and merge `_context.Clients` + `_fomsDb.Clients` without duplicates using `.AsNoTracking()`.
  - Run full FOMS backend regression suite (`dotnet test`).
- [x] **4.2 (FOMS Frontend Build & Tests):**
  - Run `npm run build` and targeted/regression Vitest suites in `FOMS-System-Repository/foms-frontend`.
- [x] **4.3 (STARS Backend Tests & Regression):**
  - Add unit tests in `STARS/backend/Tests/FomsIntegration/FomsIntegrationTests.cs` covering:
    - **Integ 1 / #95:** `GetEndorsementInvoicePdfAsync` fetches PDF from FOMS with `X-Api-Key`, caches on second call (single HTTP call), and returns valid `%PDF-` bytes; `CreateEndorsementTaskAsync` stores proxy URL instead of dead blob link.
    - **Integ 2:** `ProcessPaymentStatusWebhookAsync` rejects `"Pending Validation"` / `"Pending for Validation"` payloads without inserting into `FomsClientFinancialStatuses`.
    - **Integ 4 / #92:** `ProcessClientBatchSyncWebhookAsync` persists `TinId` on newly inserted clients; `ProcessClientSyncWebhookAsync` invalidates cooldown cache; `GetClientAccountsAsync` pulls and preserves `TinId` and `AssignedCoordinatorId`.
  - Run full STARS backend regression suite (`dotnet test`).
- [x] **4.4 (STARS Frontend Tests & Build):**
  - Update/add Vitest tests in `STARS/frontend/src/test/` covering:
    - **Integ 1 / #95:** `resolveEndorsementInvoicePdf` fetches authenticated proxy PDF without fallback banner when FOMS PDF is returned, and falls back cleanly only when unreachable; `FomsEndorsementPanel` and `TaskView` render PDF preview/download controls instead of raw links.
    - **Integ 4 / #92:** `ClientAccountsList` and `ClientDetailModal` render `TIN ID` and support searching by `tinId`.
  - Run full STARS frontend regression suite (`npm test` and `npm run build`).
- [x] **4.5 (Edge-Case Checklist):**
  - Invoice PDF requested for non-existent invoice → clean 404 from FOMS, STARS frontend falls back gracefully without raw XML or crash.
  - Invoice with zero payments approved/sent in FOMS → still syncs `Unpaid` status to STARS (no regression to Integ 2 lifecycle).
  - Payment created as `Pending Validation`, then validated/approved → zero STARS calls on creation; single STARS push with `Paid`/`Unpaid` after validation.
  - Newly created client in FOMS with `TIN ID` → immediately appears in STARS with `TIN ID` populated, zero duplicates on repeated `Sync Refresh`, existing `AssignedCoordinatorId` preserved.
  - Integrations 3 (Overdue Collection) and 5 (Liquidation Correction) + Defects #91, #93, #94 remain green.
- [x] **4.6 (Archive Plan, Comprehensive Report & Pull Requests):**
  - Mark all checkboxes complete and move this plan to `docs/archived_implementation_plans/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_PLAN.md`.
  - Create comprehensive verification report at `docs/reports/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_REPORT.md` listing all created/modified files, root causes, test/edge-case/performance results, and PR links.
  - Push backup branches and feature branches, then open PRs via `gh pr create` (**zero AI/Claude attribution**):
    - **STARS:** `fix/stars-foms-integ-1-2-4-defects-92-95` → `origin/main`
    - **FOMS:** `fix/foms-stars-integ-1-2-4-defects-92-95` → `origin/develop`


> **Phase 4 verification notes:** FOMS backend 865 pass / 2 pre-existing failures (identical on origin/develop); FOMS frontend `npm run build` OK (no frontend source change was required, so no FOMS vitest changes). STARS backend 2,243/2,243; STARS vitest 1,053/1,054 (the one failure is caused by the user's uncommitted `OpAdmin_Dashboard.tsx` edit); `npm run build` OK. FOMS 4.1 tests live in `StarsIntegrationQaRemediationTests.cs`. Edge cases in 4.5 are covered by those tests plus the STARS FomsIntegrationTests cases listed in the Phase 3 notes.
