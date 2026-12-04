C# Implementation Plan: One-Time "Test" Task Cleanup & 300 Production Logistics Task Seeding

> **Status:** Completed — Archived  
> **Scope:** Backend & Database Only (**No Frontend Modifications**, **One-Time Operational Run — Not a Permanent System Feature**)  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-task-cleanup-and-seed`  
> **Feature Branch:** `feature/task-test-cleanup-and-production-seed`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md`

---

## 1. Architecture Audit, Dependency Graph & Task Business Rules

A full backend and database audit of STARS (`ASP.NET Core 9.0` + `Entity Framework Core 9.0.3` + `PostgreSQL 16` via `Npgsql`) was conducted across `backend/Data/AppDbContext.cs`, `backend/Models/`, `backend/Modules/TaskManagement/`, `backend/Modules/Analytics/KpiCalculationEngine.cs`, `backend/Modules/OrganizationalStructure/DepartmentService.cs`, and `backend/Controllers/`.

### 1.1 Complete `Tasks` Dependency Graph (Why Naive Deletion Causes Floating Dependencies)

Calling `TaskService.DeleteAsync` or running a bare `DELETE FROM "Tasks"` leaves **four classes of orphaned/floating dependencies** across PostgreSQL and local disk storage:

| Dependent Table / Resource | Reference Column | DB Delete Behavior (`AppDbContext.cs`) | Floating-Dependency Risk if Ignored | Required Cleanup Action |
|---|---|---|---|---|
| `TaskAssignments` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks` | Verified post-delete (`0` orphans) |
| `TaskAttachments` | `TaskId` | `ON DELETE CASCADE` | **Physical files on disk** at `FilePath` (`uploads/{taskId}/...`) remain orphaned | Collect `FilePath` before DB delete; remove files & empty dirs after `COMMIT` |
| `TaskComments` | `TaskId` | `ON DELETE CASCADE` | Legacy `AttachmentFilePath` files on disk remain orphaned | Collect `Id` & `AttachmentFilePath` before DB delete; remove files after `COMMIT` |
| `TaskCommentAttachments` | `CommentId` → `TaskComments.Id` | `ON DELETE CASCADE` | **Physical files on disk** at `FilePath` (`uploads/comments/{taskId}/...`) remain orphaned | Collect `FilePath` before DB delete; remove files & empty dirs after `COMMIT` |
| `Recommendations` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks`; `AuditLogs` may reference `Recommendation.Id` | Collect `Recommendation.Id` for `AuditLogs` cleanup |
| `TaskDeliveryDetails` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks` | Verified post-delete |
| `TaskFomsInvoiceDetails` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks` | Verified post-delete |
| `TaskFomsCollectionDetails` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks` | Verified post-delete |
| `TaskFomsLiquidationDetails` | `TaskId` | `ON DELETE CASCADE` | Auto-deleted with `Tasks` | Verified post-delete |
| **`Notifications`** | `RelatedTaskId` | **`ON DELETE SET NULL`** | **HIGH:** Leaves dangling notification rows with `RelatedTaskId = NULL` still mentioning deleted `"Test"` tasks | **Explicitly `DELETE` `Notifications` where `RelatedTaskId = ANY(@taskIds)` BEFORE deleting `Tasks`** |
| **`DmsDeliveryPerformances`** | `StarsTaskId` | **NO FK Constraint** (indexed soft ref) | **HIGH:** Leaves `StarsTaskId` pointing to a non-existent `Task.Id` | **Explicitly `UPDATE` `SET "StarsTaskId" = NULL` (or delete if test-only waybill) where `StarsTaskId = ANY(@taskIds)`** |
| **`AuditLogs`** | `TargetEntity` + `TargetEntityId` | **NO FK Constraint** (indexed soft ref) | **HIGH:** Leaves orphaned audit entries for deleted `Task`, `TaskAttachment`, `TaskComment`, and `Recommendation` IDs (queried by `KpiCalculationEngine.LoadStatusHistoryAsync`) | **Explicitly `DELETE` `AuditLogs` matching `('Task', @taskIds)`, `('TaskAttachment', @attachmentIds)`, `('TaskComment', @commentIds)`, `('Recommendation', @recIds)`** |

---

### 1.2 STARS Task Business Rules (Must Be Enforced for All 300 Seeded Tasks)

Every generated task, assignment, attachment, comment, and audit record must strictly obey STARS' domain rules:

1. **Existing Employee Accounts Only (Zero New Users):**
   - Query active, non-archived, non-deactivated accounts (`IsActive == true && !IsDeactivated && !IsArchived`) directly from `Users`.
   - **Assigners (`CreatedById`):** Strictly existing `UserRole.Manager` and `UserRole.Coordinator` accounts (`TaskService.cs:38`).
   - **Assignees (`TaskAssignments.AssignedUserId`):**
     - `AssignmentScope.SingleEmployee`: Exactly **1** active user with role in `{ Dispatcher, Encoder, Courier, Accountant }` (`TaskService.cs:746-748`). `TeamId = null`.
     - `AssignmentScope.Team`: If active `Teams` with active `TeamMembers` exist, set `TeamId = team.Id`, `AssignedDepartmentId = team.DepartmentId`, and assign all active `TeamMembers` of that team (`TaskService.cs:752-770, 819-827`). Otherwise, assign 2–3 active employees from the same department (`TeamId = null`).
     - `AssignmentScope.Department`: `AssignedDepartmentId = dept.Id`, `TeamId = null`, and assign all active users in that department (`TaskService.cs:786-804, 831-840`).
   - **Unique Constraint:** `(TaskId, AssignedUserId)` is unique (`AppDbContext.cs:192`).
   - **Coordinator Department Rule (FR-038):** When created by a `Coordinator`, `AssignedDepartmentId` defaults to the Coordinator's department (or target department when applicable).
2. **Canonical STARS Logistics Departments (`DepartmentService.cs:369-374`):**
   - **Coordinator & Customer Service Team** (`Manager`, `Coordinator`, `Accountant`): Client coordination, shipment scheduling, SLA escalations, billing/collections & liquidation reviews, carrier bookings.
   - **Dispatch Team** (`Dispatcher`): Fleet dispatching, route optimization, truck/van allocation, hub-to-hub linehaul scheduling, preventive vehicle maintenance, fuel & trip-ticket audits.
   - **Forwarding Team** (`Courier`, `Encoder`): Domestic/Vismin airline cargo forwarding, waybill/manifest encoding, warehouse parcel sorting, cross-dock transfers, proof-of-delivery (POD) reconciliation, customs/port cargo clearance.
3. **Identifiers, Uniqueness & Integration Safety:**
   - `TaskNumber`: Unique 8-character unambiguous uppercase alphanumeric code via `TaskNumberGenerator.Generate(8)` (`TaskNumberGenerator.cs:10-25`), verified against existing DB `TaskNumber`s.
   - `Title`: Max 150 chars, globally unique across `Tasks` (case-insensitive), **must NOT contain `"Test"`** (or dummy placeholders), and **must NOT start with `"[Pre-Delivery]"`** (to avoid unintended outbound DMS dispatch triggers in `TaskWorkflowService.cs:168`).
   - `Description`: Required, max 2000 chars, rich operational logistics context (Philippine hubs: Manila, Quezon City, Makati, Calamba, Clark, Subic, Cebu, Iloilo, Cagayan de Oro, Davao).
4. **Priority, SLA & Confidentiality Rules:**
   - `PriorityLevel.Urgent` → `IsSLALocked = true`, `Deadline = CreatedAt.AddHours(24)` (`TaskService.cs:52-56`).
   - `High` / `Medium` / `Low` → `IsSLALocked = false`, `Deadline` = `CreatedAt` + 2 days / 3–5 days / 5–10 days respectively.
   - `SlaRiskLevel`: Populated consistently (`Low`, `Medium`, `High`) aligned with `SlaRiskPredictionService`.
   - `IsConfidential = false` on all employee-assigned tasks (FR-010/FR-013: confidential tasks are filtered out of `Dispatcher`/`Encoder`/`Courier`/`Accountant` views in `TaskService.cs:204`).
5. **Randomized Status Distribution & Workflow Field Invariants (`TaskWorkflowService.cs`):**
   - Statuses are **randomly assigned per task** using weighted randomization (shuffled across all existing employee accounts, departments, and logistics categories, with an optional `--seed` flag for reproducible dry-runs/tests) so the board reflects an organic production workload rather than fixed blocks:
     - **`Completed` (~40%):** `IsApproved = true`, `PushBackComment = null`, `ReviewRemarks` populated, `CompletionPercentage = 100` for all assignees, `UpdatedAt` between `CreatedAt` and `Deadline` (~82% on-time, ~18% slightly late for realistic KPI/Biomarker analytics). Corresponding `AuditLogs` (`Create` + `StatusChange` → `Completed`, plus ~10% `DonePendingReview → InProgress` rework history for `KpiCalculationEngine.cs:345-365`).
     - **`InProgress` — Active (~18%):** `CompletionPercentage` randomized `20–85%`, `ProgressNotes` populated, `UpdatedAt > CreatedAt`, `IsApproved = null`.
     - **`InProgress` — Pushed Back / Returned for Rework (~8%):** `IsApproved = false`, both `PushBackComment` and `ReviewRemarks` populated with specific logistics rework instructions (e.g., missing consignee signature, mismatched waybill weight, incomplete invoice endorsement), `CompletionPercentage` randomized `40–80%`, plus a matching `AuditLogs` entry (`OldValue = "DonePendingReview"`, `NewValue = "InProgress"`, `Description` containing `"returned for rework"`).
     - **`NotStarted` / To Do (~14%):** `CompletionPercentage = 0`, `UpdatedAt = null`, `IsApproved = null`.
     - **`DonePendingReview` / Pending Review (~12%):** `CompletionPercentage = 100`, `ProgressNotes` populated, `IsApproved = null`, awaiting Coordinator/Manager review.
     - **`OnHold` (~5%):** `PreviousStatus` in `{ NotStarted, InProgress }`, `HoldReason` populated (e.g., port congestion, consignee reschedule, weather advisory), `HeldAt` set, `CompletionPercentage` `0–50%`.
     - **`Cancelled` (~3%):** `PreviousStatus` in `{ NotStarted, InProgress }`, `CancellationReason` populated (e.g., client cancelled booking, consolidated into batch manifest), `UpdatedAt` set.
6. **Date Randomization Strategy (November of Current Year + Future Dates):**
   - **`Completed`, `Cancelled`, `OnHold`, and Overdue/Due Tasks:** Anchored to randomized dates within **November of the current year** (`Nov 1 – Nov 30, <CurrentYear>`):
     - `Completed` tasks: `CreatedAt` randomized in `Nov 1 – Nov 26`, `Deadline` computed from SLA (`+24h` for Urgent, `+2–7 days` for High/Medium/Low, falling within November), and `UpdatedAt` (completion timestamp) randomized in November (~82% before `Deadline`, ~18% slightly after `Deadline`).
     - Overdue active/due tasks (small realistic slice of `InProgress` / `DonePendingReview`, ~10–15% of active tasks): `CreatedAt` & `Deadline` randomized in **mid-to-late November** (`Nov 15 – Nov 30`) so the Overdue metrics/filters show authentic due tasks.
     - `OnHold` and `Cancelled` tasks: `CreatedAt` and `HeldAt`/`UpdatedAt` randomized within **November** (`Nov 5 – Nov 30`).
   - **Upcoming `NotStarted` (To Do), `InProgress`, and `DonePendingReview` (Pending) Tasks:**
     - `CreatedAt` randomized from late November through the current date (`UtcNow`), and **`Deadline` randomized into the future** (`+1` to `+21` days from execution date for non-Urgent; `CreatedAt + 24h` for Urgent so future Urgent tasks remain SLA-compliant).
   - All timestamps strictly preserve chronological order (`Task.CreatedAt < Comment.CreatedAt <= Task.UpdatedAt <= Recommendation.CreatedAt`).
7. **Task Attachments (`TaskAttachments`) & Physical Storage Rules (`AttachmentService.cs`, `FileSignatureValidator.cs`):**
   - Allowed extensions: `.pdf`, `.docx`, `.xlsx`, `.jpg`, `.png` (all with valid binary magic bytes: `%PDF`, `PK\x03\x04`, `FF D8 FF`, `89 50 4E 47`).
   - `UploadedById` must be a `Coordinator` or `Manager` (specifically the task's `CreatedById`, matching `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]` on `AttachmentController.cs:25`).
   - Stored at `Path.Combine(backendRoot, "uploads", taskId.ToString(), $"{Guid.NewGuid()}{ext}")` with real, lightweight, valid files on disk so `GET /api/attachments/{id}/download` returns `200 OK` without `404 File not found on disk`.
   - Target coverage: ~60% of tasks (~180 tasks) receive 1–2 realistic logistics attachments (~220–260 total attachments: waybill manifests `.pdf`, dispatch schedules `.xlsx`, inspection/POD images `.png`/`.jpg`, SOP checklists `.docx`).
8. **Task Comments (`TaskComments`) — Simulated Creator ↔ Assignee Conversations & Comment Attachments:**
   - Target coverage: ~80–85% of tasks (~240–255 tasks) receive **2–5 chronological messages** (~650–850 total comments) simulating a realistic operational back-and-forth conversation between the **assigned employee(s)** (`TaskAssignments.AssignedUserId`) and the **task creator** (`Task.CreatedById`, Coordinator/Manager):
     - *Example flow (`InProgress` / `DonePendingReview` / `Completed`):* Creator posts initial handoff note/priority reminder → Assignee confirms pickup/waybill batch or asks clarification (e.g., dock assignment, consignee window, manifest discrepancy) → Creator replies with instruction/confirmation → Assignee posts completion/POD update → (for `Completed`) Creator confirms review approval.
     - *Example flow (Pushed-Back `InProgress`):* Assignee submits initial update → Creator replies pointing out specific defect matching `PushBackComment` → Assignee acknowledges rework and gives revised ETA.
     - *Example flow (`OnHold` / `NotStarted`):* Creator posts scheduling/hold context → Assignee acknowledges readiness or hold constraint.
   - `AuthorId` is strictly a valid participant of that task (`CreatedById` or `TaskAssignments.AssignedUserId`, matching `TaskCommentService.CanUserAccessTaskCommentsAsync`).
   - `Content` max 1000 chars; `IsDeleted = false`; ~15% of comments include a valid `TaskCommentAttachment` stored at `uploads/comments/{taskId}/{guid}{ext}`.
9. **Completed-Task Recommendations (`Recommendations` — `RecommendationService.cs` & `RecommendationCategory.cs`):**
   - Insert `Recommendation` records for **`Completed` tasks** (high coverage, e.g., ~75–85% of all `Completed` tasks, ~90–105 recommendations) so employee performance history and STARS' Expert System Suitability scoring (`RecScoreWeight = 0.40`) are richly populated with real data.
   - Strictly obey `RecommendationService.CreateAsync` rules:
     - `TaskId`: A `Completed` task's `Id`.
     - `CoordinatorId`: The task's `CreatedById` (guaranteed `UserRole.Coordinator` or `UserRole.Manager`).
     - `AssigneeId`: An assigned employee from the task's `TaskAssignments` (for `Team`/`Department` tasks, recommends the primary assignee or a subset of assignees).
     - `Category` (`RecommendationCategory` enum — criteria-driven selection):
       - **`Timeliness`**: Selected for tasks completed on-time or ahead of SLA (notes highlight beating SLA/cut-off times for dispatch, cargo forwarding, or waybill encoding).
       - **`WorkQuality`**: Selected for tasks completed with zero rework and clean documentation/attachments (notes highlight accurate manifests, zero-error PODs, or clean billing/liquidation packets).
       - **`Communication`**: Selected for tasks with active creator ↔ assignee comment threads (notes highlight proactive status updates, timely escalation of hub/route issues, and clear coordination).
       - **`Other`**: Selected for cross-hub support, urgent recovery runs, or complex client handling (notes highlight initiative and operational flexibility).
     - `Notes`: Required, max 1000 chars, specific to the criterion and task context.
     - `CreatedAt`: Chronological timestamp shortly after `Task.UpdatedAt` (within November).

---

## 2. Performance-Optimal & Straightforward Design

### Why NOT Loop Through `TaskService` / `TaskWorkflowService` / `AttachmentService`?
- Invoking service methods per task for 300 tasks + attachments + comments would execute **~4,500+ sequential DB round-trips**, trigger `SaveChangesAsync()` per row, risk unintended outbound DMS/FOMS HTTP calls on `Completed` tasks, and flood `Notifications` with thousands of synthetic alerts.
- Similarly, deleting test tasks row-by-row via `TaskService.DeleteAsync` leaves orphan disk files, `Notifications` with `RelatedTaskId = NULL`, dangling `DmsDeliveryPerformances.StarsTaskId`, and orphaned `AuditLogs`.

### Proposed Optimal Architecture (Simple, Isolated, Fast, Testable)
Create a **standalone, one-time .NET 9 console runner** at `scripts/StarsTaskDataTool/` (not wired into `backend/Program.cs` or any web controller — **zero permanent feature footprint in STARS**):

1. **Core Service Class (`TaskMaintenanceRunner.cs`):**
   - Pure, cleanly structured C# class taking `AppDbContext` + `uploadRootPath` + `ILogger`, so it can be **unit-tested, regression-tested, and performance-benchmarked** directly from `backend/Tests/` (using InMemory/SQLite/PostgreSQL) before ever touching the live database.
   - Supports two explicit modes:
     - `--dry-run` *(default, read-only)*: Scans all accounts & tasks, lists every task matching `Title ILIKE '%test%'`, reports exact dependent row counts (`TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`, `Recommendations`, `Notifications`, `DmsDeliveryPerformances`, `AuditLogs`, `TaskDeliveryDetails`, `TaskFoms*Details`, and physical files on disk), and previews the 300-task account/department/status distribution without writing anything.
     - `--execute`: Runs cleanup and 300-task seeding inside a **single PostgreSQL ACID transaction** (all-or-nothing rollback on any error), then performs physical file cleanup/writes cleanly.
2. **Performance Optimizations Built In:**
   - **Cleanup (`O(1)` DB round-trips):** Uses set-based parameterized SQL / EF Core `ExecuteDeleteAsync` & `ExecuteUpdateAsync` (4 set-based statements + 1 cascade delete) instead of loading tracked entity graphs or deleting row-by-row.
   - **Seeding (`O(1)` DB round-trips):**
     - Pre-loads active `Users`, `Departments`, `Teams`/`TeamMembers`, and existing `TaskNumber`s/`Title`s in **4 lean `.AsNoTracking()` queries**.
     - Pre-builds 4 lightweight, magic-byte-valid template buffers in memory once (`.pdf` via minimal valid PDF 1.4, `.xlsx` via `ClosedXML`, `.png` via valid 1x1/header PNG, `.docx` via valid minimal OOXML ZIP) and writes files in parallel (`Parallel.ForEachAsync` with bounded concurrency) so 250+ attachment files write in `< 100 ms`.
     - Disables `ChangeTracker.AutoDetectChangesEnabled` during graph assembly, stages all entities with `AddRange(...)` (`Tasks`, `TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`, `Recommendations`, `AuditLogs`), and commits via a **single batched `SaveChangesAsync()`** inside the transaction (**target: < 2 seconds total** for cleanup + 300 tasks + ~400 assignments + ~250 attachments + ~750 conversation comments + ~100 recommendations + ~450 audit logs).
   - **Zero Unintended Side Effects:** Does not call DMS/FOMS HTTP webhooks, does not send SMTP emails, and does not create any new `Users` or `Departments`.
3. **Read-Only Verification SQL Script (`scripts/verify_task_cleanup_and_seed.sql`):**
   - Standalone PostgreSQL verification queries to independently confirm:
     - `0` remaining tasks with `"Test"` in `Title` (case-insensitive).
     - `0` orphan rows in `Notifications`, `DmsDeliveryPerformances`, `AuditLogs`, `TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`.
     - Exact distribution of the 300 seeded tasks across accounts, roles, departments, statuses, priorities, attachments, and comments.

---

## 3. Execution Guardrails

- **Backend / Database Only:** **No files under `frontend/` may be modified.**
- **No Permanent System Feature:** **Do NOT add any API endpoints, controllers, UI buttons, or `Program.cs` startup hooks.** All one-time cleanup/seed code lives strictly under `scripts/StarsTaskDataTool/` and `scripts/verify_task_cleanup_and_seed.sql`.
- **Keep It Simple & Maintainable:** Avoid unnecessary abstractions, frameworks, or external NuGet packages — reuse `Backend.csproj`'s existing `AppDbContext`, models, `TaskNumberGenerator`, `FileSignatureValidator`, and `ClosedXML`.
- **Backup Before Destructive Operations:** Create both a Git backup branch (`backup/main-before-task-cleanup-and-seed`) AND a PostgreSQL database backup (`pg_dump`) before running `--execute` against the target database.
- **3-Strike Failure Stop Rule:** If coding, building, testing, or execution fails **3 consecutive times**, **STOP immediately**, notify the user, and write a concise failure report in `docs/reports/` rather than retrying endlessly.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety, Branch Setup & Baseline Verification
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create backup branch from `origin/main`: `backup/main-before-task-cleanup-and-seed` and push to `origin`.
- [x] **0.3** Create and checkout feature branch from `origin/main`: `feature/task-test-cleanup-and-production-seed`.
- [x] **0.4** Run baseline backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj`) to confirm 0 pre-existing failures before making changes.

### Phase 1 — One-Time Cleanup & Seeding Tool Implementation (Backend/Scripts Only)
- [x] **1.1** Create standalone .NET 9 console project `scripts/StarsTaskDataTool/StarsTaskDataTool.csproj` referencing `backend/Backend.csproj`.
- [x] **1.2** Implement `scripts/StarsTaskDataTool/LogisticsTaskCatalog.cs`:
  - Curated, realistic Philippine logistics & transportation task templates mapped to the 3 STARS departments (`Coordinator & Customer Service Team`, `Dispatch Team`, `Forwarding Team`) and roles (`Dispatcher`, `Encoder`, `Courier`, `Accountant`), realistic progress notes, review remarks, push-back comments, hold reasons, cancellation reasons, multi-turn creator ↔ assignee conversation templates, attachment filenames/descriptions, and criteria-aligned `Recommendation` notes (`Timeliness`, `WorkQuality`, `Communication`, `Other`).
  - Zero `"Test"` / `"Dummy"` / `"[Pre-Delivery]"` strings in any title or content.
- [x] **1.3** Implement `scripts/StarsTaskDataTool/AttachmentTemplateFactory.cs`:
  - Generates lightweight, real, magic-byte-valid file payloads (`.pdf`, `.xlsx`, `.docx`, `.png`) passing `FileSignatureValidator.HasValidMagicBytes(...)` so all seeded attachments download and preview cleanly in STARS.
- [x] **1.4** Implement `scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs`:
  - **Audit / Dry-Run (`AnalyzeAsync`):** Scans all accounts and tasks, reports every `Title ILIKE '%test%'` task and its full dependency footprint (all 12 dependent tables/resources), and previews the 300-task distribution across existing active accounts.
  - **Cleanup (`CleanupTestTasksAsync`):** Executes set-based deletion in a single ACID transaction (`Notifications` → `DmsDeliveryPerformances` null/clean → `AuditLogs` → `Tasks` cascade), followed by post-commit physical file & empty directory cleanup under `uploads/`.
  - **Seeding (`SeedProductionTasksAsync`):** Generates exactly 300 realistic logistics tasks with weighted randomized statuses (including `NotStarted`, `InProgress`, pushed-back `InProgress`, `DonePendingReview`, `Completed`, `OnHold`, `Cancelled`), randomized November-of-current-year dates for completed/due/on-hold/cancelled tasks and future dates for upcoming to-do/in-progress/pending tasks, multi-turn creator ↔ assignee comment conversations, criteria-based `Recommendations` (`Timeliness`, `WorkQuality`, `Communication`, `Other`) for `Completed` tasks, and valid attachment files on disk — bulk-inserted (`Tasks`, `TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`, `Recommendations`, `AuditLogs`) in a single batched transaction with `AutoDetectChangesEnabled = false`.
- [x] **1.5** Implement `scripts/StarsTaskDataTool/Program.cs` with safe CLI flags (`--dry-run` default, `--execute`, `--cleanup-only`, `--seed-only`, `--count 300`, `--seed <int>`, `--connection`, `--uploads-dir`).
- [x] **1.6** Add read-only PostgreSQL verification script `scripts/verify_task_cleanup_and_seed.sql`.

### Phase 2 — Automated Unit, Regression & Performance Tests
- [x] **2.1** Create `backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs` testing:
  - **Cleanup completeness:** Removes all tasks containing `"Test"` (case-insensitive: `"Test"`, `"test"`, `"TESTING"`, `"My Test Task"`) across all accounts while preserving non-test tasks.
  - **Zero floating dependencies:** Verifies `0` orphaned rows remain in `TaskAssignments`, `TaskAttachments`, `TaskComments`, `TaskCommentAttachments`, `Recommendations`, `Notifications`, `DmsDeliveryPerformances`, `AuditLogs`, `TaskDeliveryDetails`, and `TaskFoms*Details`, AND verifies physical attachment files on disk are deleted.
  - **300-task rule compliance:** Verifies exactly 300 tasks created, `0` new `Users` created, all `CreatedById` are `Manager`/`Coordinator`, all `SingleEmployee` assignees are active `Dispatcher`/`Encoder`/`Courier`/`Accountant`, unique `TaskNumber`s and unique `Title`s (none containing `"Test"` or `"[Pre-Delivery]"`), `Urgent` tasks have `IsSLALocked == true` and 24h SLA, `IsConfidential == false`, randomized status mix includes `NotStarted`, `InProgress`, pushed-back `InProgress` (`IsApproved == false` + `PushBackComment` + rework `AuditLog`), `DonePendingReview`, `Completed` (`IsApproved == true` + `100%`), `OnHold` (`HoldReason` + `HeldAt` + `PreviousStatus`), and `Cancelled` (`CancellationReason` + `PreviousStatus`), date rules (November of current year for completed/due/cancelled/on-hold; future deadlines for upcoming to-do/in-progress/pending), multi-turn creator ↔ assignee comment threads with valid participants and chronological timestamps, `Recommendations` inserted for `Completed` tasks across `Timeliness`/`WorkQuality`/`Communication`/`Other` with valid `CoordinatorId` & `AssigneeId`, and all attachment files exist on disk with valid magic bytes.
  - **Performance benchmark test:** Measures wall-clock time for cleanup + 300-task bulk generation/insertion + disk attachment writes and asserts it completes well within target budget (`< 3s` in-memory / `< 5s` end-to-end).
- [x] **2.2** Run full backend regression test suite: `dotnet test backend/Tests/Backend.Tests.csproj` (verify 0 regressions across all existing STARS backend tests).

### Phase 3 — Database Backup, Dry-Run Audit & Controlled One-Time Execution
- [x] **3.1** Take a full PostgreSQL database backup (`pg_dump`) of the target database before any write operation.
- [x] **3.2** Run `dotnet run --project scripts/StarsTaskDataTool -- --dry-run` against the target database and inspect:
  - Exact list of `"Test"` tasks found across all accounts and their dependent row/file counts.
  - Existing active employee accounts (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier`, `Accountant`), departments, and teams that will be used.
- [x] **3.3** Run `dotnet run --project scripts/StarsTaskDataTool -- --execute` to perform the atomic cleanup and 300-task production data population; record execution timing metrics.
- [x] **3.4** Execute `scripts/verify_task_cleanup_and_seed.sql` against PostgreSQL and verify:
  - `0` tasks with `"Test"` in title remain.
  - `0` floating/orphaned dependencies across all tables and disk `uploads/`.
  - `300` new realistic logistics tasks distributed across existing accounts with randomized statuses (including pushed-back tasks), November/future dates, attachments, multi-turn creator ↔ assignee comment threads, and criteria-based `Recommendations` for `Completed` tasks.
  - Spot-check existing API/service reads (`TaskService.GetAllAsync`, `AttachmentService.CanUserAccessAttachmentAsync`, `TaskCommentService.GetByTaskIdAsync`, `RecommendationService.GetByTaskIdAsync`, `KpiCalculationEngine`) to confirm zero errors.

### Phase 4 — Finalization, Archival, Reporting & Pull Request
- [x] **4.1** Mark all completed checklist items in this plan as `[x]`.
- [x] **4.2** Archive this completed plan to `docs/archived_implementation_plans/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md`.
- [x] **4.3** Write comprehensive final report at `docs/reports/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md` documenting:
  - Root causes of floating dependencies & STARS task rules enforced.
  - Exact list of files created/modified (confirming 0 frontend changes and 0 permanent feature changes to the web API).
  - Cleanup results (exact `"Test"` tasks and dependent records/files removed), seeding distribution (300 tasks across accounts/departments/statuses/attachments/comments), regression test results, and performance benchmarks.
- [x] **4.4** Commit all changes cleanly on `feature/task-test-cleanup-and-production-seed` and push to `origin/feature/task-test-cleanup-and-production-seed`.
- [x] **4.5** Open a Pull Request to `origin/main` using `gh pr create` with summary, verification results, performance metrics, and backup branch reference.

---

## 5. Files Planned for Creation / Modification

| Layer | File | Change Summary |
|---|---|---|
| One-Time Tool | `scripts/StarsTaskDataTool/StarsTaskDataTool.csproj` *(new)* | Standalone .NET 9 CLI referencing `backend/Backend.csproj` |
| One-Time Tool | `scripts/StarsTaskDataTool/LogisticsTaskCatalog.cs` *(new)* | Realistic STARS logistics & transportation task/comment/attachment catalog mapped to the 3 canonical departments |
| One-Time Tool | `scripts/StarsTaskDataTool/AttachmentTemplateFactory.cs` *(new)* | Lightweight magic-byte-valid `.pdf`, `.xlsx`, `.docx`, `.png` file payload generator |
| One-Time Tool | `scripts/StarsTaskDataTool/TaskMaintenanceRunner.cs` *(new)* | Dry-run analyzer, atomic set-based `"Test"` task cleanup (zero orphans), and batched 300-task production seeder |
| One-Time Tool | `scripts/StarsTaskDataTool/Program.cs` *(new)* | CLI entrypoint (`--dry-run` default, `--execute`) |
| DB Verification | `scripts/verify_task_cleanup_and_seed.sql` *(new)* | Read-only PostgreSQL verification queries for zero orphans & 300-task audit |
| Backend Tests | `backend/Tests/TaskManagement/TaskMaintenanceRunnerTests.cs` *(new)* | Unit, rule-compliance, orphan-free cleanup, and performance benchmark tests |
| Docs | `docs/archived_implementation_plans/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_PLAN.md` | Archived completed plan (post-verification) |
| Docs | `docs/reports/TASK_TEST_CLEANUP_AND_PRODUCTION_DATA_SEED_REPORT.md` | Comprehensive completion report (post-verification) |

> **Frontend Changes:** None (`0` files modified).  
> **Production Web API Changes:** None (`0` controllers, services, or `Program.cs` hooks modified).
