# STARS ↔ FOMS QA Dec 21: Defects #97, #98, #100, #102 Fix & Performance Report

**Pull requests:** STARS (this PR, `fix/stars-foms-qa-dec21-defects-97-98-100-102-and-perf` → `main`) · FOMS [#41](https://github.com/crystalyjoyce/FOMS-System-Repository/pull/41) (`fix/foms-stars-qa-dec21-integ-2-3-4-and-perf` → `develop`)
**Backup branches (pushed):** `backup/main-before-stars-foms-qa-dec21-fix` (STARS, from `12661f1`), `backup/develop-before-foms-stars-qa-dec21-fix` (FOMS, from `762ac7c0`)
**Plan:** [`docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_PLAN.md`](../archived_implementation_plans/STARS_FOMS_QA_DEC21_DEFECTS_97_98_100_102_PLAN.md)
**Scope:** Integration 1 (STARS #97), Integration 2 (FOMS QA + STARS #98), Integration 3 (FOMS QA + STARS #102), Integration 4 (FOMS QA + STARS #100). Integration 5 had no functional change; its tests were re-run as a regression check.

## Root causes and fixes
| Integ / Defect | Issue | Root cause | Fix |
|---|---|---|---|
| 1 / #97 | PDF Preview / Download buttons overlap the `30-DAY PAYMENT DUE` column in Task Details | `InvoicePdfCard` was rendered inside the narrow `INVOICE NUMBER` stat cell | PDF card is its own `Invoice Document (PDF)` grid item before `Signed Receiving Copy`; stat cells and grid items get `min-width: 0` (stat cells also `overflow-wrap: anywhere`) |
| 1 / #97 | Buttons crowd `BILLING & DUE DATE` in the endorsement tables | `INVOICE VALUE` column had no minimum width; buttons could wrap mid-label | `foms-invoice-value-col` (`min-width: 190px`), wrapping button row (`gap` / `margin-top: 6px`), `white-space: nowrap` buttons |
| 1 / #97 | Sign-off and Retry All showed success on failure; Pending vs Active depended on `localStorage` | `handleSubmitSignedCopy` swallowed errors; `handleRetryAllFailed` marked every row Synced; `stars_created_endorsements` overrode backend state | Error toast + modal stays open on failure, saved backend state applied on success; only resent ids marked Synced; `localStorage` removed and the backend returns `isStarsTaskCreated` |
| 2 (FOMS) | Payment Summary had one combined `Aging & Due Indicator` pill | `MapPayment` had no last-updated field; the page rendered one row | `lastUpdatedAt` (decision time → recorded date → submission time); separate **Aging Status**, **Due Date**, **Last Updated Date** rows |
| 2 / #98 | STARS Total Outstanding ₱9,574,870.23 / 440 invoices vs FOMS ₱1,230,814.04 | (a) FOMS AR feed overlaid legacy SQL AR rows; (b) STARS added task-table amounts on top of AR rows; (c) the test filter only matched `[INTEGRATION-TEST]`; (d) no snapshot reconciliation, Paid rows kept a balance | (a) FOMS feed reads only `_context.Invoices` with the `TOTAL AR` scope (legacy only when the table is empty; unvalidated DMS payments not listed); (b) totals come only from AR rows when they exist; (c) shared `IsTestMockFomsRecord` for all E2E / probe markers; (d) complete-snapshot reconcile and Paid clamp to ₱0 |
| 2 / #98 | "Remove all test data" | Test rows were stored in the five FOMS mirror tables | Feed ingest skips test invoices; `PurgeTestFomsRecordsAsync` deletes test rows older than 1 h once per sync cooldown (STARS tasks are never deleted) |
| 3 / #102 | AR / collection alerts sent from FOMS never appeared in STARS | (a) Live AR pull overwrote the staged alert's overdue status; (b) completed / cancelled tasks shadowed new alerts; (c) FOMS skipped manual re-push when already Synced; (d) frontend fell back to `/api/Task` on an empty list and hid errors | (a) `InvoiceStatus = "CollectionAlert"` marker kept while the balance is open; (b) only active tasks shadow, completed ones never hide an explicit alert, linking consumes the marker; (c) `forceResend: true` on manual push; (d) an empty success response is final, HTTP errors show a banner with Retry |
| 4 / #100 | FOMS 169 (166 Active + 3 Inactive) vs STARS 187 all Active | (a) FOMS dropped archived zero-balance clients; (b) STARS kept test / stale / duplicate client rows | (a) FOMS sends every non-test client, archived / deactivated / suspended as Inactive; (b) STARS removes every row missing from a complete FOMS list (batch webhook and live pull) |

## Files
**FOMS backend:** `FOMS.Api/Controllers/PaymentsController.cs`, `FOMS.Api/Controllers/IntegrationController.cs`, `FOMS.Application/Interfaces/IStarsIntegrationService.cs`, `FOMS.Infrastructure/Services/StarsIntegrationService.cs`.
**FOMS frontend:** `src/pages/Payments.tsx`, `src/types/entities.ts`.
**STARS backend:** `backend/Modules/FomsIntegration/FomsIntegrationService.cs`, `backend/Controllers/FomsIntegrationController.cs`.
**STARS frontend:** `FomsEndorsementPanel.tsx`, `FomsGraphRoutingPanel.tsx`, `InvoicePdfCard.tsx`, `FomsFinancialMetricsView.css`, `FomsFinancialMetrics/types.ts`, `TaskView/TaskView.tsx`, `TaskView/TaskView.css`.
**Tests (new):** FOMS `StarsQaDec21Phase4Tests.cs` (11 cases), `paymentSummaryAgingDueLastUpdated.test.tsx` (2); STARS `FomsQaDec21Phase2Tests.cs` (25), `FomsQaDec21Phase3Tests.cs` (3), `FomsTestDataCleanupTests.cs` (3), `FomsQaDec21Phase4Tests.cs` (6), `FomsQaDec21Phase3.test.tsx` (11).
**Tests (updated to the new contracts):** FOMS `StarsIntegrationTests.cs`, `StarsIntegrationQaRemediationTests.cs` (archived clients now Inactive, archived invoices with a balance are receivables); STARS `FomsIntegrationTests.cs`, `FomsQaDec19Phase3Tests.cs` (`INV-2026-LIVE-*` is now test data), `FomsFinancialMetricsView.test.tsx` (no `/api/Task` fallback on an empty alert list).

No new packages, no schema migrations.

## Verification
- **FOMS backend** `dotnet build` 0 errors; `dotnet test`: **922 passed, 0 failed** (911 before + 11 new).
- **FOMS frontend** `npm run build` OK; ESLint clean on touched files; new test 2/2. The full vitest run has 46 failures in 18 files; the same 46 fail on a clean `origin/develop` checkout (29 in the 8 known pre-existing files, 17 in 10 others), so none come from this branch.
- **STARS backend** `dotnet build` 0 errors; `dotnet test --filter "FullyQualifiedName!~Dms"`: **2,205 passed, 0 failed**. DMS unit tests were not run, as instructed.
- **STARS frontend** `npm run build` OK; full vitest: **102 files / 1,095 tests passed, 0 failed**. `tsc --noEmit` has 214 pre-existing errors with and without the change, none in touched files.

Regression (all green in the runs above): Integration 1 PDF proxy and proof upload (#95 / #97), Integration 2 pending-payment gate, Integration 3 completed routes (#99), Integration 4 Account Handler and TIN ID (#92 / #100), Integration 5 remarks and receipt upload (#101).

## Edge cases covered
| Edge case | Test |
|---|---|
| Partial AR pull (count mismatch), HTTP error, empty or malformed client pull never deletes STARS rows | STARS `ArSync_IncompleteSnapshot_DeletesNothing`, `ArSync_HttpError_DeletesNothing`, `ClientPull_PartialMalformedFailedOrEmpty_NeverDeletesStarsClients` (4 cases), `BatchClientSync_WithMalformedRow_UpsertsButDeletesNothing` |
| Paid invoice with a staged `CollectionAlert` clears the alert and sets the balance to ₱0, even if FOMS still reports a leftover balance | STARS `OverdueAlert_ClearedWhenFomsReportsInvoicePaid`, `StagedAlert_FomsReportsPaidWithLeftoverBalance_ClampsToZero_AndClearsAlert` |
| Pending-validation payment never reaches STARS (Integ 2) | FOMS `ArFeed_LiveMode_IgnoresLegacyRows_AndUnvalidatedDmsPayments_CountMatchesItems`, `SendOverdueAlertAsync_ForceResend_StillBlocksDisputed_FR034_AndPendingValidation` |
| Disputed invoices stay gated by FR-034, even on a forced manual push (Integ 3) | FOMS `SendOverdueAlertAsync_ForceResend_StillBlocksDisputed_FR034_AndPendingValidation`, existing `SendOverdueAlertAsync_ExcludesDisputedInvoices_FR034` |
| New FOMS client syncs immediately as Active; archived / suspended / deactivated clients sync as Inactive (Integ 4) | FOMS `SyncClientToStarsAsync_NewActiveClientSyncsActive_SuspendedClientSyncsInactive`, `GetClientSyncPayloadsAsync_SendsEveryRealClient_InactiveRules_AndSkipsTestMarkers`; STARS `ClientPull_CompleteList_MatchesFoms169_166Active_3Inactive_AndDropsStaleTestDuplicateRows`, `BatchClientSync_169Clients_MatchesFomsCounts_AndDropsTestAndRedundantRows` |
| Alert survives a live AR pull and a prior completed task; an active task still shadows it; a handled alert does not come back | STARS `OverdueAlert_SurvivesLiveArPull_AndShowsDespitePriorCompletedTask`, `CollectionAlerts_ActiveTaskShadowsPendingRow_AndLinkConsumesAlertMarker` |
| Automatic overdue dispatch stays idempotent; manual push re-posts with the same correlation id | FOMS `SendOverdueAlertAsync_DefaultSkipsAlreadySyncedAlert_WithoutPosting`, `SendOverdueAlertAsync_ForceResend_PostsAlertEvenWhenSynced_KeepingCorrelationId`, `TriggerOverdueAlert_ManualPush_AlwaysForcesResend` |

## Performance
- FOMS AR feed: one `AsNoTracking` invoice query; the legacy AR table is no longer read in live mode.
- STARS dashboard: when AR rows exist, the task tables are not queried for totals (only Coordinators need them to find managed clients), so the double count and those queries are both gone.
- AR and client reconciliation are single `Dictionary` / `HashSet` passes (`O(N + M)`), no N+1 queries, no extra HTTP calls.
- Test-data purge uses a SQL prefilter and runs at most once per sync cooldown.

## Notes for QA
- FOMS `TOTAL AR` also counts Draft and Disputed invoices that carry a balance. STARS deliberately never receives those (FR-034), so STARS Total Outstanding can be lower than FOMS `TOTAL AR` by exactly those amounts.
- The test-data purge runs in the deployed app (the live DB is reachable only from there) on the first dashboard load after deploy; rows younger than 1 h are left until the next cooldown so a running E2E suite is not broken.
