# CI Failure Issues & Notifications "Task Assignments" Filter Fix Report

**Date:** December 8, 2026
**Branch:** `main` (pushed directly)
**Related Issues:**
- `#106`: `CI Failure: frontend on fix/ui-frontend-defects` (Run `48005815758`)
- `#110`, `#111`: `CI Failure: frontend on feature/ai-task-suggestion-fix-and-perf` (Runs `48011802452`, `48011828721`)
- Notifications tab: clicking **Task Assignments** listed Announcements

---

## 1. CI Failure Issues (#106, #110, #111)

### Root cause of the test failures
All three issues come from the same failing test:
`src/test/QaV4Phase4Defects.test.tsx > 4.2 FomsFinancialMetricsView reads payments total and totalPages`
(`Unable to find an element with the text: /Showing 1 to 20 of 45 payments/`).

Commit `cf5e3f5` (`fix(ui): unify pagination across Top Clients, Recent Invoices, and Payments subtabs`) changed the Payments page size to 8, but the test still expected 20. Commit `4dad9ea` updated the test on `main`. The branches behind #106 (`fix/ui-frontend-defects`) and #110/#111 (`feature/ai-task-suggestion-fix-and-perf`) were pushed before they had that commit, so their push runs failed. Both branches are now merged into `main`, and CI on `main` passes (run `48012056269`).

#110 and #111 were closed automatically when CI passed again. #106 stays open only because its branch has not had a passing run since. The fix is already on `main`, so #106 is closed manually and points to `4dad9ea`.

### Workflow defects found while investigating
| # | Defect | Effect | Fix |
|---|---|---|---|
| 1 | `cleanup-ci-issues.yml` passed every matching issue number to one `gh issue close "$NUM"` call | Run `48012056963` failed with `invalid issue format: "110\n111"` | Loop over the numbers, one `close` per issue |
| 2 | `ci.yml` and `cleanup-ci-issues.yml` picked issues with `gh issue list --search`, which is a fuzzy full-text match | A pass on `main` also closes issues for other branches with "main" in the name (the `main` search returns #108, `backup/main-before-…`) | Keep `--search`, then keep only exact title matches: `--jq '.[] \| select(.title == env.TITLE) \| .number'` |
| 3 | Two pushes in a row on one branch ran CI at the same time, and both runs saw no existing issue | Duplicate issues #110 and #111 for the same branch | `concurrency` group per event + branch with `cancel-in-progress: true`. A cancelled run does not trigger the `if: failure()` issue step. |

---

## 2. Notifications Tab: "Task Assignments" Shows Announcements

### Root cause
Announcements written by older code were stored as `TaskAssigned` (type `0`) with no related task. Migration `20261208051149_AddNotificationCategoryIndexes` converts those rows to `Announcement` (type `10`) and adds two feed indexes.

The migration never applied:
1. On startup, `DatabaseStartupDdl` runs **before** `MigrateAsync` and already creates `IX_Notifications_RecipientId_CreatedAt` (`CREATE INDEX IF NOT EXISTS`).
2. The migration created the same index with a plain `CREATE INDEX`, which fails with "relation already exists".
3. That error rolls back the whole migration, including the conversion of old announcement rows. `Program.cs` only logs it as `[STARTUP MIGRATION WARNING]`.

The old announcement rows therefore remained `TaskAssigned`. When the user selects **Task Assignments**, the server filters by type (`TaskAssigned`, `TemplateTaskUnassigned`) and returns them. The frontend then classifies them by title (`Announcement: …`, `[URGENT] …`, `[IMPORTANT] …`), so they show up as Announcements in the Task Assignments list.

### Fix
In [20261208051149_AddNotificationCategoryIndexes.cs](../../backend/Migrations/20261208051149_AddNotificationCategoryIndexes.cs), both indexes are now created with `CREATE INDEX IF NOT EXISTS`. On the next startup the migration applies, converts the old announcement rows to type `Announcement`, and records itself in `__EFMigrationsHistory`. After that, Task Assignments lists only task assignments and the Announcements filter and count include the old rows. No frontend change was needed: the frontend filter and classification were already correct.

The migration was never recorded as applied on the affected database, so editing it is safe. On a database where it did apply, it will not run again, and nothing there needs fixing.

---

## 3. Files Changed
- `.github/workflows/ci.yml`: `concurrency` group; exact-title match when closing issues (backend, frontend, docker)
- `.github/workflows/cleanup-ci-issues.yml`: loop over issue numbers; exact-title match
- `backend/Migrations/20261208051149_AddNotificationCategoryIndexes.cs`: idempotent index creation

---

## 4. Verification
- **Exact-title filter:** run with `gh` against the live repo. The `frontend on main` search returns #107, #101, #93, #74 and drops #108 (`backup/main-…`). The `fix/ui-frontend-defects` search returns only #106.
- **Backend build:** succeeded, no errors.
- **Backend notification tests:** `dotnet test --filter Notification`: **99/99 passed**.
- **Full backend suite:** 1989/1990 passed on the first run. The one failure, `Perf_SafeFormulaParser_1000CustomFormulaEvaluations_AreMemoizedAndFast`, is a timing test unrelated to this change; it **passes when rerun alone**.
- **Frontend:** no code changed. `main` CI is green on `f1d139a`.
