# Task Duplication DMS/FOMS Isolation & Performance Report (Defect #94)

**Date:** 2026-12-11
**Branch:** `fix/defect-94-task-duplication-dms-foms-isolation` (step 1 and step 2 merged)
**Backup branch:** `backup/main-before-defect-94-task-duplication-fix`
**Plan:** `docs/archived_implementation_plans/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_PLAN.md`
**PR:** https://github.com/FourDirections-Capstone-Organization/STARS/pull/132

---

## 1. Summary

Creating a STARS task showed a false "Potential duplicate task detected" warning against active or staging DMS and FOMS tasks that the coordinator had never created. The fix stays inside STARS: the duplicate check is now scoped by creation source, record-keyed integration tasks are matched by exact key instead of text, and the scan itself is cheaper. No DMS or FOMS code, NuGet or npm package, or database migration changed.

## 2. Root Causes Resolved

| ID | Area | Resolution |
| :-- | :-- | :-- |
| RC-1 | Backend | FOMS and DMS webhooks insert unassigned staging rows (`AwaitingTask` liquidations, `PendingEndorsement` endorsements, collection follow-ups, DMS tracking rows) into `Tasks`. Task Management hides them, but `DuplicateDetectionService` did not, so first-time creation matched at ~90-100%. The check now ignores them: record-keyed sources require an active, **assigned** task and exclude `AwaitingTask`. |
| RC-2 | Backend | Regular STARS creation scanned every non-cancelled task, including completed ones and all DMS/FOMS rows. It now scans only active tasks that are not linked in `TaskDeliveryDetails`, `TaskFomsInvoiceDetails`, `TaskFomsLiquidationDetails` or `TaskFomsCollectionDetails`. |
| RC-3 | Backend | Templated titles and descriptions (`[Pre-Delivery] ...`, `[FOMS Endorsement] ...`, `[Liquidation Correction] ...`, `[Collection Follow-up] ...`) share most tokens across different records, so Jaccard similarity flagged unrelated waybills, invoices and request ids. `dms_pre_delivery`, `foms_endorsement`, `foms_liquidation` and `foms_collection` now match on the exact key (waybill first, order id only for waybill-less rows; invoice number; request id). |
| RC-4 | Frontend | `AIAssignmentView` and `OpAdmin_Dashboard` sent only `{ title, description }`. They now also send `integrationSource`, `externalReferenceKey`, `dmsOrderId` and, where a valid placeholder GUID exists, `excludeTaskId`. |
| RC-5 | Backend | `GenerateUniqueTaskTitleAsync` counted cancelled tasks and hidden staging rows, so a new integration task was renamed with a trailing " 1". They are now excluded. |
| RC-6 | Backend | `LinkTaskToEndorsement` re-pointed the detail row without removing the unassigned placeholder, leaving orphan rows in `Tasks`. It now removes a placeholder that is `NotStarted` with no comments and no assignments (same rule as `LinkTaskToLiquidation`). |

## 3. Performance

- **Record-keyed creation (DMS/FOMS):** one narrow, `AsNoTracking` key lookup instead of a tracked full-table scan plus tokenizing every row; no false positives.
- **Regular STARS creation:** `AsNoTracking` projection of `Id`, `Title`, `Description` only, SQL-side exclusion of completed, cancelled and integration rows, a static delimiter array in `TokenizeText`, and Jaccard computed with `union = a.Count + b.Count - intersection` (no `Intersect`/`Union` allocations). Display fields are loaded in one small query for the matched ids only.
- **OpAdmin duplicate modal:** matches now carry `taskNumber`, `description`, `deadline`, `priority` and `assigneeName`, so the N parallel `GET /api/Task/{id}` calls are skipped when every match is enriched (the fallback remains for any match missing those fields).

No timing benchmark was run; the gains above come from the query and allocation changes, not from measurements.

## 4. Files Changed

**Backend:** `Controllers/DuplicateController.cs`, `Controllers/FomsIntegrationController.cs`, `Models/DTOs/DuplicateCheckDTO.cs`, `Modules/TaskManagement/TaskService.cs`, `Modules/Utilities/DuplicateDetectionService.cs`, `Modules/Utilities/IDuplicateDetectionService.cs`, `Tests/Utilities/DuplicateDetectionServiceTests.cs` (new).

**Frontend:** `Pages/EmergingTechAI/AIAssignmentView.tsx` (also removes two unreachable duplicate `foms_collection` prefill blocks), `Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `test/DuplicateCheckIntegrationContext.test.tsx` (new).

**Docs:** the implementation plan (archived) and this report.

## 5. Verification

### Edge cases (backend, `DuplicateDetectionServiceTests`, 23 tests, all passing)

| # | Case | Result |
| :-- | :-- | :-- |
| 1 | Regular task vs active DMS / endorsement / liquidation / collection tasks | no duplicate |
| 2 | `AwaitingTask` liquidation staging row; title not suffixed with " 1" | no duplicate |
| 3 | Unassigned endorsement / collection / DMS staging row; `LinkTaskToEndorsement` removes the orphan placeholder (and keeps one that already has assignments) | no duplicate |
| 4 | Different waybill, invoice or request id with identical boilerplate | no duplicate |
| 5 | Same active, assigned waybill, invoice or request id | duplicate, 100% |
| 6 | Completed and cancelled tasks, regular and integration | never match |
| 7 | Regular STARS-to-STARS duplicate | match with `TaskNumber`, `Description`, `Deadline`, `Priority`, `AssigneeName` |
| 8 | Reused `DmsOrderId` with a different waybill | no duplicate; waybill-less legacy row still matches by order id |

Also covered: `foms_client` uses the text-similarity scope, `excludeTaskId` is honored, a record-keyed source with a blank key returns no duplicates, and a real active task still increments the title.

### Frontend

`DuplicateCheckIntegrationContext.test.tsx` (10 tests) is a **source-contract** test: it checks the context each entry point builds and that `fetchDuplicateDetails` returns before any per-task GET when every match is enriched. It does not run the wizard, because the existing harness cannot reach the submit step of `AIAssignmentView` and `OpAdmin_Dashboard` is a monolith. Runtime behavior of those two pages was not exercised by an automated test.

### Full regression (STARS only)

| Suite | Result |
| :-- | :-- |
| Backend `dotnet test` | 2,227 tests, 2,226 passed. `GroqTaskSuggestionServiceTests.SuggestTaskTextAsync_CacheHitPerformance_StaysWithinBudget` (50 ms budget, 129 ms under load) failed once and passes alone. Unrelated to this change. |
| Frontend `npm test` | 93 files / 1,026 tests, 1,025 passed. `OrgStructureAssignmentAndTransfers` EC-11 hit the 5 s timeout under load and passes alone (6/6). Unrelated to this change. |
| Frontend `npm run build` | passed |
| DMS tests / DMS repo | not run / not touched |

## 6. Notes

- External keys are compared trimmed and upper-cased on both sides because PostgreSQL equality is case-sensitive.
- `excludeTaskId` is sent only when it is a valid GUID, because model binding would otherwise reject the whole request and the check would be skipped silently.
- The planned step branch `step-2-verification-archive-report-and-pr` was already taken by an older, unrelated branch, so phase 2 used `step-2-defect-94-verification-archive-report-and-pr`.
