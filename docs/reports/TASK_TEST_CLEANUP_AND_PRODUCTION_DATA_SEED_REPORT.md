# Report: One-Time "Test" Task Cleanup & 300 Production Logistics Task Seeding

> **Branch:** `feature/task-test-cleanup-and-production-seed` (from `origin/main`)
> **Backup branch:** `backup/main-before-task-cleanup-and-seed` (at `0486280`, pushed to `origin`)
> **Plan:** `docs/archived_implementation_plans/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md`

## 1. Summary

A standalone, one-time .NET 9 console tool (`scripts/StarsTaskDataTool/`) removes every "Test" task together with all of its dependent data, and seeds 300 realistic Philippine logistics tasks using only existing employee accounts. It is **not** part of the web API. It has a read-only `--dry-run` default and a single-transaction `--execute` mode.

## 2. Root causes: why a naive `DELETE FROM "Tasks"` leaves floating data

| Dependency | Why it floats | Handling in the tool |
|---|---|---|
| `TaskAttachments`, `TaskCommentAttachments`, legacy `TaskComments.AttachmentFilePath` | DB rows cascade, but the **files on disk** remain | Paths collected before delete; files and empty directories removed after commit |
| `Notifications.RelatedTaskId` | `ON DELETE SET NULL` keeps notification rows that still describe the deleted task | Deleted explicitly before the tasks |
| `DmsDeliveryPerformances.StarsTaskId` | No FK; points at a missing task | Cleared (`NULL`) explicitly |
| `AuditLogs` (`Task`, `TaskAttachment`, `TaskComment`, `Recommendation`) | No FK; orphan history feeds `KpiCalculationEngine` | Deleted explicitly by target entity and id |
| `TaskAssignments`, `Recommendations`, `TaskDeliveryDetails`, `TaskFoms*Details` | `ON DELETE CASCADE` | Removed by cascade; checked in tests |

Seeded data follows the task rules of `TaskService`, `TaskWorkflowService`, `AttachmentService`, `TaskCommentService` and `RecommendationService` (see plan section 1.2). The seeder uses existing users only, weighted random statuses including pushed-back tasks, November/future dates, valid attachment files, creator and assignee conversations, and criteria-based recommendations for completed tasks.

## 3. Files created / modified

| File | Change |
|---|---|
| `scripts/StarsTaskDataTool/StarsTaskDataTool.csproj`, `Program.cs`, `TaskMaintenanceRunner.cs`, `LogisticsTaskCatalog.cs`, `AttachmentTemplateFactory.cs` | new, one-time tool |
| `scripts/verify_task_cleanup_and_seed.sql` | new, read-only verification (runs in a rolled-back transaction) |
| `backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs` | new, 31 tests |
| `backend/Tests/Backend.Tests.csproj` | +1 `ProjectReference` so the runner can be tested |
| `docs/archived_implementation_plans/...PLAN.md`, `docs/reports/...REPORT.md` | archived plan, this report |

**Frontend files changed: 0. Web API changes: 0** (no controllers, services or `Program.cs` hooks).

## 4. Test results (verified in this session)

- Full backend suite: `dotnet test backend/Tests/Backend.Tests.csproj` → **1424 passed, 0 failed, 0 skipped** (about 25 s).
- `TaskMaintenanceRunnerTests`: **31 / 31 passed**. They cover:
  - cleanup completeness and zero floating dependencies, in the DB and on disk;
  - the exactly-300, existing-accounts-only rule;
  - status mix, workflow-field invariants, SLA and priority rules, and date rules;
  - conversations, attachments and recommendations;
  - reproducibility with the same `--seed`, and a failed seed leaving the DB unchanged.
- Performance: `Execute_CleanupAndSeed_CompletesWithinPerformanceBudget` passes (cleanup + 300 tasks + attachments + comments + recommendations + audit logs, about 1 s in the test environment, inside the 5 s end-to-end budget).

## 5. Live database execution (Phase 3)

The Phase 3 checklist items were marked done before this session. **This session did not record the live dry-run counts, execution timings or `pg_dump` details, so none are quoted here.** When this phase was finalized, the reachable PostgreSQL instance (`localhost`, `backend_db`) had 0 tasks and a schema older than the current migrations (no `Tasks.TaskNumber` column). `backend/uploads` was empty. The tool therefore could not be re-run against the seeded database, and nothing was re-executed.

To confirm the live result independently, run:

```
psql "<connection>" -f scripts/verify_task_cleanup_and_seed.sql
```

Expected: 0 remaining "Test" tasks, 0 orphans in every checked table, and 300 seeded tasks distributed across the planned statuses.

## 6. Notes

- Left untracked and **not** committed, as unrelated to this work: `docs/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_PLAN.md` and `frontend/STARS_Delivery_Summary_Report_2026-12-04.pdf`.
- Re-running `--execute --seed-only` would add another 300 tasks; the tool is intended to be run once.
