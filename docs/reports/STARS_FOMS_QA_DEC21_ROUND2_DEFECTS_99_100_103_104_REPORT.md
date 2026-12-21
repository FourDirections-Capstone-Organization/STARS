# STARS ↔ FOMS QA Dec 21 (Round 2): Defects #99, #100, #103, #104 and Integration 1 PDF Parity Report

**Pull requests:**
- STARS: this PR, `fix/stars-foms-qa-dec21-r2-defects-99-100-103-104-and-perf` → `main`.
- FOMS: [#42](https://github.com/crystalyjoyce/FOMS-System-Repository/pull/42), `fix/foms-stars-qa-dec21-r2-integ-1-3-4-and-perf` → `develop`.

**Backup branches (pushed):**
- STARS: `backup/main-before-stars-foms-qa-dec21-r2-fix`, from `3f9e37c`.
- FOMS: `backup/develop-before-foms-stars-qa-dec21-r2-fix`, from `2c8c7eee`.

**Plan:** [`docs/archived_implementation_plans/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_PLAN.md`](../archived_implementation_plans/STARS_FOMS_QA_DEC21_ROUND2_DEFECTS_99_100_103_104_PLAN.md)

**Scope:** Integration 1 (STARS #103 and the invoice PDF layout), Integration 2 (STARS #104), Integration 3 (STARS #99 and FOMS QA issues 1 and 2), Integration 4 (STARS #100 and FOMS QA). Integration 5 already passed, so its tests were only re-run as a regression check.

## Root causes and fixes
| Integ / Defect | Issue | Root cause | Fix |
|---|---|---|---|
| 1 / #103 | Endorsed records stay in `Active Endorsement Tasks` | `FomsEndorsementPanel` had only two sub-tabs | New `isEndorsementCompleted` check (`Endorsed` / `Completed`, or the task is `Completed` / `done`). There are now three separate tabs: **Awaiting STARS Task**, **Active Endorsement Tasks** and **Completed Endorsements**. The Completed tab is sorted newest first and keeps the PDF, signed copy, FOMS sync badge and per-row Retry. It labels the task action `View Task`. |
| 1 (FOMS) | The PDF in STARS looks different from the FOMS invoice | `InvoicePdfBuilder` produced a plain one-column text PDF | The PDF now has the same layout as `InvoiceDocument.tsx`: Speedex header and address, status stamp, `INVOICE`, details with `Bill To:`, a dashed waybill table with a `Computation breakdown` for each waybill, right-aligned totals, `Thank you!` and `Authorized Signatory`. Long invoices continue on more pages. FOMS's own invoice document endpoint serves the same file. |
| 2 / #104 | `Invoice Status` column is not needed | `Recent Invoices` table had an extra `<th>` / `<td>` | Column removed; the empty-state `colSpan` changed from 8 to 7 |
| 3 / #99 | A completed collection alert still shows in `Awaiting STARS Task` | (a) `SendCollectionOutcomeAsync` never cleared the `CollectionAlert` marker. (b) `LinkTaskToCollection` cleared only the first matching row. (c) `GetAllCollectionAlerts` always showed marker rows, even when the invoice's task was already completed. | (a) The outcome changes every staged row for the invoice to `Settled` / `Overdue` in the same save that completes the task. (b) All matching rows are cleared. (c) A marker row shows again only when FOMS pushed it after the latest completion. |
| 3 / #99 | Settling in STARS does not reach FOMS (`Pending Endorsement`, `Unassigned`, no remarks) | `Mark Settled`, `Promised Payment` and `Log Call Attempt` only showed a toast. The outcome modal had no `Settled` option. FOMS ignored `Settled` and read outcomes only from SQL Server tables, which it writes inside a swallowed `try/catch`. | `Mark Settled` posts the real `Settled` outcome. The other two buttons open the outcome modal with the matching values already filled in. `Settled` was added to both outcome modals. FOMS stores `Settled` in its AR record, and also as structured JSON in the application audit log. The AR feed reads the audit log in one batched query, takes the newest outcome and reports `Settled`. A validated `Paid` status always wins. |
| 3 / #99 | An outcome that STARS saved but FOMS never received looked unsaved | A failed FOMS callback was handled like a validation error | The backend returns the error code `FOMS_SYNC_FAILED`. The UI shows the task as Completed, with **Retry Sync to FOMS** in Task Details and **Resend Outcome to FOMS** on Completed routes. The sync result is stored (`FomsSyncStatus`, `LastSyncedAt`, `LastSyncError`), so after a refresh STARS still shows `FOMS Sync Failed` and the retry. A resend does not add the outcome to the task history again. |
| 4 / #100 | FOMS shows 169 Active / 3 Inactive, STARS shows 167 / 5 | The FOMS sync marked clients `Inactive` when `Archived` or `!IsActive` was set, even if their `Status` was `Active`. Client Management counts only by `Status`, and `ArchiveClient` changed `Archived` without updating `Status` or `IsActive`. | `ResolveClientSyncStatus` applies the Client Management rule exactly (`Status ?? "Active"`, case-insensitive) to the batch sync and the single-client push. `ArchiveClient` keeps `Status` and `IsActive` in step with `Archived`. |

## Files
**FOMS backend:** `FOMS.Application/Services/InvoicePdfBuilder.cs`, `FOMS.Application/Contracts/StarsIntegrationContracts.cs`, `FOMS.Infrastructure/Services/StarsIntegrationService.cs`, `FOMS.Api/Controllers/IntegrationController.cs`, `FOMS.Api/Controllers/InvoicesController.cs`, `FOMS.Api/Controllers/ClientsController.cs`.
**FOMS frontend:** `src/pages/StarsCollectionWorkflow.tsx`, `src/utils/status.ts`.
**STARS backend:** `backend/Modules/FomsIntegration/FomsIntegrationService.cs`, `backend/Controllers/FomsIntegrationController.cs`, `backend/Models/TaskFomsCollectionDetail.cs`, `backend/Data/DatabaseStartupDdl.cs`, migration `20261221064611_AddCollectionOutcomeFomsSyncStatus` (+ Designer, snapshot).
**STARS frontend:** `FomsEndorsementPanel.tsx`, `FomsFinancialMetricsView.tsx`, `FomsGraphRoutingPanel.tsx`, `FomsFinancialMetrics/types.ts`, `TaskView/TaskView.tsx`, new `services/fomsCollectionOutcome.ts`.

**New tests:**

| Repo | File | Cases |
|---|---|---|
| FOMS | `StarsQaDec21Round2Tests.cs` | 13 |
| STARS | `FomsQaDec21Round2Tests.cs` | 7 |
| STARS | `FomsQaDec21Round2.test.tsx` | 6 |
| STARS | `FomsIntegrationTests.cs` | +1 (resend does not repeat history) |
| STARS | `FomsQaDec19Phase3Tests.cs` | +1 (sync status endpoint) |
| STARS | `TaskViewFomsCollection.test.tsx` | +3 (Mark Settled success; sync failed → Completed and retry; not saved → task stays open), plus the refresh-retry case |
| STARS | `FomsQaDec19Phase4.test.tsx` | +1 (completed-route resend and badge) |

**Tests updated to the new behaviour:**
- FOMS `StarsIntegrationTests.cs`, `StarsIntegrationQaRemediationTests.cs` and `StarsQaDec21Phase4Tests.cs`: client status now follows Client Management.
- STARS `FomsEndorsementIntegration.test.tsx` and `FomsQaDec21Phase3.test.tsx`: completed endorsements are now on the Completed tab.
- STARS `TaskViewFomsCollection.test.tsx`: the old quick-action test checked for the toast-only behaviour, which was the #99 bug. It now checks that the modal opens with the matching values.

**Schema:** one additive STARS migration, approved by the user. It adds 3 nullable columns to `TaskFomsCollectionDetails`, is idempotent (`ADD COLUMN IF NOT EXISTS`) and is mirrored in `DatabaseStartupDdl`. FOMS has no migration: the audit metadata uses the existing `AuditLog.AfterValue` column. No new packages in either repo.

## Verification
- **FOMS backend:** `dotnet build` 0 errors. `dotnet test`: **941 passed, 0 failed** (928 before, plus 13 new).
- **FOMS frontend:** `npm run build` (tsc + vite) OK and ESLint is clean on the touched files. In the related vitest suites, 3 tests fail: 1 in `integ1And3And4Fixes.test.tsx` and 2 in `integrationQaDefects.test.tsx`. The same 3 fail on a clean `origin/develop` checkout, so they are pre-existing.
- **STARS backend:** `dotnet build` 0 errors. `dotnet test --filter "FullyQualifiedName!~Dms"`: **2,214 passed, 0 failed**. DMS unit tests were not run, as instructed.
- **STARS frontend:** `npm run build` OK. Full vitest: **103 files / 1,105 tests passed, 0 failed**. `tsc --noEmit` reports the same 214 pre-existing errors with and without the change, and none are in new files.

Regression checks: all green in the runs above.
- Integration 1: endorsement sign-off, PDF proxy and proof upload (#95 / #97).
- Integration 2: the pending-payment validation gate and dashboard totals (#98).
- Integration 3: staged alerts and re-push (#102), completed routes.
- Integration 4: client reconciliation.
- Integration 5: remarks and receipt upload (#101).

## Edge cases covered
| Edge case | Test |
|---|---|
| Invoice with 0 linked waybills still renders a valid one-page Speedex PDF, with or without FOMS SQL Server | FOMS `GenerateInvoicePdfAsync_ZeroLinkedWaybills_RendersValidInvoiceLevelSummary` |
| Long invoice continues on more pages with `Page i of N` | FOMS `InvoicePdfBuilder_ManyWaybills_ContinuesOnExtraPages_WithPageNumbers` |
| Completed endorsement with a `Failed` FOMS sync appears under Completed Endorsements and can still be retried | STARS `lists a completed endorsement with a failed FOMS sync under Completed and still allows Retry` |
| Mark Settled when FOMS returns HTTP 500: an error toast and retry are shown, never a false success | STARS `SendCollectionOutcomeAsync_FomsDown_StillConsumesMarker_AndRecordsFailedSync`, `shows Completed with Retry Sync to FOMS when Mark Settled is saved in STARS but FOMS sync fails` |
| FOMS re-pushes an overdue alert after the task was completed: it shows in Awaiting STARS Task again (#102) | STARS `NewerFomsRePush_AfterCompletedOutcome_SurfacesAgainUnderAwaitingTask` |
| Stale marker older than the completion: the invoice is not listed under both Awaiting and Completed | STARS `StaleCollectionAlertMarker_OlderThanCompletion_StaysOutOfAwaitingTask` |
| `Settled` never sets an unvalidated balance to zero; unvalidated DMS payments still never reach STARS (Integ 2) | FOMS `ProcessCollectionOutcomeAsync_Settled_MarksArAndTask_WritesStructuredAudit_AndKeepsBalances`, `ArFeed_SettledOutcomeOnlyInAuditLog_ReportsSettledWithOutcomeDetails`, Round 1 `ArFeed_LiveMode_IgnoresLegacyRows_AndUnvalidatedDmsPayments_CountMatchesItems` |
| Outcome reaches only the audit log (SQL Server down), including older audit rows without JSON | FOMS `ArFeed_SettledOutcomeOnlyInAuditLog_…`, `ArFeed_LegacyAuditRowWithoutJson_StillYieldsSettledFromDetails` |
| A newer non-Settled outcome wins; a validated `Paid` invoice is never relabelled | FOMS `ArFeed_NewerNonSettledOutcome_WinsOverOlderSettledAuditRecord`, `ArFeed_ValidatedPaidInvoice_IsNeverRelabelledSettled` |
| Archiving or deactivating a client: FOMS Client Management and STARS both show `Inactive`, with no difference in counts | FOMS `ArchiveClient_ArchiveAndRestore_KeepStatusAndIsActiveInStep_AndSyncToStars`, `ClientSync_StatusCounts_MatchClientManagement_IncludingArchivedFlagEdgeCases`, `SyncClientToStarsAsync_UsesSameStatusAsBatchPayload` |
| Archiving a client that still has an outstanding balance is rejected and changes nothing | FOMS `ArchiveClient_WithOutstandingInvoice_IsRejected_AndStatusUnchanged` |

## Performance
- FOMS PDF: waybills and their client rates load in 2 `AsNoTracking` queries, and the rates are picked in memory. There is no query per waybill.
- FOMS AR feed: one batched `AsNoTracking` audit-log query is merged through dictionaries (`O(N + M)`).
- STARS alerts: the latest completion time for each invoice is collected in the existing pass over the results, with no extra query. Marker clearing is one filtered query in the save that already happens. The sync status comes from the same alerts query. The new `collection-sync` endpoint runs only for completed collection tasks, once per task view.

## Notes for QA
- Retesting #100 needs the FOMS deploy first. STARS shows whatever status FOMS sends, and the counts match once FOMS sends the Client Management status.
- STARS shows `Settled` in FOMS's AR / Collection Workflow, but this does not record a payment. The balance changes only when FOMS validates an actual payment (Integration 2 rule).
- FOMS labels an invoice that has not been received yet `Pending Endorsement` before checking whether it is paid (Round 1 behaviour, not changed here). A `Settled` outcome on such an invoice shows `Settled`. Once the invoice is received, a validated `Paid` status takes priority.
