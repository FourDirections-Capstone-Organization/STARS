# Report: Production Logistics Task Seeding — Batch 2 (400 New Tasks)

> **Branch:** `feature/task-production-seed-batch-2-400` (from `origin/main` @ `b37c07d`)
> **Backup branch:** `backup/main-before-task-seed-batch-2-400` (at `b37c07d`, pushed to `origin`)
> **Plan:** `docs/archived_implementation_plans/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_PLAN.md`
> **Builds on:** `docs/reports/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md` (Batch 1, 300 tasks)

## 1. Summary

Batch 2 added **400** realistic Philippine logistics tasks on top of the **300** from Batch 1, bringing seeded tasks to **700**. It reused the existing one-time tool `scripts/StarsTaskDataTool/` with `--seed-only --count 400 --seed 20261205`. No tool code needed changes: the tool already preloads every existing title and task number, so new tasks cannot collide with Batch 1. Only the verification SQL label and new tests were changed.

## 2. Files created / modified

| File | Change |
|---|---|
| `scripts/verify_task_cleanup_and_seed.sql` | Check `3a` relabelled to "Seeded tasks, all batches (expect 700 after Batch 2 = 300 + 400)" |
| `backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs` | +3 Batch-2 tests; the test class's `InMemoryDatabaseRoot` is now static |
| `docs/archived_implementation_plans/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_PLAN.md` | Archived completed plan |
| `docs/reports/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_REPORT.md` | This report |

**Frontend files changed: 0. Web API changes: 0** (no controllers, services, modules or `Program.cs`).

## 3. Test results

- Baseline before changes: **1424 passed, 0 failed**.
- Full backend suite after changes: `dotnet test backend/Tests/Backend.Tests.csproj` → **1427 passed, 0 failed, 0 skipped** (about 19 s). That is the baseline plus 3 new tests, so no regressions.
- New Batch-2 tests:
  - `SeedBatch2_Adds400OnTopOf300_PreservingBatch1_WithNoCollisionsAndNoNewUsers`: the 300 originals are unchanged, 700 unique titles and task numbers, 0 new users/departments/teams, 0 orphans, and the upload folder matches the DB-referenced files.
  - `SeedBatch2_NewTasks_SatisfyEveryStarsRule`: exact 160/72/32/56/48/20/12 status mix, assignment scopes, dates, attachments with valid magic bytes, 2–5 message threads, and recommendations in all 4 categories.
  - `SeedBatch2_400IncrementalTasks_CompleteWithinPerformanceBudget`: inside the 6000 ms budget in the in-memory test environment.

## 4. Live execution (Azure `stars-server`, PostgreSQL 14)

The database is VNet-only, so the tool ran inside the `STARS` App Service (via `az webapp create-remote-connection` and SSH) with `--uploads-dir /home/site/wwwroot/uploads`.

**Backup:** `pg_dump -Fc` from the App Service to `/home/site/backups/stars_before_task_seed_batch_2_400_20261205T004343Z.dump` (7.3 MB, checked with `pg_restore -l`). The managed backup command is refused on the Burstable `B1ms` tier. Point-in-time restore (7-day retention) is the second safety net.

**Pre-run:** 803 tasks, 300 Batch 1 seeded, 0 "Test" tasks. A dry run previewed the same numbers that were then inserted.

| Item | Count |
|---|---|
| Tasks | 400 (Tasks table 803 → 1,203) |
| Assignments | 731 (single 296 / team 60 / department 44) |
| Task attachments | 341 |
| Comments | 1,044 |
| Comment attachments | 162 |
| Recommendations | 118 (Timeliness 54 / Communication 23 / Other 22 / WorkQuality 19) |
| Audit logs | 1,575 |
| Files written | 503 |

Status mix: Completed 160, InProgress 72, InProgress pushed back 32, NotStarted 56, DonePendingReview 48, OnHold 20, Cancelled 12. Creators: 80 each across 5 Managers/Coordinators. Overdue active 30, late completions 24, completed with rework history 23. All existing accounts; none created by the tool.

**Verification** (`scripts/verify_task_cleanup_and_seed.sql`, run via `psql` inside a rolled-back transaction):
- 0 "Test" tasks; all orphan checks `2a–2j`, `2l` are 0.
- `3a` seeded tasks across both batches: **700**.
- Rule checks: 0 violations in 29 of 30 rules. The remaining rule, "Duplicate title, case-insensitive (all tasks)", reports 3 groups, all older non-seeded tasks (`Confidential Client Contract Review` ×3, one `[FOMS Endorsement]` ×2, one `[Liquidation Correction]` ×2). No seeded title is duplicated.
- Informational: `2k`/`2m`/`2n` = 397/161/2 come from earlier app-side deletes and Batch 1 cleanup, not from seeded tasks. Three users created in the last 24 h were created about 20 h before the run, so they are not from the tool.

## 5. Performance

- Elapsed live execution: **36,519 ms**, well above the plan's `< 6 s` estimate. That estimate came from the in-memory benchmark. The live run is bound by the Burstable `B1ms` database and by file writes to the App Service's network-mounted `/home` share. Batch 1 took 17,390 ms for 300 tasks on the same setup. The site stayed up (`/api/health` returned 200 before and after).

## 6. Notes

- Cleanup: `/home/site/tools` was removed from the App Service. Backup dumps remain in `/home/site/backups/`. The SSH tunnel was closed.
- Left untracked and **not** committed, as unrelated: `docs/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_PLAN.md` and `frontend/STARS_Delivery_Summary_Report_2026-12-04.pdf`.
- Re-running `--execute --seed-only` would add another batch; the tool is intended for one-time runs.
