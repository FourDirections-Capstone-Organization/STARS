# Report: STARS ↔ FOMS Integration 1, 2, 4 and Defects #92 / #95

**Status:** Complete and verified. Plan archived at `docs/archived_implementation_plans/STARS_FOMS_INTEG_1_2_4_DEFECTS_92_95_AND_PERF_PLAN.md`.

## Pull Requests
- STARS (`fix/stars-foms-integ-1-2-4-defects-92-95` → `main`): https://github.com/FourDirections-Capstone-Organization/STARS/pull/139
- FOMS (`fix/foms-stars-integ-1-2-4-defects-92-95` → `develop`): https://github.com/crystalyjoyce/FOMS-System-Repository/pull/37
- Backup branches pushed: `backup/main-before-stars-foms-integ-1-2-4-fix` (STARS), `backup/develop-before-foms-stars-integ-1-2-4-fix` (FOMS).

## Root causes and fixes

| Item | Root cause | Fix |
| :--- | :--- | :--- |
| Integ 1 / #95 | FOMS sent a placeholder blob URL where no PDF existed; STARS had no authenticated way to fetch a real PDF; several STARS screens rendered raw links. | FOMS: `GenerateInvoicePdfAsync` + `GET api/integration/stars/invoices/{invoiceNo}/document.pdf`, endorsement URL points to it. STARS: PDF proxy (X-Api-Key, `%PDF-` check, 5 min cache), URL normalization on task creation, resolver tries proxy first and uses jsPDF only if FOMS is unreachable, shared `InvoicePdfCard` (preview and download) in `FomsEndorsementPanel` and `TaskView`. |
| Integ 2 | FOMS pushed payment status without checking validation state (controller path, DMS fallback, latest-payment check). STARS accepted any status. | FOMS gate covers pending labels (incl. `Pending for Validation`, `Unvalidated`) and a pending latest payment, plus DMS fallback. STARS webhook rejects pending states before any DB write. |
| Integ 4 / #92 | `TinId` never sent by FOMS; STARS batch webhook dropped it; archived-with-balance clients missing from the payload; stale cooldown hid new clients. | FOMS: `TinId` in DTO/payloads, archived-with-balance parity, canonical `ClientCode`. STARS: batch webhook persists `TinId`, both client webhooks clear the cooldown, failure cooldown 15 s → 10 s, `tinId` in list search. |

## Files
**FOMS (6):** `ClientsController.cs`, `IntegrationController.cs`, `StarsIntegrationContracts.cs`, `IStarsIntegrationService.cs`, `StarsIntegrationService.cs`, `StarsIntegrationQaRemediationTests.cs`.

**STARS (12 in the PR):** `FomsIntegrationController.cs`, `FomsIntegrationService.cs`, `IFomsIntegrationService.cs`, `FomsIntegrationTests.cs`, `ClientAccountsList.tsx`, `FomsEndorsementPanel.tsx`, new `InvoicePdfCard.tsx`, `TaskView.tsx`, `invoicePdfFallback.ts`, `FomsClientSyncIntegration.test.tsx`, new `InvoicePdfCard.test.tsx`, `InvoicePdfFallback.test.tsx`.

No new NuGet or npm packages.

## Verification

| Suite | Result |
| :--- | :--- |
| FOMS backend `dotnet test` | 865 pass, 2 fail. Both (`AiDuplicateScan…Security_DisguisedPdf…`, `QaDefectRemediation DEF04`) also fail on `origin/develop`. |
| FOMS frontend `npm run build` | OK. No FOMS frontend source changed. |
| STARS backend `dotnet test` | 2,243 / 2,243 pass. |
| STARS frontend vitest | 1,053 / 1,054. The failure (`DeliveryAnalyticsClickThrough`, "Clear Driver Filter") is caused by an uncommitted local edit to `OpAdmin_Dashboard.tsx` that is not in the PR; it passes with that file stashed. |
| STARS `npm run build` | OK. |

### New tests (4.1 / 4.3 / 4.4)
- FOMS: PDF generation and endpoint (valid key, 401 without credentials, 404 missing); pending-label theory; latest-payment-pending gate; DMS fallback block; client payload `TinId`, archived-with-balance and no duplicates; `SyncClientToStarsAsync` sends `TinId`.
- STARS backend (16): PDF proxy fetch, cache, non-PDF and unreachable; URL normalization x4; pending-payment rejection x5 plus acceptance after validation; batch `TinId` and cooldown; single webhook cooldown; live pull keeps `TinId` and `AssignedCoordinatorId`.
- STARS frontend: proxy-first resolver, `InvoicePdfCard`, TIN ID display/search/detail.

### Edge cases (4.5)
Missing invoice → FOMS 404, STARS falls back without raw XML. Zero-payment invoices still sync as before. Pending payment → no STARS call; one push after validation. New client with TIN → appears with `TinId`, no duplicates, coordinator preserved. Integrations 3 and 5 and Defects #91, #93, #94 suites remain green.

## Notes
- Performance: PDF built in memory with no external storage call, 5 min proxy cache (failures never cached), `AsNoTracking` client merge, cooldown invalidation on inbound webhooks.
- The two FOMS test failures and the one STARS vitest failure listed above are not caused by this work.
