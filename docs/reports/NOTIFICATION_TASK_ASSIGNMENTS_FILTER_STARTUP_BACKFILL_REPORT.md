# Notifications "Task Assignments" Filter Still Showing Announcements: Root Cause & Fix

**Date:** December 8, 2026
**Branch:** `main` (pushed directly)
**Follows up:** [CI_ISSUES_AND_NOTIFICATION_FILTER_FIX_REPORT.md](CI_ISSUES_AND_NOTIFICATION_FILTER_FIX_REPORT.md) (commit `a8d7219`)

---

## 1. Symptom

On the Manager Notifications page (5:23 PM, after the earlier fix was pushed at 3:45 PM), selecting **Task Assignments** (count 9) still listed 9 announcements (`Announcement: …`, `[URGENT] …`, `[IMPORTANT] …`). The **Announcements** filter showed **0**.

These counts show that the rows were still stored as `TaskAssigned` (type `0`) in the database. The server counts categories by grouping on `Type`, so the counts reflect what is stored.

## 2. Root Cause

1. Older code wrote announcement notifications as `NotificationType.TaskAssigned` with no `RelatedTaskId`. Current code writes `NotificationType.Announcement` (10), so only the old rows are affected.
2. The server-side category filter (`NotificationCategoryMapper.TryGetTypes` → `categoryTypes.Contains(n.Type)`) uses only the `Type` column. `assigned` = `{TaskAssigned, TemplateTaskUnassigned}`, so legacy announcement rows match it.
3. The only thing that retyped those rows was a data backfill inside the EF migration `20261208051149_AddNotificationCategoryIndexes`.
4. In `Program.cs`, `MigrateAsync()` is wrapped in a `try/catch` that only logs `[STARTUP MIGRATION WARNING]`. EF applies pending migrations in order. If any pending migration fails, or the history table is out of step with the schema the startup DDL created, every later migration is skipped and the app keeps running. Startup DDL creates most of the schema, and migrations are best effort.

The previous fix (`a8d7219`) removed one way the migration could fail (a duplicate `CREATE INDEX`). The data fix still depended on the whole EF migration chain succeeding on each database, and a failure there is silent, so the filter stayed broken. Checks run this time:
- `dotnet ef migrations has-pending-model-changes`: no drift, so `PendingModelChangesWarning` is not the cause.
- Every migration from `20261206…` onward is already idempotent raw SQL.

The design gap is that **a correctness-critical data backfill lived only in the path the app treats as optional**.

## 3. Fix (minimal)

**`backend/Data/DatabaseStartupDdl.cs`**: the same idempotent SQL is appended to the startup DDL. This DDL already runs on every boot before `MigrateAsync` and owns the schema in this codebase.

```sql
CREATE INDEX IF NOT EXISTS "IX_Notifications_RecipientId_Type_CreatedAt" ON "Notifications" ("RecipientId", "Type", "CreatedAt" DESC);
UPDATE "Notifications" SET "Type" = 4
WHERE "Type" = 1 AND "Title" = 'Task Returned for Rework';
UPDATE "Notifications" SET "Type" = 10
WHERE "Type" = 0 AND "RelatedTaskId" IS NULL
  AND ("Title" LIKE 'Announcement: %' OR "Title" LIKE '[URGENT] %' OR "Title" LIKE '[IMPORTANT] %');
```

- **No change to the query, the frontend or the mapper.** Once the rows are stored with the right type, the existing filter and count logic are correct.
- The migration stays as is. On databases where it runs, both paths set the same values.

### Performance
- **Request path: no change, and filtering may get faster.** The category filter stays a plain `Type IN (…)` predicate. It is served by `IX_Notifications_RecipientId_Type_CreatedAt`, which the DDL now guarantees exists even when migrations fail.
- **Startup:** two `UPDATE`s that match only legacy rows. After the first boot they update 0 rows, at the cost of one scan of `Notifications` (milliseconds at the current size). The index creation is a no-op once the index exists.
- Other options were rejected because they add work to every request: legacy-title predicates in the feed query, or `Title`/`RelatedTaskId` added to the count `GROUP BY`.

## 4. Files Changed
- `backend/Data/DatabaseStartupDdl.cs`: type index and legacy-row backfill in the startup DDL
- `backend/Tests/Notifications/NotificationCategoryFilteringTests.cs`: new test `StartupDdl_BackfillsLegacyRows_IndependentOfMigrateAsync`

## 5. Verification
- `dotnet ef migrations has-pending-model-changes`: no pending changes.
- Notification and DDL tests (`Notification`, `KpiDatabaseConfiguration`, `KpiPerformanceOptimization`): **121/121 passed**.
- Full backend suite: **1991/1991 passed**.

## 6. Deployment Note
The fix takes effect on the **next backend restart**: the startup DDL retypes the legacy rows. After that, **Task Assignments** lists only task assignments, and **Announcements** shows the 9 legacy announcements. Nothing needs to be run by hand.
