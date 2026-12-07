# Implementation Plan: One-Time Production Logistics Task Seeding — Batch 2 (400 New Tasks)

> **Status:** Completed — Archived  
> **Scope:** Backend & Database Only (**No Frontend Modifications**, **One-Time Operational Run — Not a Permanent System Feature**)  
> **Builds Upon:** [TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archived_implementation_plans/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md) & [TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/reports/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md)  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-task-seed-batch-2-400`  
> **Feature Branch:** `feature/task-production-seed-batch-2-400`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_REPORT.md`

---

## 1. Objective & Incremental Seeding Audit

Batch 1 successfully cleaned up `"Test"` tasks and populated **300** realistic Philippine logistics & transportation tasks in STARS using the standalone `scripts/StarsTaskDataTool/` utility.

This plan defines **Batch 2**: generating and inserting **400 additional realistic production tasks** (bringing total seeded tasks from **300 → 700**) while **preserving all 300 existing production tasks** and maintaining zero collisions, zero broken/floating dependencies, and full compliance with every STARS task rule.

### Architecture & Readiness Check on `scripts/StarsTaskDataTool/`
An inspection of [TaskMaintenanceRunner.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs), [LogisticsTaskCatalog.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/LogisticsTaskCatalog.cs), and [Program.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/Program.cs) confirms the existing tool is already engineered for clean, collision-free incremental seeding:

1. **Zero Collisions with the Existing 300 Tasks:**
   - `LoadReferenceDataAsync` ([TaskMaintenanceRunner.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs#L479-L516)) pre-loads **all existing `TaskNumber`s and `Title`s** from `Tasks` into `HashSet<string>` in 1 `.AsNoTracking()` query before generating new tasks.
   - Every new task title incorporates a unique operational reference (`· Ref <HUB>-<1000..9999>`) checked against `ctx.Data.Titles.Add(title)`, and every `TaskNumber` is generated via `TaskNumberGenerator.Generate(8)` and checked against `ctx.Data.TaskNumbers.Add(taskNumber)`.
2. **Safe Preservation of Existing Production Data:**
   - Running with `--seed-only --count 400` skips deletion completely and appends 400 brand-new tasks.
   - Even if a `"Test"` sweep is also run (`--execute --count 400`), `WordTestRegex` only matches tasks containing the word `"test"` / camelCase `"Test"` and never touches any of the 300 previously seeded production tasks.
3. **Minor Alignment Needed:**
   - [verify_task_cleanup_and_seed.sql](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/verify_task_cleanup_and_seed.sql#L104) currently labels check `3a` as `Seeded tasks (expect 300)`. This label should be updated so it accurately reflects multi-batch verification (expecting `700` total seeded tasks after Batch 2, or `+400` over pre-run baseline).
   - Add an incremental **300 + 400 = 700** test + performance benchmark in [TaskMaintenanceRunnerTests.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs) to prove zero collisions, preservation of Batch 1, rule compliance, and sub-budget performance at 400-task scale before touching the live database.

---

## 2. Rules & Distribution for the 400 New Tasks (1:1 Alignment with Batch 1)

All 400 new tasks follow the exact same STARS domain rules verified in Batch 1:

1. **Existing Employee Accounts Only (`0` New Users Created):**
   - `CreatedById`: Only existing active, non-archived, non-deactivated `UserRole.Manager` and `UserRole.Coordinator` accounts (`TaskService.cs:38`).
   - `TaskAssignments.AssignedUserId`:
     - `SingleEmployee` (~70% / ~280 tasks): Exactly 1 active `Dispatcher`, `Encoder`, `Courier`, or `Accountant` (`TaskService.cs:746-748`).
     - `Team` (~20% / ~80 tasks): Active `Team` + all active `TeamMembers` (or multi-member same-department fallback).
     - `Department` (~10% / ~40 tasks): All active users in one of the 3 canonical STARS departments (`Coordinator & Customer Service Team`, `Dispatch Team`, `Forwarding Team`).
   - Unique `(TaskId, AssignedUserId)` guaranteed per task.
2. **Weighted Randomized Status Distribution (400 Tasks, Shuffled Across Accounts & Departments):**
   - **`Completed` (~40% / ~160 tasks):** `IsApproved = true`, `PushBackComment = null`, `ReviewRemarks` populated, `CompletionPercentage = 100`, ~82% on-time / ~18% slightly late, plus `AuditLogs` (`Create` + `StatusChange` → `Completed`, ~10% rework history for `KpiCalculationEngine`).
   - **`InProgress` — Active (~18% / ~72 tasks):** `CompletionPercentage` `20–85%`, `ProgressNotes` populated, `UpdatedAt > CreatedAt`.
   - **`InProgress` — Pushed Back / Rework (~8% / ~32 tasks):** `IsApproved = false`, `PushBackComment` + `ReviewRemarks` populated, `CompletionPercentage` `40–80%`, plus `DonePendingReview → InProgress` rework `AuditLogs` entry.
   - **`NotStarted` / To Do (~14% / ~56 tasks):** `CompletionPercentage = 0`, `UpdatedAt = null`.
   - **`DonePendingReview` / Pending Review (~12% / ~48 tasks):** `CompletionPercentage = 100`, `ProgressNotes` populated, `IsApproved = null`.
   - **`OnHold` (~5% / ~20 tasks):** `PreviousStatus` in `{ NotStarted, InProgress }`, realistic `HoldReason`, `HeldAt` set, `CompletionPercentage` `0–50%`.
   - **`Cancelled` (~3% / ~12 tasks):** `PreviousStatus` in `{ NotStarted, InProgress }`, realistic `CancellationReason`, `UpdatedAt` set.
3. **Date Randomization (November of Current Year + Future Dates):**
   - **`Completed`, `OnHold`, `Cancelled`, and Overdue/Due Tasks (~12% of active):** Anchored to randomized dates within **November of the current year** (`Nov 1 – Nov 30`).
   - **Upcoming `NotStarted`, `InProgress`, and `DonePendingReview` Tasks:** `Deadline` randomized into the **future** (`+1` to `+21` days from execution date; `Urgent` = `CreatedAt + 24h` with `IsSLALocked = true`).
   - Strict chronological order enforced: `Task.CreatedAt < Comment.CreatedAt <= Task.UpdatedAt <= Recommendation.CreatedAt`.
4. **Attachments, Creator ↔ Assignee Conversations & Recommendations:**
   - **`TaskAttachments`:** ~60% of the 400 tasks (~240 tasks → ~300–350 attachments) with real, lightweight, magic-byte-valid `.pdf`, `.xlsx`, `.docx`, `.png` files written to `uploads/{taskId}/` (`UploadedById = task.CreatedById`), passing `FileSignatureValidator.HasValidMagicBytes`.
   - **`TaskComments` & `TaskCommentAttachments`:** ~80–85% of tasks (~320–340 tasks → ~900–1,100 comments) with **2–5 chronological messages** simulating back-and-forth conversations between the assigned employee(s) and the task creator (`CreatedById`), ~15% with valid comment attachments in `uploads/comments/{taskId}/`.
   - **`Recommendations`:** ~75–85% of `Completed` tasks (~120–136 recommendations) across all 4 `RecommendationCategory` criteria (`Timeliness`, `WorkQuality`, `Communication`, `Other`), with `CoordinatorId = task.CreatedById`, `AssigneeId` from `TaskAssignments`, and criteria-matched `Notes`.
   - **Confidentiality & Integration Safety:** `IsConfidential = false` on all seeded tasks; no `"Test"`/`"Dummy"` strings; no `"[Pre-Delivery]"` prefix (prevents unintended DMS webhooks).
5. **Performance-Optimal Execution (`O(1)` DB Round-Trips):**
   - 4 `.AsNoTracking()` preload queries → in-memory graph construction with `AutoDetectChangesEnabled = false` → single batched `SaveChangesAsync()` inside one PostgreSQL ACID transaction → parallel disk file writes (with automatic file rollback on failure).
   - Use a fresh random seed (e.g., `--seed 20261205`) distinct from Batch 1 so the 400 new tasks have an independent, natural distribution.
   - Expected execution time: **< 6 seconds end-to-end** for all 400 tasks + ~530 assignments + ~330 attachments + ~1,000 comments + ~130 recommendations + ~600 audit logs.

---

## 3. Execution Guardrails

- **Backend / Database Only:** **No files under `frontend/` may be modified.**
- **No Permanent System Feature:** **Do NOT modify `backend/Program.cs`, `backend/Controllers/`, or `backend/Modules/`.** Reuse the existing one-time CLI tool under `scripts/StarsTaskDataTool/`.
- **Minimal & Straightforward:** Do not overengineer or refactor working Batch 1 code; only update `verify_task_cleanup_and_seed.sql` and add targeted 400-task incremental tests in `TaskMaintenanceRunnerTests.cs`.
- **Backup Before Execution:** Create both a Git backup branch (`backup/main-before-task-seed-batch-2-400`) and a PostgreSQL `pg_dump` backup before running `--execute`.
- **3-Strike Failure Stop Rule:** If any coding, build, test, or DB execution step fails **3 consecutive times**, **STOP immediately**, notify the user, and write a failure report in `docs/reports/`.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety, Branch Setup & Baseline Verification
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`) and confirm Batch 1's `scripts/StarsTaskDataTool/` is present on `origin/main` (or rebase/branch cleanly from `origin/main`).
  - ✅ `origin/main` @ `b37c07d` includes Batch 1 (`4d9b265`, merged via PR #82); all 5 tool files present. Git `http.sslBackend=openssl` (no Schannel issue).
- [x] **0.2** Create backup branch from `origin/main`: `backup/main-before-task-seed-batch-2-400` and push to `origin`.
  - ✅ Created at `b37c07d` and pushed to `origin/backup/main-before-task-seed-batch-2-400`.
- [x] **0.3** Create and checkout feature branch from `origin/main`: `feature/task-production-seed-batch-2-400`.
  - ✅ Checked out from `origin/main` @ `b37c07d`.
- [x] **0.4** Run baseline backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj`) to verify 0 pre-existing failures.
  - ✅ Passed: **1424**, Failed: **0**, Skipped: 0 (24 s).

### Phase 1 — Minimal Tool & Verification Alignment (Backend/Scripts Only)
- [x] **1.1** Update [scripts/verify_task_cleanup_and_seed.sql](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/verify_task_cleanup_and_seed.sql) check `3a` label from `(expect 300)` to a batch-agnostic total seeded count check (noting expected `700` total after Batch 2: `300 + 400`).
  - ✅ `3a` now reads `Seeded tasks, all batches (expect 700 after Batch 2 = 300 + 400)` with a note to compare against the pre-run baseline; header notes the `· Ref` suffix covers every batch.
- [x] **1.2** Verify [scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs) and [scripts/StarsTaskDataTool/LogisticsTaskCatalog.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/StarsTaskDataTool/LogisticsTaskCatalog.cs) handle `400` incremental tasks on top of `300` existing tasks without hitting title-uniqueness retry limits or memory/timeout bottlenecks (no unnecessary code changes if already clean).
  - ✅ Verified clean — **no code changes needed**:
    - Titles: 50 templates × 10 hubs × 9,000 refs (`rng.Next(1000, 10000)`) checked against a case-insensitive `HashSet` preloaded with all existing titles; 200-attempt cap is effectively unreachable at 700 titles.
    - Worst-case generated title length is **111** chars (< the 150 truncation cap), so the ` · Ref <HUB>-<NNNN>` suffix used by the verification view is never cut off.
    - TaskNumbers: 8 chars over a 32-symbol alphabet (32⁸ space), deduped against all existing numbers.
    - `--seed-only` path in `ExecuteAsync` skips `CollectFootprintAsync`/`DeleteTasksAsync` entirely: insert-only, one transaction, file rollback on failure. `--count` allows up to 5000.
    - November window resolves to Nov 2026 when run in December 2026 (`SeedContext`).
    - `dotnet build scripts/StarsTaskDataTool`: 0 warnings, 0 errors.

### Phase 2 — Automated Incremental, Regression & Performance Tests
- [x] **2.1** Expand [backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs) with dedicated Batch-2 incremental tests:
  - **Incremental 300 + 400 = 700 test:** Seeds 300 tasks first, then runs `SeedProductionTasksAsync` with `Count = 400` and a distinct `Seed`; asserts:
    - All 300 original tasks remain intact and unmodified.
    - Exactly **400** new tasks are added (**700** total).
    - `0` duplicate `Title`s and `0` duplicate `TaskNumber`s across all 700 tasks.
    - `0` new `Users` created.
    - All 400 new tasks satisfy every STARS rule: weighted randomized statuses (including `NotStarted`, `InProgress`, pushed-back `InProgress`, `DonePendingReview`, `Completed`, `OnHold`, `Cancelled`), November/future date rules, valid `TaskAttachments` on disk with valid magic bytes, multi-turn creator ↔ assignee `TaskComments` conversations, and criteria-based `Recommendations` (`Timeliness`, `WorkQuality`, `Communication`, `Other`) for `Completed` tasks.
  - ✅ Added 3 tests in `TaskMaintenanceRunnerTests.cs` (section "Batch 2"): `SeedBatch2_Adds400OnTopOf300_PreservingBatch1_WithNoCollisionsAndNoNewUsers` (fingerprint of all 300 originals unchanged, 700 unique titles/numbers, 0 new users/departments/teams, 0 orphans, upload folder == DB-referenced files), `SeedBatch2_NewTasks_SatisfyEveryStarsRule` (exact 160/72/32/56/48/20/12 status mix, scopes, dates, attachments with valid magic bytes, 2–5 message threads, recommendations in all 4 categories), and `SeedBatch2_400IncrementalTasks_CompleteWithinPerformanceBudget` (< 6000 ms). Also made the test class's `InMemoryDatabaseRoot` static so EF reuses one service provider across the larger suite.
  - **400-task performance benchmark test:** Measures wall-clock time for seeding 400 incremental tasks + attachments + comments + recommendations + audit logs on top of 300 existing tasks and asserts it completes well within budget (`< 6s`).
- [x] **2.2** Run full backend regression test suite: `dotnet test backend/Tests/Backend.Tests.csproj` (verify 0 regressions across all backend tests).
  - ✅ Passed: **1427**, Failed: **0**, Skipped: 0 (19 s) — baseline 1424 + 3 new Batch-2 tests.

### Phase 3 — Database Backup, Dry-Run Preview & Controlled One-Time Execution (400 Tasks)
- [x] **3.1** Take a full PostgreSQL database backup (`pg_dump`) of the target database before writing Batch 2.
  - ✅ Target is Azure `stars-server` (PostgreSQL 14, VNet-only), so the tool runs inside the `STARS` App Service over `az webapp create-remote-connection` + SSH. `az postgres flexible-server backup create` is refused on the Burstable (`Standard_B1ms`) tier, so `pg_dump -Fc` (client 15.20) was run from the App Service: `/home/site/backups/stars_before_task_seed_batch_2_400_20261205T004343Z.dump` (7.3 MB, 39 tables' data, verified with `pg_restore -l`, 3.96 s). Automatic point-in-time restore (7-day retention, earliest 2026-11-28) is the second safety net.
- [x] **3.2** Run read-only dry-run preview against the target database:
  ```powershell
  dotnet run --project scripts/StarsTaskDataTool -- --dry-run --seed-only --count 400 --seed 20261205
  ```
  - Record pre-run task count (confirming ~300 existing tasks and `0` `"Test"` tasks; if any new `"Test"` tasks exist, note whether to include cleanup).
  - Inspect previewed status, department, creator, assignee, attachment, comment, and recommendation counts for the 400 new tasks.
  - ✅ Run on the App Service with `--uploads-dir /home/site/wwwroot/uploads`. Pre-run: **803** tasks total, **300** Batch 1 seeded (`· Ref`), **0** `"Test"` tasks (no cleanup needed). Accounts used: 2 Managers, 3 Coordinators, 5 Dispatchers, 9 Encoders, 2 Couriers, 2 Accountants; 3 departments × 6 employees; 2 teams. Preview: 400 tasks, 731 assignments (20 employees), 341 attachments, 1,044 comments, 162 comment attachments, 118 recommendations (Timeliness 54 / Communication 23 / Other 22 / WorkQuality 19), 1,575 audit logs. Status: Completed 160 / InProgress 72 / Pushed back 32 / NotStarted 56 / DonePendingReview 48 / OnHold 20 / Cancelled 12. Scope: Single 296 / Team 60 / Department 44. Creators: 80 each across 5 Managers/Coordinators.
- [x] **3.3** Execute Batch 2 seeding inside a single ACID transaction:
  ```powershell
  dotnet run --project scripts/StarsTaskDataTool -- --execute --seed-only --count 400 --seed 20261205
  ```
  - Record exact inserted counts and elapsed execution time (ms).
  - ✅ `=== EXECUTION COMMITTED ===` (run on the App Service with `--uploads-dir /home/site/wwwroot/uploads --yes`). Inserted exactly what the dry run previewed: **400** tasks, **731** assignments, **341** attachments, **1,044** comments, **162** comment attachments, **118** recommendations, **1,575** audit logs; **503** files written. Overdue active 30, late completions 24, completed with rework history 23. Tasks table: **803 → 1,203** (+400).
  - ⚠️ Elapsed **36,519 ms**, above the `< 6 s` estimate (which came from the in-memory benchmark). The live run is bound by the Burstable `B1ms` database and file writes to the App Service's network-mounted `/home` share; Batch 1 took 17,390 ms for 300 tasks on the same setup. The live site stayed up (`/api/health` 200 before and after).
- [x] **3.4** Run [scripts/verify_task_cleanup_and_seed.sql](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/scripts/verify_task_cleanup_and_seed.sql) against PostgreSQL and verify:
  - `0` `"Test"` tasks exist.
  - `0` orphaned/floating rows across all dependent tables (`TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`, `Recommendations`, `Notifications`, `DmsDeliveryPerformances`, `AuditLogs`, `TaskDeliveryDetails`, `TaskFoms*Details`).
  - Exactly `+400` new realistic logistics tasks added (`700` total seeded tasks) with valid statuses, November/future dates, attachments on disk, creator ↔ assignee conversations, and `Completed`-task recommendations.
  - ✅ Ran via `psql` on the App Service (script wraps everything in `BEGIN … ROLLBACK`, so it's read-only):
    - `1a` "Test" tasks: **0**.
    - `2a–2j`, `2l` orphan checks: all **0**. (Informational `2k` / `2m` / `2n` = 397 / 161 / 2 are leftovers from earlier app-side deletes and Batch 1 cleanup, not from seeded tasks.)
    - `3a` seeded tasks, all batches: **700** (300 + 400). Combined status mix: Completed 280 / InProgress 126 / Pushed back 56 / NotStarted 98 / DonePendingReview 84 / OnHold 35 / Cancelled 21. Related rows across both batches: 1,293 assignments, 584 attachments, 1,839 comments, 283 comment attachments, 216 recommendations (all 4 categories), 2,178 task audit logs.
    - `4` rule violations: **0 in 29 of 30 rules**. "Duplicate title, case-insensitive (all tasks)" = 3, but all 3 groups are older, non-seeded tasks (`Confidential Client Contract Review` ×3 from 2026-09-17, one `[FOMS Endorsement]` ×2 from 2026-11-23, one `[Liquidation Correction]` ×2 from 2026-12-03). No seeded title is duplicated.
    - `5` users created in the last 24 h = 3 (informational). All created 2026-12-04 around 04:00–04:48 UTC, about 20 h before the run, so not created by the tool. The tool used existing accounts only.
  - ✅ Cleanup: `/home/site/tools` removed from the App Service. Backup dumps kept in `/home/site/backups/`. SSH tunnel closed.

### Phase 4 — Finalization, Archival, Reporting & Pull Request
- [x] **4.1** Mark all completed checklist items in this plan as `[x]`.
  - ✅ All Phase 0–4 items checked.
- [x] **4.2** Archive this completed plan to `docs/archived_implementation_plans/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_PLAN.md`.
  - ✅ Moved from `docs/` to the archive folder.
- [x] **4.3** Write comprehensive final report at `docs/reports/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_REPORT.md` documenting:
  - Files created/modified (confirming `0` frontend changes and `0` permanent web API changes).
  - Batch 2 seeding breakdown (400 new tasks → 700 total, status/priority/department/account/attachment/comment/recommendation counts).
  - Regression test results, incremental 300+400 test results, and performance metrics.
- [x] **4.4** Commit all changes cleanly on `feature/task-production-seed-batch-2-400` and push to `origin/feature/task-production-seed-batch-2-400`.
- [x] **4.5** Open a Pull Request to `origin/main` using `gh pr create` with summary, verification results, performance metrics, and backup branch reference.

---

## 5. Files Planned for Modification / Creation

| Layer | File | Change Summary |
|---|---|---|
| DB Verification | `scripts/verify_task_cleanup_and_seed.sql` | Update check `3a` label for multi-batch seeded total (`700` after Batch 2) |
| Backend Tests | `backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs` | Add incremental `300 + 400 = 700` collision-free rule-compliance & performance benchmark tests |
| Docs | `docs/archived_implementation_plans/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_PLAN.md` | Archived completed Batch 2 plan (post-verification) |
| Docs | `docs/reports/TASK_PRODUCTION_DATA_SEED_BATCH_2_400_REPORT.md` | Comprehensive Batch 2 completion report (post-verification) |

> **Frontend Changes:** None (`0` files modified).  
> **Production Web API Changes:** None (`0` controllers, services, or `Program.cs` hooks modified).
