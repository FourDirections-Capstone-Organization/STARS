# STARS ↔ FOMS Dec 9 QA Defects (91–93, FOMS-001, STARS-002/004/005) — Verification Report

**Plan:** `docs/archived_implementation_plans/STARS_FOMS_DEC9_DEFECTS_91_93_AND_CI_PLAN.md`
**Issues #115 / #116 (CI):** resolved separately, see `GITHUB_ISSUES_115_116_FRONTEND_CI_FIX_REPORT.md`.

| Repo | Branch | Target | Backup branch |
| :--- | :--- | :--- | :--- |
| STARS | `fix/stars-foms-dec9-defects-91-93-and-perf` | `main` | `backup/main-before-stars-foms-dec9-defects-fix` |
| FOMS | `fix/foms-stars-dec9-defects-and-perf` | `develop` | `backup/develop-before-foms-stars-dec9-defects-fix` |

PR links: listed at the end.

## Root Causes Resolved

| ID | Root cause | Fix |
| :--- | :--- | :--- |
| **Defect 91** (Integ 1) | `SubmitSignedEndorsementAsync` marked the endorsement done and called FOMS as soon as the employee uploaded the signed copy, before Coordinator approval. The frontend then showed a hardcoded "30-day payment term activated" message. | Evidence is saved with `EndorsementStatus = "PendingReview"` and no FOMS call. The callback is gated server-side on `task.Status == Completed` (Coordinator approval via `ReviewTaskAsync`). The UI reflects the backend status and shows an "awaiting Coordinator approval" message. |
| **FOMS-001** (Integ 1) | `CreateInvoice` discarded the per-waybill fuel surcharge and recomputed it with the global rate. Non-numeric client IDs defaulted to client `1`. The invoice document recomputed totals client-side from fallback rates that differ from the backend defaults. | Surcharge now equals the sum of waybill surcharges and the invoice rate is derived from it, so total and AR balance match the itemized lines. Rate lookup resolves the client properly and uses `AsNoTracking`. `InvoiceDocument` renders the authoritative `waybillBreakdown` / saved rate, and `billing.ts` prefers client-specific rates with backend-aligned defaults. |
| **STARS-002** (Integ 2) | `CreatePayment` / `UpdatePayment` pushed payment status to STARS even for unvalidated payments. | Push only for finalized statuses (`Validated`, `Approved`, `Paid`, `Rejected`, `Reversed`). `NotifyPaymentStatusChangeAsync` also skips void/cancelled invoices. |
| **Defect 92 / STARS-004** (Integ 4) | One-shot HTTP attempt on client sync (a cold-start 5xx dropped the client). Untracked-query overhead. STARS live pull called a FOMS endpoint that returned 404. FOMS UI did not surface a failed STARS sync. | Bounded 2-retry backoff (500 ms / 1500 ms) on transient failures, `AsNoTracking` on read paths, `GET /api/integration/stars/clients` exposed (API-key protected, sanitized DTO), failed-sync warning toast. STARS parser hardened against malformed rows; `Sync Refresh` shows a success or error toast. |
| **Defect 93 / STARS-005** (Integ 5) | A successful liquidation callback never set `IsApproved` or `LiquidationStatus = "Completed"`, and the list never showed a Completed badge. | Callback success sets `IsApproved = true`, `LiquidationStatus = "Completed"`, `CorrectionStatus = "Completed"`. The shared `isLiquidationTaskCompleted` helper drives the filter, the badge and the Active Tasks count. |

## Files Changed

### STARS (12 files, +477 / −58)
- `backend/Models/TaskFomsLiquidationDetail.cs`
- `backend/Modules/FomsIntegration/FomsIntegrationService.cs`
- `backend/Tests/FomsIntegration/FomsIntegrationTests.cs`
- `frontend/src/components/ClientManagement/ClientManagementView.tsx`
- `frontend/src/components/LiquidationCorrections/LiquidationCorrections.css`
- `frontend/src/components/LiquidationCorrections/LiquidationCorrectionsView.tsx`
- `frontend/src/components/LiquidationCorrections/LiquidationTasksList.tsx`
- `frontend/src/components/LiquidationCorrections/types.ts`
- `frontend/src/components/TaskView/TaskView.tsx`
- `frontend/src/test/FomsClientSyncIntegration.test.tsx`
- `frontend/src/test/FomsEndorsementIntegration.test.tsx`
- `frontend/src/test/FomsLiquidationIntegration.test.tsx`

### FOMS (11 files, +719 / −74)
- `foms-backend/FOMS.Api/Controllers/IntegrationController.cs`
- `foms-backend/FOMS.Api/Controllers/InvoicesController.cs`
- `foms-backend/FOMS.Api/Controllers/PaymentsController.cs`
- `foms-backend/FOMS.Application/Interfaces/IStarsIntegrationService.cs` (interface change)
- `foms-backend/FOMS.Infrastructure/Services/StarsIntegrationService.cs`
- `foms-backend/FOMS.Tests/StarsDec9DefectsTests.cs` (new)
- `foms-backend/FOMS.Tests/StarsIntegrationTests.cs`
- `foms-frontend/src/__tests__/invoiceDocumentAuthoritativeTotals.test.tsx` (new)
- `foms-frontend/src/components/InvoiceDocument.tsx`
- `foms-frontend/src/pages/ClientManagement.tsx`
- `foms-frontend/src/utils/billing.ts`

No new NuGet or npm packages. DMS tests were not run.

## Verification Results

| Suite | Result |
| :--- | :--- |
| STARS backend `dotnet test` | 2098 / 2098 passed |
| STARS frontend `npm test` | 925 / 925 passed |
| STARS frontend `npm run build` | Success |
| FOMS backend `dotnet test` | 853 passed, 0 failed |
| FOMS frontend `npm run build` | Success |
| FOMS frontend `npm test` | New and neighbouring invoice tests pass. 23 failures in 7 files, all pre-existing on `origin/develop` (the 2 in `integrationQaDefects` were re-verified with this branch's changes reverted). |

## Edge Cases (each asserted by tests)

- **Rework loop (Defect 91):** Coordinator rejection returns the task to `InProgress`; a re-uploaded signed copy still does not reach FOMS until approval.
- **Pending payment (STARS-002):** a pending payment never pushes to STARS; approval pushes the exact status.
- **Client sync idempotency (Defect 92):** repeated pulls create no duplicates and keep `AssignedCoordinatorId`.
- **Failed liquidation callback (Defect 93):** the task stays retryable with `Retry FOMS Sync` and is not shown as Completed in the UI.

## Notes on Deviations from the Plan Text

- A successful approved endorsement dispatch leaves `EndorsementStatus = "Completed"` (the existing contract), not `"Endorsed"`.
- A failed liquidation callback keeps the existing backend behavior (task remains `Completed`, statuses unchanged); the frontend helper treats `fomsSyncStatus = "Failed"` as not completed so the task stays under Active.

## Pull Requests

- STARS → `main`: https://github.com/FourDirections-Capstone-Organization/STARS/pull/118
- FOMS → `develop`: https://github.com/crystalyjoyce/FOMS-System-Repository/pull/36
