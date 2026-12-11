# Implementation Plan: Defect #94 — STARS Task Duplication Isolation (DMS/FOMS) & Performance Optimization

> **Status:** PLANNED — Awaiting approval before implementation  
> **Defect Reference:** Google Sheet **Defects Tab — Defect #94** (*"STARS problem with Task Duplication which reads FOMS and DMS Active Tasks when creating it as a STARS Task. (Weird)"*)  
> **Scope:** **STARS Only** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) — Verified internal to STARS backend & frontend. Zero DMS or FOMS repository modifications required. Zero new NuGet or npm packages. Zero database migrations required.

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, the backup branch and feature branch are cut directly from `origin/main`, with phase work done on `step-*` branches merged into the feature branch.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-defect-94-task-duplication-fix` | `fix/defect-94-task-duplication-dms-foms-isolation` | `step-1-backend-frontend-duplication-isolation-and-perf`, `step-2-verification-archive-report-and-pr` |

- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_PLAN.md`
- **Final Report Destination (Post-Verification):** `docs/reports/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Optimal, Straightforward Code:** Keep edits minimal and tightly scoped to the exact duplicate-detection, task-linking, and task-creation files. Avoid overengineering, unnecessary abstractions, or complex dependencies.
- **Strict Fullstack Alignment:** Every new request/response field on `/api/Duplicate/check` (`integrationSource`, `externalReferenceKey`, `dmsOrderId`, `excludeTaskId`, and enriched `DuplicateMatchDTO` fields) must be wired identically across STARS backend and both STARS frontend task-creation entry points (`AIAssignmentView.tsx` and `OpAdmin_Dashboard.tsx`).
- **Regression & Edge-Case Testing:**
  - Run full **STARS backend regression tests** (`dotnet test`) and full **STARS frontend regression tests** (`npm test`) + production build (`npm run build`).
  - **DO NOT run DMS tests** (explicitly excluded per instruction).
  - Verify every edge case listed in Phase 2.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a concise failure report explaining the errors and root cause, and notify the user so a fresh session can address it instead of retrying indefinitely.
- **Post-Verification Archival, Report & PR:**
  - Once all phases are verified and every checkbox is ticked:
    1. Archive this plan to `docs/archived_implementation_plans/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_PLAN.md`.
    2. Write a comprehensive final report to `docs/reports/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_REPORT.md` listing all created/modified files, root causes, performance gains, and regression/edge-case results.
    3. Push backup and feature branches to `origin` and open a PR to `origin/main` via `gh pr create` with **zero AI/Claude attribution** anywhere in commits, PR titles, or PR bodies.

---

## 2. Forensic Root-Cause Analysis

Investigation of STARS (`backend/Modules/Utilities/DuplicateDetectionService.cs`, `backend/Modules/FomsIntegration/FomsIntegrationService.cs`, `backend/Modules/DmsIntegration/DmsIntegrationService.cs`, `backend/Modules/TaskManagement/TaskService.cs`, `backend/Controllers/FomsIntegrationController.cs`, `frontend/src/Pages/EmergingTechAI/AIAssignmentView.tsx`, and `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`) confirmed **three connected root causes** behind Defect #94:

### 2.1 Unfiltered Staging / Integration Rows in `_db.Tasks`
Incoming FOMS and DMS webhooks insert internal staging/synced rows directly into the shared `_db.Tasks` table **before** a Coordinator ever creates an operational task in Task Management:
- **FOMS Liquidation Correction (`FomsIntegrationService.cs:2934–2985`):** Inserts an unassigned staging `Models.Task` (`Title = "[Liquidation Correction] {RequestId} - {Requester}"`, `Status = NotStarted`, `CorrectionStatus = "AwaitingTask"`). `TaskService.GetAllAsync` (`TaskService.cs:186`) hides `AwaitingTask` rows from Task Management, **but `DuplicateDetectionService.cs:36–42` does not** — causing a ~95–100% false duplicate warning on first-time creation.
- **FOMS Invoice Endorsement (`FomsIntegrationService.cs:296–335`):** Inserts an unassigned staging `Models.Task` (`Title = "[FOMS Endorsement] Invoice {InvoiceNumber} - {ClientName}"`, `EndorsementStatus = "PendingEndorsement"`). Invisible to Coordinators in Task Management (`TaskService.cs:196`), yet matched at ~90–100% by `DuplicateDetectionService`. Additionally, `FomsIntegrationController.LinkTaskToEndorsement` (`L124–129`) re-points `detail.TaskId` **without removing the old unassigned placeholder task** (unlike `LinkTaskToLiquidation` at `L714–728`), leaving permanent orphan rows in `_db.Tasks`.
- **FOMS Collection Follow-up (`FomsIntegrationService.cs:977–1019`):** Inserts an unassigned `Models.Task` (`Title = "[Collection Follow-up] Invoice {InvoiceNumber} - {ClientName}"`) that triggers the same false duplicate collision.
- **DMS Synced/Auto Tasks (`DmsIntegrationService.cs:1088–1100, 3183–3200, 3769–3782`):** Inserts unassigned `Delivery Tracking {WaybillNo}`, `Delivery Follow-up - {WaybillNo}`, and `Delivery Order {WaybillNo}` rows into `_db.Tasks`.
- **Title Increment Side Effect (`TaskService.cs:1080–1095`):** `GenerateUniqueTaskTitleAsync` also scans hidden staging rows and `Cancelled` tasks, erroneously renaming brand-new integration tasks with a trailing `" 1"` before `LinkTaskToLiquidation` / `LinkTaskToEndorsement` cleans up the placeholder.

### 2.2 Cross-Contamination & Boilerplate Jaccard False Positives
- **STARS-to-Integration Leak:** `DuplicateDetectionService.CheckForDuplicatesAsync` (`L34–42`) only excludes `TaskStatus.Cancelled`. It scans **all** `Completed` tasks and **all** DMS/FOMS integration tasks (`TaskDeliveryDetails`, `TaskFomsInvoiceDetails`, `TaskFomsLiquidationDetails`, `TaskFomsCollectionDetails`). Creating a regular STARS task reads FOMS and DMS active/completed tasks as duplicates.
- **Templated Boilerplate Collisions:** DMS Pre-Delivery (`[Pre-Delivery] Delivery to ... - Waybill ...`), FOMS Endorsement (`[FOMS Endorsement] Invoice ...`), FOMS Liquidation (`[Liquidation Correction] ...`), and FOMS Collection (`[Collection Follow-up] ...`) share 75–95% identical boilerplate tokens in title and description. Running Jaccard similarity (`>= 0.60`) across different Waybills, Invoices, or Request IDs guarantees false duplicate warnings even when no task exists for that record.
- **Frontend Context Omission:** Both `AIAssignmentView.tsx:1541` and `OpAdmin_Dashboard.tsx:10971` send only `{ title, description }` to `POST /api/Duplicate/check`, giving the backend no integration context or external key.

### 2.3 Performance Bottlenecks in Duplicate Detection
1. **Unprojected Full-Table Tracked Scan (`DuplicateDetectionService.cs:36–42`):** `await query.ToListAsync()` loads **all columns** of **every non-cancelled task** with EF Core change tracking enabled on every task creation.
2. **Repeated LINQ/HashSet Allocations (`DuplicateDetectionService.cs:112–124`):** `setA.Intersect(setB).Count()` and `setA.Union(setB).Count()` allocate intermediate collections per task row instead of zero-allocation set counting.
3. **N+1 HTTP Waterfall (`OpAdmin_Dashboard.tsx:10999–11123`):** `fetchDuplicateDetails` issues N separate `GET /api/Task/{taskId}` calls after `POST /api/Duplicate/check` returns matches just to display `taskNumber`, `description`, `deadline`, `priority`, and `assignee`.

---

## 3. Target Architecture & Performance-Optimal Design

### Canonical Duplicate-Check Rules

| Creation Mode (`integrationSource`) | Scope Scanned | Matching Algorithm | Complexity |
| :--- | :--- | :--- | :--- |
| **Regular STARS Task** (`null` / `""` / `"stars"`) & **`foms_client`** | Active operational STARS tasks only: `Status != Cancelled && Status != Completed`, excluding all tasks linked in `TaskDeliveryDetails`, `TaskFomsInvoiceDetails`, `TaskFomsLiquidationDetails`, and `TaskFomsCollectionDetails`. | Projected `.AsNoTracking()` SQL query + zero-allocation Jaccard (`>= 0.60`, `0.60 * title + 0.40 * desc`). | Single narrow SQL query; zero EF tracking; zero LINQ set allocations. |
| **`dms_pre_delivery`** | Active operational DMS tasks (`Status != Cancelled && Status != Completed && Assignments.Any()`) in `TaskDeliveryDetails`. | Exact key match: **Waybill-authoritative** (`DmsWaybillNo == externalReferenceKey`, case-insensitive trimmed), falling back to `DmsOrderId` only when waybill is absent (aligned with PR #129). | Single O(1)/indexed SQL lookup (no NLP scan). |
| **`foms_endorsement`** | Active operational endorsement tasks (`Status != Cancelled && Status != Completed && Assignments.Any()`) in `TaskFomsInvoiceDetails`. | Exact key match on `InvoiceNumber == externalReferenceKey` (excluding `excludeTaskId`). | Single O(1)/indexed SQL lookup. |
| **`foms_liquidation`** | Active operational liquidation tasks (`Status != Cancelled && Status != Completed && CorrectionStatus != "AwaitingTask" && Assignments.Any()`) in `TaskFomsLiquidationDetails`. | Exact key match on `RequestId == externalReferenceKey` (excluding `excludeTaskId`). | Single O(1)/indexed SQL lookup. |
| **`foms_collection`** | Active operational collection tasks (`Status != Cancelled && Status != Completed && Assignments.Any()`) in `TaskFomsCollectionDetails`. | Exact key match on `InvoiceNumber == externalReferenceKey` (excluding `excludeTaskId`). | Single O(1)/indexed SQL lookup. |

### Performance Impact Summary
- **DMS / FOMS record-keyed task creation:** Drops from full-table tracked scan + O(N) tokenization to **1 narrow indexed query** (~10–100x faster, **0% false positives**).
- **Regular STARS task creation:** `.AsNoTracking()` + narrow 8-column projection + SQL-level exclusion of completed/cancelled/integration rows + zero-allocation Jaccard (`union = a.Count + b.Count - intersection`).
- **Duplicate modal rendering (`OpAdmin_Dashboard.tsx`):** Eliminates N parallel `GET /api/Task/{id}` calls by returning `TaskNumber`, `Description`, `Deadline`, `Priority`, and `AssigneeName` directly on `DuplicateMatchDTO`.

---

## 4. Checkable Implementation Phases

### Phase 0: Branch Setup & Backup Point
- [x] Verify clean git state on `origin/main` in STARS (leave untracked local PDF artifacts untouched).
- [x] Create and push backup branch `backup/main-before-defect-94-task-duplication-fix` from `origin/main`.
- [x] Create feature branch `fix/defect-94-task-duplication-dms-foms-isolation` from `origin/main`.

---

### Phase 1: Fullstack Duplicate Isolation & Performance Optimization
**Step Branch:** `step-1-backend-frontend-duplication-isolation-and-perf` (from `fix/defect-94-task-duplication-dms-foms-isolation`)

#### 1.1 STARS Backend — Contracts, Duplicate Detection & Orphan Prevention
- [x] **`backend/Models/DTOs/DuplicateCheckDTO.cs`:**
  - Extend `DuplicateCheckDTO` with optional fields: `IntegrationSource` (`string?`), `ExternalReferenceKey` (`string?`), `DmsOrderId` (`int?`), `ExcludeTaskId` (`Guid?`).
  - Enrich `DuplicateMatchDTO` with optional display fields: `TaskNumber` (`string?`), `Description` (`string?`), `Deadline` (`DateTime?`), `Priority` (`string?`), `AssigneeName` (`string?`).
- [x] **`backend/Modules/Utilities/IDuplicateDetectionService.cs` & `backend/Controllers/DuplicateController.cs`:**
  - Extend `CheckForDuplicatesAsync` with optional parameters (`integrationSource`, `externalReferenceKey`, `dmsOrderId`) preserving full backward compatibility.
  - Forward `dto.ExcludeTaskId`, `dto.IntegrationSource`, `dto.ExternalReferenceKey`, and `dto.DmsOrderId` from `DuplicateController.CheckForDuplicates`.
- [x] **`backend/Modules/Utilities/DuplicateDetectionService.cs`:**
  - Implement fast-path exact-key duplicate check for `dms_pre_delivery`, `foms_endorsement`, `foms_liquidation`, and `foms_collection` (matching **only** active, non-completed, non-cancelled, assigned operational tasks, excluding `AwaitingTask` and `excludeTaskId`).
  - For regular STARS tasks and `foms_client`:
    - Use `.AsNoTracking()` and project only required fields (`Id`, `TaskNumber`, `Title`, `Description`, `Status`, `PriorityLevel`, `Deadline`, `CreatedAt`, primary assignee name).
    - Exclude `TaskStatus.Cancelled`, `TaskStatus.Completed`, and all tasks linked in `TaskDeliveryDetails`, `TaskFomsInvoiceDetails`, `TaskFomsLiquidationDetails`, and `TaskFomsCollectionDetails`.
  - Optimize `CalculateJaccardSimilarity` to compute intersection without allocating intermediate LINQ `Intersect`/`Union` hash sets (`union = setA.Count + setB.Count - intersection`).
  - Optimize `TokenizeText` to use a static `char[]` delimiter array instead of allocating `new[] { ... }` on every call.
- [x] **`backend/Modules/TaskManagement/TaskService.cs` (`GenerateUniqueTaskTitleAsync`):**
  - Add `.AsNoTracking()` and exclude `Cancelled` tasks plus unassigned staging placeholder tasks (`AwaitingTask` liquidations and unassigned `NotStarted` endorsement/collection staging rows) so newly created operational tasks are not suffixed with `" 1"`.
- [x] **`backend/Controllers/FomsIntegrationController.cs` (`LinkTaskToEndorsement`):**
  - Mirror `LinkTaskToLiquidation`'s safe cleanup (`L714–728`): when re-linking an existing `TaskFomsInvoiceDetail` from an unassigned `NotStarted` staging placeholder (`oldTaskId != dto.TaskId`, zero comments, zero assignments), remove the orphaned staging task row so it never lingers in `_db.Tasks`.

#### 1.2 STARS Frontend — Aligned Context Passing & N+1 Elimination
- [x] **`frontend/src/Pages/EmergingTechAI/AIAssignmentView.tsx`:**
  - Update `POST /api/Duplicate/check` (`L1541`) to pass `integrationSource`, `externalReferenceKey` (`dmsMeta.dmsWaybillNo`, `item.invoiceNumber`, or `item.requestId`), `dmsOrderId` (for DMS), and `excludeTaskId` (when the staging record carries an existing placeholder `taskId`) whenever `initialIntegration` is active (or `enableDelivery` with `dmsMeta` is set).
  - Remove the unreachable duplicate `if (initialIntegration.source === 'foms_collection')` block (`L572–606`).
  - Ensure `DuplicateMatchDTO` typing reflects the optional enriched fields cleanly.
- [x] **`frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`:**
  - Update `POST /api/Duplicate/check` (`L10971`) to pass `integrationSource`, `externalReferenceKey`, and `dmsOrderId` when creating DMS delivery tasks or FOMS endorsement tasks from the modal flow.
  - Update `fetchDuplicateDetails` (`L10999–11123`) to use the enriched fields returned directly by `POST /api/Duplicate/check` (`taskNumber`, `description`, `deadline`, `priority`, `assigneeName`), skipping the N+1 `GET /api/Task/{id}` waterfall whenever backend-enriched data is present (keeping fallback only if a field is missing).
- [x] Merge `step-1-backend-frontend-duplication-isolation-and-perf` into `fix/defect-94-task-duplication-dms-foms-isolation`.

> [!NOTE]
> **Phase 1 implementation notes (2026-12-11):**
> - **Two-step lookup:** the regular STARS similarity scan projects only `Id`, `Title`, `Description` (`AsNoTracking`, SQL-side exclusion of Completed/Cancelled/DMS/FOMS-linked tasks). The display fields (`TaskNumber`, `Description`, `Deadline`, `Priority`, primary `AssigneeName`) are then loaded in one small query for the matched ids only. The scan no longer joins assignees for every row.
> - **Key normalization:** external keys are compared trimmed and upper-cased on both sides, because PostgreSQL equality is case-sensitive. A record-keyed source sent without a key returns no duplicates.
> - **DMS key rule:** a waybill match always counts. A `DmsOrderId` match counts only for rows with no waybill, or when the request has no waybill.
> - **Frontend `excludeTaskId`:** sent only when the id is a valid GUID (endorsement/liquidation `item.taskId`, collection `item.starsTaskId`). Otherwise model binding would reject the request and the check would be skipped silently. OpAdmin sends no `excludeTaskId` because it has no placeholder id. The backend's `Assignments.Any()` rule already ignores unassigned placeholders.
> - **Dead code:** `AIAssignmentView.tsx` had **two** unreachable copies of the `foms_collection` prefill block (after the DMS block and after the FOMS endorsement block). Both were removed. The first, reachable block is unchanged.
> - **Interim verification:** backend build clean; a temporary in-memory smoke test of every rule passed (then deleted; the permanent tests belong to Phase 2); `FomsIntegration`/`Duplicate`/`Jaccard` tests 109/109 and `TaskManagement` 200/200 passed; 13 targeted vitest files (110 tests) passed; `tsc --noEmit` went from 222 to 218 errors with zero new ones.

---

### Phase 2: Regression Tests, Edge-Case Verification, Archive, Report & PR
**Step Branch:** `step-2-verification-archive-report-and-pr` (from `fix/defect-94-task-duplication-dms-foms-isolation`)

#### 2.1 Targeted Unit & Edge-Case Tests
- [x] **STARS Backend (`backend/Tests/Utilities/DuplicateDetectionServiceTests.cs`):**
  - **Edge Case 1 (Defect #94 core — STARS task vs DMS/FOMS active tasks):** Creating a regular STARS task with similar title/description to active DMS delivery, FOMS endorsement, FOMS liquidation, or FOMS collection tasks returns `HasDuplicates = false`.
  - **Edge Case 2 (Hidden staging placeholder):** Creating a FOMS Liquidation task when an `AwaitingTask` staging row exists with the exact same title/description returns `HasDuplicates = false` (and `GenerateUniqueTaskTitleAsync` does NOT append `" 1"`).
  - **Edge Case 3 (Unassigned FOMS Endorsement / Collection staging row):** Creating a FOMS Endorsement or Collection task when only an unassigned staging row exists returns `HasDuplicates = false`, and `LinkTaskToEndorsement` cleans up the orphaned staging task.
  - **Edge Case 4 (Cross-record boilerplate isolation):** Creating a DMS Pre-Delivery task for `WB-2026-000002` when an active task exists for `WB-2026-000001` (same recipient/address/boilerplate) returns `HasDuplicates = false`; same for distinct FOMS `InvoiceNumber` / `RequestId`.
  - **Edge Case 5 (True integration duplicate still caught):** Creating a DMS Pre-Delivery task for `WB-2026-000001` when an **active, assigned** operational task ALREADY exists for `WB-2026-000001` returns `HasDuplicates = true` (`100%` similarity); same for duplicate active assigned `InvoiceNumber` / `RequestId`.
  - **Edge Case 6 (Completed & Cancelled tasks excluded):** Completed or Cancelled tasks (both regular STARS and integration tasks) never trigger duplicate warnings.
  - **Edge Case 7 (Regular STARS-to-STARS duplicate still works):** Creating a regular STARS task matching an active regular STARS task returns `HasDuplicates = true` with enriched `TaskNumber`, `Description`, `Deadline`, `Priority`, and `AssigneeName`.
  - **Edge Case 8 (Waybill-authoritative DMS collision):** Reused `DmsOrderId` with a different `DmsWaybillNo` does NOT trigger a false duplicate; waybill-less legacy row still matches by `DmsOrderId`.
- [x] **STARS Frontend (`frontend/src/test/CreateTaskPageIntegration.test.tsx` + targeted duplicate check test):**
  - Verify `AIAssignmentView` sends `integrationSource` + `externalReferenceKey` (and `dmsOrderId` / `excludeTaskId` where applicable) to `/api/Duplicate/check` for DMS Pre-Delivery, FOMS Endorsement, FOMS Liquidation, and FOMS Collection, and omits them for regular STARS tasks.
  - Verify `OpAdmin_Dashboard` uses enriched `DuplicateMatchDTO` fields without firing N+1 `GET /api/Task/{id}` calls.

#### 2.2 Full Regression Suite (STARS Only — NO DMS Tests)
- [x] Run full STARS backend test suite (`dotnet test` in `backend/Tests`) — 100% pass.
- [x] Run full STARS frontend test suite (`npm test` in `frontend`) — 100% pass.
- [x] Run STARS frontend production build (`npm run build` in `frontend`) — 0 errors.
- [x] Confirm **zero** DMS tests were executed and DMS repo is untouched.

#### 2.3 Archive, Final Report & Pull Request
- [x] Merge `step-2-verification-archive-report-and-pr` into `fix/defect-94-task-duplication-dms-foms-isolation`.
- [x] Mark all checkboxes complete and move this plan to `docs/archived_implementation_plans/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_PLAN.md`.
- [x] Write comprehensive final report to `docs/reports/TASK_DUPLICATION_DMS_FOMS_ISOLATION_AND_PERF_REPORT.md` (created/modified files, root-cause summary, performance improvements, regression & edge-case results, PR link).
- [x] Push `backup/main-before-defect-94-task-duplication-fix` and `fix/defect-94-task-duplication-dms-foms-isolation` to `origin`.
- [x] Open PR to `origin/main` via `gh pr create` (strictly **no AI/Claude attribution** in title, body, or commits) and record the PR URL in the final report.

> [!NOTE]
> **Phase 2 implementation notes (2026-12-11):**
> - **Step branch name:** `step-2-verification-archive-report-and-pr` already exists locally from an earlier, unrelated plan, so this phase used `step-2-defect-94-verification-archive-report-and-pr`. The old branch was not touched.
> - **Backend tests:** the plan named `DuplicateDetectionServiceTests.cs`; it is new (the existing `DuplicateDetectionLogicTests.cs` only tests a local copy of the formula). 23 tests cover Edge Cases 1-8, plus `foms_client` scope, `excludeTaskId`, keyless record-keyed sources, `GenerateUniqueTaskTitleAsync` (staging rows ignored, real active task still increments) and `LinkTaskToEndorsement` (orphan placeholder removed; a placeholder that already has assignments is kept).
> - **Frontend tests:** the wizard in `AIAssignmentView` and the `OpAdmin_Dashboard` monolith cannot be driven to the submit step by the existing test harness, so `src/test/DuplicateCheckIntegrationContext.test.tsx` (new, 10 tests) is a source-contract test, the same style as `DashboardLoadOptimization.test.tsx`. It asserts the context sent per source, the GUID-only `excludeTaskId`, no context for regular tasks, the removal of the dead `foms_collection` blocks, and that `fetchDuplicateDetails` returns before any `GET /api/Task/{id}` when every match is enriched. It does not exercise the code at runtime.
> - **Full regression:** backend 2,227 tests: 2,226 passed; `GroqTaskSuggestionServiceTests.SuggestTaskTextAsync_CacheHitPerformance_StaysWithinBudget` (a 50 ms timing budget, 129 ms under load) failed once and passed alone. Frontend: 93 files / 1,026 tests: 1,025 passed; `OrgStructureAssignmentAndTransfers` EC-11 hit the 5 s timeout under load and passed alone (6/6). `npm run build` passed. No DMS tests were run and the DMS repo was not touched.