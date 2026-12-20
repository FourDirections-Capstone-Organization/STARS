# STARS ↔ FOMS QA Dec 19 — Integrations 1–5 / STARS Defects #97–#101 Fix & Performance Report

Plan: `docs/archived_implementation_plans/STARS_FOMS_QA_DEC19_DEFECTS_97_101_INTEGRATION_PLAN.md`

| Repo | Branch | Base |
| :--- | :--- | :--- |
| STARS | `fix/stars-foms-defects-97-101-and-perf` | `origin/main` (backup: `backup/main-before-stars-foms-defects-97-101-fix`) |
| FOMS | `fix/foms-stars-qa-dec19-integ-2-3-4-5-and-perf` | `origin/develop` (backup: `backup/develop-before-foms-stars-qa-dec19-fix`) |

## Root causes and fixes

| # | Problem | Root cause | Fix |
| :--- | :--- | :--- | :--- |
| 1 / #97 | Signed Receiving Copy asked for a URL | `type="url"` inputs in `TaskView` and `FomsEndorsementPanel`; the attachment upload endpoint is Coordinator-only | New `POST api/foms-integration/tasks/{taskId}/upload-proof` (task creator, assignee, Coordinator or Manager; pdf/png/jpg/jpeg/webp, ≤ 10 MB) returning `{ attachmentId, fileName, signedUrl }`; both UIs use a shared `ProofFileInput` and send the returned URL |
| 2 / #98 | Updates not reflected across systems | FOMS AR feed read the legacy AR table; approvals without an invoice row skipped the STARS notify; STARS webhook did not reset the AR pull cooldown; Coordinator payments filtered on an empty `AssignedCoordinatorId` | FOMS feed reads live invoices and overlays legacy rows; STARS notify always runs with the first non-blank invoice reference (see "Found during Phase 5"); webhook clears the cooldown and `GetPaymentsAsync` runs the live pull when cold; Coordinators see all clients except those assigned to another Coordinator |
| 3 / #99 | Details incomplete, outcome missing in FOMS, no completed routes tab | AR feed lacked contact/outcome fields; `ProcessCollectionOutcomeAsync` only updated existing tasks; no completed sub-tab | FOMS feed adds client code, contact, address and latest follow-up outcome; outcome upserts a completed `StarsCollectionTask`; details modal and Sync Feed show all fields; STARS parses `[Collection Outcome]` comments (no migration) and has a **Completed Collection Routes** sub-tab |
| 4 / #100 | 187 STARS clients vs 169 in FOMS, all Active; "Assigned Coordinator FR-011" | FOMS merged legacy SQL clients; STARS back-filled phantom clients from AR statuses and never removed stale rows | FOMS sync matches `ClientsController` 1:1 and maps Suspended/Archived/Inactive to `Inactive`; STARS removes the phantom back-fill and, after a complete pull or batch webhook, deletes non-test clients absent from FOMS (never on a partial or malformed pull); UI drops the coordinator assignment and shows **Account Handler** |
| 5 / #101 | STARS remarks missing in FOMS; priority; URL receipt | Callback sent boilerplate; FOMS banner only for `Under Review`; priority UI; URL input | Callback remarks: stored `ResolutionRemarks` → latest user comment → generic text; DTO accepts `Remarks` and `ResolutionRemarks`; FOMS exposes `starsRemarks` and shows the callout for both statuses with `pre-wrap`; priority UI removed; receipt upload via `upload-proof` |

### Found during Phase 5

`Payment.InvoiceNo` is stored as an empty string (not null) for DMS/no-invoice payments, so the Phase 1.2 expression `payment.InvoiceNo ?? payment.InvoiceId` still passed `""` and STARS was not notified. `PaymentsController` now uses `PickInvoiceRef` (first non-blank value) at all four notify sites. Caught by the new regression test.

## Files

**FOMS backend:** `IntegrationController.cs`, `LiquidationsController.cs`, `PaymentsController.cs`, `StarsIntegrationService.cs`; tests `StarsIntegrationTests.cs`, `StarsIntegrationQaRemediationTests.cs`, new `QaDec19PaymentApprovalStarsNotifyTests.cs`.
**FOMS frontend:** `StarsCollectionWorkflow.tsx`, `LiquidationValidation.tsx`, `integrationService.ts`, `types/entities.ts`; new `qaDec19StarsPhase2.test.tsx`.
**STARS backend:** `FomsIntegrationController.cs`, `FomsIntegrationService.cs`, `IFomsIntegrationService.cs`, `FomsIntegrationDTOs.cs`; new `FomsQaDec19Phase3Tests.cs`; two existing test files adjusted.
**STARS frontend:** new `fomsProofUpload.ts` and `ProofFileInput.tsx`; `TaskView.tsx`, `FomsEndorsementPanel.tsx`, `FomsGraphRoutingPanel.tsx`, `CollectionFollowUpList.tsx`, `ClientManagementView.tsx`, `ClientAccountsList.tsx`, `ClientDetailModal.tsx`, `TaskForm.tsx`, `AIAssignmentView.tsx`, `LiquidationCorrectionsView.tsx`, `LiquidationTasksList.tsx`, `SubmitCorrectionModal.tsx`, type files; `ManagerCoordinatorAssignmentDrawer.tsx` deleted; new `FomsQaDec19Phase4.test.tsx`.

## Verification

| Suite | Result |
| :--- | :--- |
| FOMS `dotnet build` / `dotnet test` | clean / 893 of 893 passed |
| FOMS frontend `npm run build`, eslint on touched files | clean |
| FOMS frontend `vitest` (full) | 46 failures on a detached `origin/develop` baseline, 53 on this branch in the loaded run; the 7 that differed pass alone (5) or are in the baseline list (2: `emp001Flow`, `fmCrudSync` #8). No regression attributable to this work |
| STARS `dotnet build` / `dotnet test` (DMS excluded) | clean / 2,168 of 2,168 passed |
| STARS frontend `npm run build` / `vitest` (full) | clean / 101 files, 1,084 tests passed |

## Edge cases covered

- `.exe`, `.sh` and files over 10 MB are rejected in `TaskView`, the endorsement panel and the corrected-receipt modal without any upload or submit call; the backend rejects them too (403/400/404 paths tested).
- Pending-validation payments stay blocked from syncing to STARS; validated/approved payments sync, including DMS payments with no invoice row.
- Disputed/excluded invoices stay out of the live AR feed (FR-034).
- A partial or malformed FOMS client pull never deletes STARS clients; test fixtures are kept.
- Liquidation submission without `ResolutionRemarks` forwards the latest user task comment.

## Caveats

- No FOMS sync status is shown on completed routes: nothing stores it and the plan forbids a migration.
- Liquidation tasks are still created with the previous default priority because STARS tasks require one; it is only hidden from the UI.
- `assignedCoordinatorId/Name` remain on the API DTO for compatibility; the UI no longer shows them.
- The FOMS frontend suite has many failures that already exist on `origin/develop`.
