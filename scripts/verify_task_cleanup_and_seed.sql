-- =============================================================================================
-- STARS - Verification of the one-time "Test" task cleanup and production task seed
-- Read-only: runs inside a transaction that is rolled back at the end. The only object it creates
-- is a temporary view ("seeded"), which the ROLLBACK discards. No table data is changed.
--
--   psql "<connection>" -f scripts/verify_task_cleanup_and_seed.sql
--
-- Enum values (stored as integers):
--   TaskStatus      0 NotStarted, 1 InProgress, 2 DonePendingReview, 3 Completed, 4 OnHold, 5 Cancelled
--   PriorityLevel   0 Low, 1 Medium, 2 High, 3 Urgent
--   AssignmentScope 0 SingleEmployee, 1 Team, 2 Department
--   UserRole        0 Manager, 1 Coordinator, 2 Dispatcher, 3 Encoder, 4 Courier, 5 Accountant
--   Recommendation  0 Timeliness, 1 WorkQuality, 2 Communication, 3 Other
--   AuditActionType 2 Create, 6 StatusChange, 8 Upload
--
-- "Test" rule (same as StarsTaskDataTool): "test" at the start of a word, or camelCase "Test".
-- Seeded tasks (every batch) are recognised by their title suffix " · Ref <HUB>-<4 digits>".
-- =============================================================================================

BEGIN;

-- ---------------------------------------------------------------------------------------------
-- 1. Cleanup: remaining "Test" tasks (expected 0)
-- ---------------------------------------------------------------------------------------------
SELECT '1a. Remaining "Test" tasks (expect 0)' AS check_name, COUNT(*) AS value
FROM "Tasks"
WHERE "Title" ~ '(^|[^A-Za-z0-9])[Tt][Ee][Ss][Tt]' OR "Title" ~ '[a-z]Test';

SELECT '1b. Titles containing "test" inside another word (kept by design, review manually)' AS check_name,
       "TaskNumber", "Title"
FROM "Tasks"
WHERE "Title" ILIKE '%test%'
  AND NOT ("Title" ~ '(^|[^A-Za-z0-9])[Tt][Ee][Ss][Tt]' OR "Title" ~ '[a-z]Test');

-- ---------------------------------------------------------------------------------------------
-- 2. Orphans / floating dependencies (expected 0 unless noted)
-- ---------------------------------------------------------------------------------------------
SELECT '2a. TaskAssignments without task' AS check_name, COUNT(*) AS value
FROM "TaskAssignments" a WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = a."TaskId")
UNION ALL
SELECT '2b. TaskAttachments without task', COUNT(*)
FROM "TaskAttachments" a WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = a."TaskId")
UNION ALL
SELECT '2c. TaskComments without task', COUNT(*)
FROM "TaskComments" c WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = c."TaskId")
UNION ALL
SELECT '2d. TaskCommentAttachments without comment', COUNT(*)
FROM "TaskCommentAttachments" ca WHERE NOT EXISTS (SELECT 1 FROM "TaskComments" c WHERE c."Id" = ca."CommentId")
UNION ALL
SELECT '2e. Recommendations without task', COUNT(*)
FROM "Recommendations" r WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = r."TaskId")
UNION ALL
SELECT '2f. TaskDeliveryDetails without task', COUNT(*)
FROM "TaskDeliveryDetails" d WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = d."TaskId")
UNION ALL
SELECT '2g. TaskFomsInvoiceDetails without task', COUNT(*)
FROM "TaskFomsInvoiceDetails" d WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = d."TaskId")
UNION ALL
SELECT '2h. TaskFomsCollectionDetails without task', COUNT(*)
FROM "TaskFomsCollectionDetails" d WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = d."TaskId")
UNION ALL
SELECT '2i. TaskFomsLiquidationDetails without task', COUNT(*)
FROM "TaskFomsLiquidationDetails" d WHERE NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = d."TaskId")
UNION ALL
SELECT '2j. Notifications pointing to a missing task', COUNT(*)
FROM "Notifications" n
WHERE n."RelatedTaskId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = n."RelatedTaskId")
UNION ALL
SELECT '2k. Notifications with RelatedTaskId NULL that mention "test" (informational: left by earlier app deletes)', COUNT(*)
FROM "Notifications" n
WHERE n."RelatedTaskId" IS NULL
  AND (n."Message" ~ '(^|[^A-Za-z0-9])[Tt][Ee][Ss][Tt]' OR n."Title" ~ '(^|[^A-Za-z0-9])[Tt][Ee][Ss][Tt]')
UNION ALL
SELECT '2l. DmsDeliveryPerformances.StarsTaskId pointing to a missing task', COUNT(*)
FROM "DmsDeliveryPerformances" d
WHERE d."StarsTaskId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Tasks" t WHERE t."Id" = d."StarsTaskId");

-- AuditLogs are a soft reference. Rows here can also be legitimate history of tasks that users
-- deleted through the app before this run; compare against the dry-run numbers.
SELECT '2m. AuditLogs referencing a missing Task/TaskAttachment/TaskComment/Recommendation (informational)' AS check_name,
       a."TargetEntity", COUNT(*) AS value
FROM "AuditLogs" a
WHERE a."TargetEntityId" IS NOT NULL
  AND (
       (a."TargetEntity" = 'Task'           AND NOT EXISTS (SELECT 1 FROM "Tasks" x WHERE x."Id" = a."TargetEntityId"))
    OR (a."TargetEntity" = 'TaskAttachment' AND NOT EXISTS (SELECT 1 FROM "TaskAttachments" x WHERE x."Id" = a."TargetEntityId"))
    OR (a."TargetEntity" = 'TaskComment'    AND NOT EXISTS (SELECT 1 FROM "TaskComments" x WHERE x."Id" = a."TargetEntityId"))
    OR (a."TargetEntity" = 'Recommendation' AND NOT EXISTS (SELECT 1 FROM "Recommendations" x WHERE x."Id" = a."TargetEntityId"))
  )
GROUP BY a."TargetEntity";

SELECT '2n. AuditLogs of missing tasks whose description mentions "test" (informational)' AS check_name, COUNT(*) AS value
FROM "AuditLogs" a
WHERE a."TargetEntity" = 'Task'
  AND a."Description" ~ '(^|[^A-Za-z0-9])[Tt][Ee][Ss][Tt]'
  AND NOT EXISTS (SELECT 1 FROM "Tasks" x WHERE x."Id" = a."TargetEntityId");

-- ---------------------------------------------------------------------------------------------
-- 3. Seeded task distribution
-- ---------------------------------------------------------------------------------------------
CREATE TEMP VIEW seeded AS
SELECT t.* FROM "Tasks" t WHERE t."Title" ~ ' · Ref [A-Z]{2,3}-[0-9]{4}$';

-- Cumulative across batches: 300 after Batch 1, 700 after Batch 2 (300 + 400). Compare with the
-- pre-run baseline: each batch should add exactly its --count.
SELECT '3a. Seeded tasks, all batches (expect 700 after Batch 2 = 300 + 400)' AS check_name, COUNT(*) AS value FROM seeded;

SELECT '3b. By status' AS check_name,
       CASE WHEN s."Status" = 1 AND s."IsApproved" = false THEN 'InProgress (pushed back)'
            ELSE CASE s."Status" WHEN 0 THEN 'NotStarted' WHEN 1 THEN 'InProgress (active)' WHEN 2 THEN 'DonePendingReview'
                                 WHEN 3 THEN 'Completed' WHEN 4 THEN 'OnHold' WHEN 5 THEN 'Cancelled' END END AS status,
       COUNT(*) AS value
FROM seeded s GROUP BY 2 ORDER BY 2;

SELECT '3c. By priority' AS check_name,
       CASE "PriorityLevel" WHEN 0 THEN 'Low' WHEN 1 THEN 'Medium' WHEN 2 THEN 'High' WHEN 3 THEN 'Urgent' END AS priority,
       COUNT(*) AS value
FROM seeded GROUP BY 2 ORDER BY 2;

SELECT '3d. By scope' AS check_name,
       CASE "AssignmentScope" WHEN 0 THEN 'SingleEmployee' WHEN 1 THEN 'Team' WHEN 2 THEN 'Department' END AS scope,
       COUNT(*) AS value
FROM seeded GROUP BY 2 ORDER BY 2;

SELECT '3e. By department' AS check_name, COALESCE(d."Name", '(none)') AS department, COUNT(*) AS value
FROM seeded s LEFT JOIN "Departments" d ON d."Id" = s."AssignedDepartmentId"
GROUP BY 2 ORDER BY 2;

SELECT '3f. Assignments by assignee role' AS check_name,
       CASE u."Role" WHEN 0 THEN 'Manager' WHEN 1 THEN 'Coordinator' WHEN 2 THEN 'Dispatcher'
                     WHEN 3 THEN 'Encoder' WHEN 4 THEN 'Courier' WHEN 5 THEN 'Accountant' END AS role,
       COUNT(*) AS assignments, COUNT(DISTINCT u."Id") AS distinct_users
FROM seeded s JOIN "TaskAssignments" a ON a."TaskId" = s."Id" JOIN "Users" u ON u."Id" = a."AssignedUserId"
GROUP BY 2 ORDER BY 2;

SELECT '3g. By creator' AS check_name, u."FirstName" || ' ' || u."LastName" AS creator,
       CASE u."Role" WHEN 0 THEN 'Manager' WHEN 1 THEN 'Coordinator' ELSE 'OTHER (invalid)' END AS role,
       COUNT(*) AS value
FROM seeded s JOIN "Users" u ON u."Id" = s."CreatedById"
GROUP BY 2, 3 ORDER BY 4 DESC;

SELECT '3h. Related rows of seeded tasks' AS check_name, x.item, x.value FROM (
    SELECT 'TaskAssignments' AS item, (SELECT COUNT(*) FROM "TaskAssignments" a JOIN seeded s ON s."Id" = a."TaskId") AS value
    UNION ALL SELECT 'Tasks with attachments', (SELECT COUNT(DISTINCT a."TaskId") FROM "TaskAttachments" a JOIN seeded s ON s."Id" = a."TaskId")
    UNION ALL SELECT 'TaskAttachments', (SELECT COUNT(*) FROM "TaskAttachments" a JOIN seeded s ON s."Id" = a."TaskId")
    UNION ALL SELECT 'Tasks with comments', (SELECT COUNT(DISTINCT c."TaskId") FROM "TaskComments" c JOIN seeded s ON s."Id" = c."TaskId")
    UNION ALL SELECT 'TaskComments', (SELECT COUNT(*) FROM "TaskComments" c JOIN seeded s ON s."Id" = c."TaskId")
    UNION ALL SELECT 'TaskCommentAttachments', (SELECT COUNT(*) FROM "TaskCommentAttachments" ca JOIN "TaskComments" c ON c."Id" = ca."CommentId" JOIN seeded s ON s."Id" = c."TaskId")
    UNION ALL SELECT 'Recommendations', (SELECT COUNT(*) FROM "Recommendations" r JOIN seeded s ON s."Id" = r."TaskId")
    UNION ALL SELECT 'AuditLogs (Task)', (SELECT COUNT(*) FROM "AuditLogs" a JOIN seeded s ON s."Id" = a."TargetEntityId" WHERE a."TargetEntity" = 'Task')
    UNION ALL SELECT 'Overdue active (deadline passed, not completed/cancelled/on hold)',
                     (SELECT COUNT(*) FROM seeded WHERE "Status" IN (0, 1, 2) AND "Deadline" < now())
) x;

SELECT '3i. Recommendations by category' AS check_name,
       CASE r."Category" WHEN 0 THEN 'Timeliness' WHEN 1 THEN 'WorkQuality' WHEN 2 THEN 'Communication' WHEN 3 THEN 'Other' END AS category,
       COUNT(*) AS value
FROM "Recommendations" r JOIN seeded s ON s."Id" = r."TaskId"
GROUP BY 2 ORDER BY 2;

-- ---------------------------------------------------------------------------------------------
-- 4. Business-rule checks on seeded tasks (every value expected 0)
-- ---------------------------------------------------------------------------------------------
SELECT '4. Rule violations (expect all 0)' AS check_name, x.rule, x.value FROM (
    SELECT 'Creator is not Manager/Coordinator' AS rule,
           (SELECT COUNT(*) FROM seeded s JOIN "Users" u ON u."Id" = s."CreatedById" WHERE u."Role" NOT IN (0, 1)) AS value
    UNION ALL SELECT 'SingleEmployee task without exactly 1 assignee',
           (SELECT COUNT(*) FROM seeded s WHERE s."AssignmentScope" = 0
              AND (SELECT COUNT(*) FROM "TaskAssignments" a WHERE a."TaskId" = s."Id") <> 1)
    UNION ALL SELECT 'SingleEmployee assignee not Dispatcher/Encoder/Courier/Accountant',
           (SELECT COUNT(*) FROM seeded s JOIN "TaskAssignments" a ON a."TaskId" = s."Id" JOIN "Users" u ON u."Id" = a."AssignedUserId"
             WHERE s."AssignmentScope" = 0 AND u."Role" NOT IN (2, 3, 4, 5))
    UNION ALL SELECT 'Assignee inactive/deactivated/archived',
           (SELECT COUNT(*) FROM seeded s JOIN "TaskAssignments" a ON a."TaskId" = s."Id" JOIN "Users" u ON u."Id" = a."AssignedUserId"
             WHERE NOT u."IsActive" OR u."IsDeactivated" OR u."IsArchived")
    UNION ALL SELECT 'Task without assignees',
           (SELECT COUNT(*) FROM seeded s WHERE NOT EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id"))
    UNION ALL SELECT 'Team task with TeamId but no team',
           (SELECT COUNT(*) FROM seeded s WHERE s."TeamId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Teams" t WHERE t."Id" = s."TeamId"))
    UNION ALL SELECT 'TeamId set on non-Team scope',
           (SELECT COUNT(*) FROM seeded WHERE "TeamId" IS NOT NULL AND "AssignmentScope" <> 1)
    UNION ALL SELECT 'Duplicate TaskNumber (all tasks)',
           (SELECT COUNT(*) FROM (SELECT "TaskNumber" FROM "Tasks" WHERE "TaskNumber" IS NOT NULL GROUP BY 1 HAVING COUNT(*) > 1) d)
    UNION ALL SELECT 'Duplicate title, case-insensitive (all tasks)',
           (SELECT COUNT(*) FROM (SELECT lower("Title") FROM "Tasks" GROUP BY 1 HAVING COUNT(*) > 1) d)
    UNION ALL SELECT 'Seeded TaskNumber not 8 unambiguous chars',
           (SELECT COUNT(*) FROM seeded WHERE "TaskNumber" !~ '^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$')
    UNION ALL SELECT 'Title contains test/dummy or starts with [Pre-Delivery]',
           (SELECT COUNT(*) FROM seeded WHERE "Title" ILIKE '%test%' OR "Title" ILIKE '%dummy%' OR "Title" ILIKE '[Pre-Delivery]%')
    UNION ALL SELECT 'Urgent without SLA lock or 24h deadline',
           (SELECT COUNT(*) FROM seeded WHERE "PriorityLevel" = 3 AND (NOT "IsSLALocked" OR "Deadline" <> "CreatedAt" + interval '24 hours'))
    UNION ALL SELECT 'Non-urgent SLA-locked',
           (SELECT COUNT(*) FROM seeded WHERE "PriorityLevel" <> 3 AND "IsSLALocked")
    UNION ALL SELECT 'Confidential',
           (SELECT COUNT(*) FROM seeded WHERE "IsConfidential")
    UNION ALL SELECT 'Deadline not after CreatedAt',
           (SELECT COUNT(*) FROM seeded WHERE "Deadline" <= "CreatedAt")
    UNION ALL SELECT 'UpdatedAt before CreatedAt or in the future',
           (SELECT COUNT(*) FROM seeded WHERE "UpdatedAt" IS NOT NULL AND ("UpdatedAt" <= "CreatedAt" OR "UpdatedAt" > now()))
    UNION ALL SELECT 'Completed not approved / not 100% / has push-back',
           (SELECT COUNT(*) FROM seeded s WHERE s."Status" = 3 AND (s."IsApproved" IS DISTINCT FROM true OR s."PushBackComment" IS NOT NULL
              OR EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id" AND a."CompletionPercentage" <> 100)))
    UNION ALL SELECT 'Completed outside November (created/deadline/completed)',
           (SELECT COUNT(*) FROM seeded WHERE "Status" = 3
              AND (EXTRACT(MONTH FROM "CreatedAt" AT TIME ZONE 'UTC') <> 11 OR EXTRACT(MONTH FROM "Deadline" AT TIME ZONE 'UTC') <> 11
                   OR EXTRACT(MONTH FROM "UpdatedAt" AT TIME ZONE 'UTC') <> 11))
    UNION ALL SELECT 'Pushed back without comment/remarks or rework audit',
           (SELECT COUNT(*) FROM seeded s WHERE s."Status" = 1 AND s."IsApproved" = false
              AND (s."PushBackComment" IS NULL OR s."ReviewRemarks" IS NULL
                   OR NOT EXISTS (SELECT 1 FROM "AuditLogs" a WHERE a."TargetEntity" = 'Task' AND a."TargetEntityId" = s."Id"
                                  AND a."OldValue" = 'DonePendingReview' AND a."NewValue" = 'InProgress'
                                  AND a."Description" LIKE '%returned for rework%')))
    UNION ALL SELECT 'NotStarted with progress or UpdatedAt',
           (SELECT COUNT(*) FROM seeded s WHERE s."Status" = 0 AND (s."UpdatedAt" IS NOT NULL
              OR EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id" AND a."CompletionPercentage" <> 0)))
    UNION ALL SELECT 'DonePendingReview not at 100% or already reviewed',
           (SELECT COUNT(*) FROM seeded s WHERE s."Status" = 2 AND (s."IsApproved" IS NOT NULL
              OR EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id" AND a."CompletionPercentage" <> 100)))
    UNION ALL SELECT 'OnHold missing reason/HeldAt/PreviousStatus',
           (SELECT COUNT(*) FROM seeded WHERE "Status" = 4 AND ("HoldReason" IS NULL OR "HeldAt" IS NULL OR "PreviousStatus" NOT IN (0, 1) OR "PreviousStatus" IS NULL))
    UNION ALL SELECT 'Cancelled missing reason/PreviousStatus',
           (SELECT COUNT(*) FROM seeded WHERE "Status" = 5 AND ("CancellationReason" IS NULL OR "PreviousStatus" NOT IN (0, 1) OR "PreviousStatus" IS NULL))
    UNION ALL SELECT 'Upcoming NotStarted with past deadline',
           (SELECT COUNT(*) FROM seeded WHERE "Status" = 0 AND "Deadline" <= now())
    UNION ALL SELECT 'Comment author not creator or assignee',
           (SELECT COUNT(*) FROM "TaskComments" c JOIN seeded s ON s."Id" = c."TaskId"
             WHERE c."AuthorId" <> s."CreatedById"
               AND NOT EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id" AND a."AssignedUserId" = c."AuthorId"))
    UNION ALL SELECT 'Comment not between task CreatedAt and UpdatedAt',
           (SELECT COUNT(*) FROM "TaskComments" c JOIN seeded s ON s."Id" = c."TaskId"
             WHERE c."CreatedAt" <= s."CreatedAt" OR (s."UpdatedAt" IS NOT NULL AND c."CreatedAt" > s."UpdatedAt"))
    UNION ALL SELECT 'Attachment uploader is not the task creator',
           (SELECT COUNT(*) FROM "TaskAttachments" a JOIN seeded s ON s."Id" = a."TaskId" WHERE a."UploadedById" <> s."CreatedById")
    UNION ALL SELECT 'Attachment with disallowed extension',
           (SELECT COUNT(*) FROM "TaskAttachments" a JOIN seeded s ON s."Id" = a."TaskId"
             WHERE a."FileType" NOT IN ('.pdf', '.docx', '.xlsx', '.jpg', '.png'))
    UNION ALL SELECT 'Recommendation on non-completed task / wrong coordinator / non-assignee',
           (SELECT COUNT(*) FROM "Recommendations" r JOIN seeded s ON s."Id" = r."TaskId"
             WHERE s."Status" <> 3 OR r."CoordinatorId" <> s."CreatedById"
                OR NOT EXISTS (SELECT 1 FROM "TaskAssignments" a WHERE a."TaskId" = s."Id" AND a."AssignedUserId" = r."AssigneeId"))
    UNION ALL SELECT 'Recommendation not after completion',
           (SELECT COUNT(*) FROM "Recommendations" r JOIN seeded s ON s."Id" = r."TaskId" WHERE r."CreatedAt" <= s."UpdatedAt")
) x;

-- Users created in the last day (expect none from this run: the tool never creates users).
SELECT '5. Users created in the last 24 hours (informational)' AS check_name, COUNT(*) AS value
FROM "Users" WHERE "CreatedAt" > now() - interval '24 hours';

ROLLBACK;
