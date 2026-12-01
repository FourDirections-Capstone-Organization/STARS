# Implementation Plan: DMS Delivery Analytics Driver Name Resolution, POD Persistence & Backend Performance Optimization

**Status:** DRAFT — AWAITING FINAL USER APPROVAL TO EXECUTE (Do Not Code Yet)  
**Scope:**
1. **STARS Backend (`backend/**`, `backend/Tests/**`)** — Schema & index hardening (`DmsDeliveryPerformance.DriverName`, `TaskAttachment.FilePath` text), Defect 1 & Defect 2 root-cause fixes, and backend query/payload/caching optimizations.
2. **STARS Frontend (`frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`, `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `frontend/src/test/**`)** — **ONLY** the 3 approved call-pattern optimizations (`FE-OPT-1`, `FE-OPT-2`, `FE-OPT-3`) to eliminate redundant network round-trips when calling the optimized backend.

**Target Documentation Deliverables:**
- Active Plan: `docs/DMS_DELIVERY_ANALYTICS_AND_POD_OPTIMIZATION_PLAN.md`
- Plan Archive Target (after verification): `docs/archive/plans/dms-analytics-and-pod-optimization.md`
- Comprehensive Final Report (after verification): `docs/reports/DMS_DELIVERY_ANALYTICS_AND_POD_OPTIMIZATION_REPORT.md`

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Point | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-dms-analytics-pod-fix` | `feature/dms-analytics-and-pod-optimization` | `step-1-*` .. `step-6-*` |

---

## 1. Guardrails & Execution Rules

- **Strict Scope Discipline:** Modify **only** `backend/**`, `backend/Tests/**`, and the exact 3 approved frontend call-pattern optimizations (`FE-OPT-1`, `FE-OPT-2`, `FE-OPT-3`) in `DmsDeliveryTab.tsx` and `OpAdmin_Dashboard.tsx` (plus their Vitest tests and `docs/**` plan/reports). Zero UI layout redesigns or unrelated frontend edits.
- **Straightforward & Performance-Optimal Code:** Keep changes minimal, cohesive, and directly inside existing `DmsIntegration` models, DTOs, `DmsIntegrationService.cs`, `AppDbContext.cs`, `DatabaseStartupDdl.cs`, `DmsDeliveryTab.tsx`, and `OpAdmin_Dashboard.tsx`. **Zero new NuGet or NPM packages**, no overengineered abstractions, and no unnecessary dependencies.
- **Preserve All Existing Security Controls (`SEC-01` – `SEC-21`):**
  - Maintain `CryptographicOperations.FixedTimeEquals` API key validation on all M2M endpoints (`/api/integration/dms/*`).
  - Maintain strict RBAC enforcement on `GET /api/dms-integration/tasks/{taskId}/pod`, `GET /api/dms-integration/tasks/{taskId}/pod/download`, and `GET /api/integration/dms/performance-summary` (`SEC-05` / `SEC-15`).
  - Validate POD data URI / remote URL content types safely (prevent arbitrary SSRF or non-image/PDF execution in inline preview).
  - Never log API keys, credentials, or raw base64 payloads (`SEC-18`).
- **Git Branching Discipline:**
  - Fetch `origin/refactoring/bug-fix` and create/push backup branch `backup/refactoring-bug-fix-before-dms-analytics-pod-fix` before any code edits.
  - Branch `feature/dms-analytics-and-pod-optimization` from `origin/refactoring/bug-fix`.
  - Implement each step on its own `step-N-<short-name>` branch, run tests before committing, push step/feature branches to `origin`, and merge into `feature/dms-analytics-and-pod-optimization`.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification, regression, security, and performance gates, and the user approves promotion.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report detailing the errors and root cause, and present it to the user so a dedicated fix session can be started instead of retrying endlessly.
- **Archival & Final Reporting:** After all phases pass and every checkbox is ticked:
  1. Archive this plan to `docs/archive/plans/dms-analytics-and-pod-optimization.md`.
  2. Write a comprehensive report to `docs/reports/DMS_DELIVERY_ANALYTICS_AND_POD_OPTIMIZATION_REPORT.md` detailing all created/modified files, root causes fixed, regression test results, performance benchmark deltas, security audit verification, and QA defect verification.
  3. Promote/push to `origin/refactoring/bug-fix` with the verified backup point in place.

---

## 2. QA Defects & Forensic Root-Cause Investigation

### QA Defect Summary

| Defect | QA Description & Repro Steps | Observed Symptom (QA Screenshots 1–4) |
| :--- | :--- | :--- |
| **Defect 1: Delivery Analytics Driver Names** | *"On the reports tab (Delivery Analytics), the name of the driver must be displayed not only their employee number. In this case, some driver has their name displayed while some is not, there is also an instance that the report says 'unassigned'."*<br/>**Repro:** Login as Coordinator/Manager -> Reports -> Delivery Analytics -> Scroll down to driver/courier names -> Click any record. | Dropdown & Completion Records table display raw IDs (`DRV-001`, `EMP-008`, `EMP-010`, `EMP-012`, `EMP-009`, `EMP-003`) and `Field Courier` / `Unassigned` instead of driver full names. |
| **Defect 2: Delivery Tracking (DMS) POD & Courier Name** | *"Uploaded POD from the DMS must also be visible in the STARS. The name of the driver/courier should be on the task/order details."*<br/>**Repro:** Login as Coordinator/Manager -> Delivery Management System -> Delivery Tracking (DMS) -> Open any completed delivery -> Observe POD & driver/courier detail. | Completed delivery (`WB-2026-723862`, `Delivered (POD)`, `DMS Order #129`) shows `ASSIGNED COURIER: Auto-assigned by DMS pool` and **no visible POD document/image**. |

### End-to-End Integration Flow & Failure Points

Per `api-integration-tests/test-stars-dms-e2e.mjs` (Integrations 2 & 3), DMS sends:
- **Integration 2 (`POST /api/integration/dms/status`):** `driverId`, `driverName`, `podImage` / `podUrl`, `status`, `dmsStatus`, `waybillNo`, `starsTaskId`, recipient/address metadata.
- **Integration 3 (`POST /api/integration/dms/performance-batch`):** `records[].driverId`, `records[].driverName`, `records[].waybillNo`, `records[].starsTaskId`, `completedAt`, `slaTargetAt`, `isOnTime`.

```mermaid
flowchart TD
    DMS["DMS Cloud API<br/>(Integration 2 & 3)"]
    DMS -->|"POST /api/integration/dms/status<br/>(driverId, driverName, podImage/podUrl)"| W1["ProcessStatusUpdateAsync"]
    DMS -->|"POST /api/integration/dms/performance-batch<br/>(driverId, driverName)"| W2["ProcessPerformanceBatchAsync"]

    W1 -->|"RC-1: TaskAttachments.FilePath is varchar(500)<br/>Base64 POD > 500 chars throws PG 22001!"| DB1[("TaskAttachments")]
    W1 -->|"RC-2: UploadedById = Guid.Empty<br/>violates FK_TaskAttachments_Users"| DB1
    W1 -->|"RC-5: Placeholder CourierFullName not overwritten;<br/>writes 'Field Courier' into DmsDeliveryPerformances"| DB2[("TaskDeliveryDetails")]

    W2 -->|"RC-3: DmsDeliveryPerformances has NO DriverName column<br/>rec.DriverName is DROPPED!"| DB3[("DmsDeliveryPerformances")]

    DB2 & DB3 -->|"RC-4: Case-sensitive PG IN() + misses extraDetails drivers<br/>+ no short-lived cache + unbounded query"| API1["GET /api/integration/dms/performance-summary"]
    DB1 & DB2 -->|"RC-6: SyncDeliveryStatusForTaskAsync early-return skips<br/>driverUser & podAttachment when Delivered"| API2["POST /api/dms-integration/tasks/{id}/sync"]
    DB1 & DB2 -->|"RC-7: GetAllDeliveriesAsync loads full User & TaskAttachment<br/>(including multi-MB base64 FilePath) & omits PodFileName/PodUploadedBy"| API3["GET /api/dms-integration/deliveries"]
```

### Detailed Root-Cause Matrix (8 Backend Root Causes)

| ID | Linked Defect | Exact File & Line(s) | Root Cause & Performance/Functional Impact |
| :--- | :--- | :--- | :--- |
| **RC-1** | **Defect 2 (CRITICAL)** | `backend/Models/TaskAttachment.cs:17-18`, `AppDbContextModelSnapshot.cs:1234-1237` | `TaskAttachment.FilePath` is `character varying(500)`. Any real base64 POD photo (`data:image/jpeg;base64,...`, 20KB–500KB) or long Azure Blob SAS URL (>500 chars) **fails PostgreSQL insert with error `22001`**. `test-stars-dms-e2e.mjs` only passed because its synthetic 1x1 pixel PNG is 116 chars (<500). In `GetOrFetchPodAttachmentAsync`, the exception is caught and returns `null`, silently hiding the POD! |
| **RC-2** | **Defect 2 (HIGH)** | `DmsIntegrationService.cs:856, 2125` | `TaskAttachments.UploadedById` has a required FK to `Users`. `ProcessStatusUpdateAsync` sets `UploadedById = detail.Task?.CreatedById ?? Guid.Empty`, and `GetOrFetchPodAttachmentAsync` can fall back to `Guid.Empty`, causing FK violations when `detail.Task` is null or `CreatedById` is empty. Also, `GetTaskPodAsync` (lines 1936–1940) displays `uploader` (the Coordinator who created the task) instead of the actual driver/courier. |
| **RC-3** | **Defect 1 (CRITICAL)** | `backend/Models/DmsDeliveryPerformance.cs`, `DmsIntegrationService.cs:1007-1037` | `DmsDeliveryPerformance` has **no `DriverName` column**. `ProcessPerformanceBatchAsync` drops `rec.DriverName` whenever no matching `TaskDeliveryDetail` exists (or when `CourierFullName` already holds a placeholder like `"Unassigned"` or `"EMP-010"`). DMS-only drivers (e.g., `DRV-001`) or drivers not matching STARS `Users.EmployeeNumber` lose their names permanently. |
| **RC-4** | **Defect 1 (HIGH)** | `DmsIntegrationService.cs:419-421, 890-892, 1102-1104, 1136-1223` | Four compounding bugs in `GetPerformanceSummaryAsync` & status/order sync:<br/>1. Hardcoded `"Field Courier"` string is written into `DmsDeliveryPerformances.DriverId`, causing UI to render `Field Courier` or `Unassigned`.<br/>2. PostgreSQL `Where(u => distinctDriverIds.Contains(u.EmployeeNumber))` is **case-sensitive** (e.g., `emp-010` misses `EMP-010`).<br/>3. `extraDetails` (lines 1172–1196) is fetched **after** `driverUsers`, so any `CourierEmployeeId` discovered in `extraDetails` is never resolved against `Users`.<br/>4. Filtering by `?driverId=` uses case-sensitive equality and misses records whose `CourierEmployeeId` lives on `TaskDeliveryDetails`. |
| **RC-5** | **Defect 1 & 2 (HIGH)** | `DmsIntegrationService.cs:704-860, 1031-1037` | `ProcessStatusUpdateAsync` and `ProcessPerformanceBatchAsync` only backfill `CourierFullName` when `string.IsNullOrWhiteSpace(detail.CourierFullName)`. If `CourierFullName` was previously saved as `"Unassigned"`, `"Field Courier"`, or an employee ID (`"EMP-010"`), real driver names from DMS webhooks/batches are ignored. Similarly, `ProcessStatusUpdateAsync` ignores a newly uploaded POD if a prior `TaskAttachment` exists, and `DmsStatusWebhookDTO` lacks common DMS aliases (`courierName`, `driverFullName`, `podImageUrl`, `proofOfDelivery`, `proofOfDeliveryUrl`). |
| **RC-6** | **Defect 2 (HIGH)** | `DmsIntegrationService.cs:495-518` | `SyncDeliveryStatusForTaskAsync` returns early when status is `Delivered`/`Completed` with `MapToDTO(detail)` (**passing `driverUser = null, podAttachment = null`**). Clicking "Sync with DMS" on a completed delivery returns `podUrl = null` and un-resolved courier name, and refuses to call DMS to backfill missing POD or missing courier name! |
| **RC-7** | **Defect 2 & Perf (HIGH)** | `DmsIntegrationService.cs:1251-1373`, `DmsIntegrationDTOs.cs:374-414` | `GetAllDeliveriesAsync` (polled every 8 seconds by `DmsDeliveryTab`):<br/>1. Loads **full `User` rows** (`SELECT * FROM Users` including password hashes/tokens) instead of projecting 5 columns.<br/>2. Loads **full `TaskAttachment` rows including `FilePath`** — transferring multi-megabyte base64 POD images from PostgreSQL on every 8-second poll just to check existence and `CreatedAt`!<br/>3. Loads **full `Task` entities** via `.Include(d => d.Task)` and full `[Pre-Delivery]` `Task` rows.<br/>4. `DmsDeliveryItemDTO` omits `PodFileName` and `PodUploadedBy` even though the frontend `DmsDeliveryItem` interface already expects them. |
| **RC-8** | **Perf (HIGH)** | `DmsIntegrationService.cs:1056-1249, 2079-2160` | 1. `GetOrFetchPodAttachmentAsync` fires a synchronous 10s-timeout outbound HTTP request to DMS on **every** `GET /delivery-details` and `GET /pod` when no local POD exists — even for `Pending` / `In Transit` deliveries that cannot have a POD yet, and without negative/short-TTL caching.<br/>2. `GetOrFetchPodAttachmentAsync` only checks `/api/delivery-orders/track?waybill=...` (and ignores `driverName`/`driverId` if returned) rather than also checking `/api/integration/stars/delivery-orders/{taskId}` when needed.<br/>3. `GetPerformanceSummaryAsync` has no short-lived `IMemoryCache` caching and queries unbounded `TaskDeliveryDetails` rows with 2 separate DB round-trips. |

---

## 3. Performance-Optimal Backend Solution Architecture

To keep the solution **fast, straightforward, and free of overengineering**, we apply 4 clean, targeted backend improvements:

1. **Schema & Startup DDL Hardening (Idempotent & Safe for Production PostgreSQL):**
   - Add `DriverName` (`varchar(200)`, nullable) to `DmsDeliveryPerformance` (`backend/Models/DmsDeliveryPerformance.cs`) + EF Core migration + idempotent `ALTER TABLE` in `DatabaseStartupDdl.cs`.
   - Widen `TaskAttachment.FilePath` from `[MaxLength(500)]` to unbounded `text` (remove `[MaxLength(500)]` on `TaskAttachment.FilePath` + EF migration + idempotent `ALTER TABLE "TaskAttachments" ALTER COLUMN "FilePath" TYPE text` in `DatabaseStartupDdl.cs`).
   - Add targeted non-blocking indexes (`IX_DmsDeliveryPerformances_StarsTaskId`, `IX_TaskDeliveryDetails_CourierEmployeeId`, `IX_TaskAttachments_TaskId_CreatedAt`) in `AppDbContext.cs` & `DatabaseStartupDdl.cs`.

2. **Unified, Clean Driver Name & POD Helper Logic inside `DmsIntegrationService.cs`:**
   - Add a small private helper `IsPlaceholderDriverValue(string? val)` (matches null/empty, `"Unassigned"`, `"Field Courier"`, `"Auto / Pool"`, or raw ID patterns matching `CourierEmployeeId`) so placeholder values are consistently treated as "needs resolution" across `UpsertDeliveryDetailAsync`, `ProcessStatusUpdateAsync`, `ProcessPerformanceBatchAsync`, `SyncDeliveryStatusForTaskAsync`, `GetPerformanceSummaryAsync`, and `GetAllDeliveriesAsync`.
   - Normalize case-insensitive batch user lookups in PostgreSQL using `EF.Functions.ILike` or normalized uppercase/lowercase comparison (`u.EmployeeNumber.ToLower()`) in a single query **after** collecting all candidate driver IDs (including `extraDetails`), eliminating both case-mismatch misses and secondary lookups.
   - Add clean setter aliases on `DmsStatusWebhookDTO` and `DmsPerformanceRecordDTO` (`courierName`, `driverFullName`, `podImageUrl`, `proofOfDelivery`, `proofOfDeliveryUrl`) and add `PodFileName` & `PodUploadedBy` to `DmsDeliveryItemDTO`.
   - Fix `UpsertPodAttachmentAsync` helper: always resolve a valid non-empty `UploadedById` (preferring matched driver's `User.Id`, then `task.CreatedById`, then first active user), update `FilePath` if a newer/valid POD arrives from DMS, and compute `FileSize` accurately for base64 data URIs.
   - Fix `GetTaskPodAsync` uploader display: prefer resolved courier/driver full name (`CourierFullName` / `driverUser`) for DMS PODs rather than `task.CreatedById` (the Coordinator who created the task).

3. **Smart Delivered-Order Backfill & Zero-Waste POD Fetching:**
   - In `SyncDeliveryStatusForTaskAsync`: when already `Delivered`/`Completed`, only short-circuit if **both** a resolved non-placeholder `CourierFullName` **and** a local POD attachment already exist; even when short-circuiting, load `driverUser` and lightweight POD metadata so `MapToDTO(detail, driverUser, podAttachment)` returns complete courier + POD data. If either POD or courier name is missing, proceed to query DMS and backfill both.
   - In `GetOrFetchPodAttachmentAsync`:
     - Only call DMS outbound when the delivery is in a POD-eligible status (`Delivered`, `Completed`, `Out for Delivery`, or unknown/syncing) — never waste outbound HTTP calls for `Pending` / `Assigned` orders.
     - Use a short 30-second negative-result `IMemoryCache` entry (`dms_pod_miss:{taskId}`) to prevent duplicate concurrent outbound DMS calls from simultaneous `/pod` + `/delivery-details` requests (invalidated immediately when `ProcessStatusUpdateAsync` or `SyncDeliveryStatusForTaskAsync` receives a POD).
     - When DMS returns order data, also backfill missing `CourierEmployeeId` / `CourierFullName` on `TaskDeliveryDetail` if present in the response.

4. **Query Projections & Short-Lived Caching (Zero Over-Fetching):**
   - In `GetAllDeliveriesAsync`:
     - Project `TaskDeliveryDetails` + `Task` to only the required scalar fields (drop `.Include(d => d.Task)`).
     - Project `Users` to `{ EmployeeNumber, FirstName, LastName, IsActive, IsDeactivated }` (never `SELECT * FROM Users`).
     - Project `TaskAttachments` to `{ TaskId, FileName, CreatedAt, UploadedById }` — **explicitly excluding `FilePath`** so multi-MB base64 POD strings are never transferred on list polls!
     - Project `[Pre-Delivery]` tasks to `{ Id, Title, Description, TaskNumber, Status, CreatedAt, Deadline, RevisedDeadline }`.
   - In `GetPerformanceSummaryAsync`:
     - Combine `TaskDeliveryDetails` lookup cleanly, cap `deliveredDetails` (`OrderByDescending` + `Take(500)`), resolve all driver IDs in **1 case-insensitive batch `Users` query**, and cache the unfiltered summary in `IMemoryCache` for 15 seconds (invalidated immediately on `ProcessPerformanceBatchAsync`, `ProcessStatusUpdateAsync`, and `SyncDeliveryStatusForTaskAsync`).
     - Stop writing `"Field Courier"` into `DmsDeliveryPerformances.DriverId` (use `null` when unassigned, and display `"Unassigned"` consistently only when neither `DriverId` nor `DriverName` exists).

---

## 4. Approved Frontend Call-Pattern Optimizations (In Scope — Phase 5)

Scanning `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`, `DeliveryAnalyticsCharts.tsx`, and `TaskView.tsx` confirmed that the UI components for displaying driver names and POD previews/downloads are already wired, and identified **3 call-pattern optimizations** now included in **Phase 5**:

| Optimization ID | File(s) & Location | Current Frontend Behavior | Planned Optimization & Impact |
| :--- | :--- | :--- | :--- |
| **UI Wiring Check** | `DmsDeliveryTab.tsx:1875-1913, 2066-2150`<br/>`OpAdmin_Dashboard.tsx:8384-8392, 8585-8760`<br/>`TaskView.tsx:1194-1250` | Both **Delivery Analytics** (`driverName`, `driverId`) and **Delivery Tracking / TaskView** (`courierFullName`, `podUrl`, `podFileName`, `podUploadedAt`, `podUploadedBy`) already render driver names and POD previews/downloads. | Preserved untouched; no visual or layout changes needed. |
| **FE-OPT-1** | `DmsDeliveryTab.tsx:236, 493, 589, 1014, 1104` | Calls `GET /api/dms-integration/pending-orders` in parallel with `GET /api/dms-integration/deliveries` and `GET /api/dms-integration/tasks/{id}/delivery-details` on every mount, click, sync, and **8-second poll**. | **Remove redundant `/pending-orders` calls** where `GET /api/dms-integration/deliveries` already returns merged pending orders from the backend (keep `/pending-orders` strictly in the fallback path when `/deliveries` fails). Cuts network requests by **33–50%** per load/poll. |
| **FE-OPT-2** | `DmsDeliveryTab.tsx:233-237, 490-494, 1011-1015, 1101-1105` | Calls `GET /api/dms-integration/tasks/{id}/pod` AND `GET /api/dms-integration/tasks/{id}/delivery-details` simultaneously on every row click, sync, and 8-second poll. | **Fetch `/delivery-details` first** (which already includes `podUrl`, `podFileName`, `podUploadedAt`, `podUploadedBy`), and only call `GET /pod` as a fallback if the delivery is in a POD-eligible status (`Delivered`/`Completed`) and `delivery-details` did not return `podUrl`. Eliminates 1 redundant API call per click/poll. |
| **FE-OPT-3** | `OpAdmin_Dashboard.tsx:5732-5756` | `augmentDmsRecords()` fires **3 extra API calls** (`/deliveries`, `/pending-orders`, `/api/User?pageSize=200`) whenever *any* record has `isDriverIdPlaceholder(driverName) === true` — including genuinely `"Unassigned"` records. | **Skip enrichment for genuinely `"Unassigned"` records** (when both `driverId` and `driverName` are `"Unassigned"` or empty, and `starsTaskId` is present). Once the backend resolves all assigned drivers, `needsEnrichment` stays `false` and eliminates all 3 unnecessary API calls on Delivery Analytics load. |

---

## 5. Multi-Step Checkable Implementation Plan (Backend + Approved Frontend Optimizations)

### Phase 0: Git Hygiene, Backup Point & Baseline Verification
- [x] **Step 0.1:** Verify clean working state on `origin/refactoring/bug-fix` (`git fetch origin`, inspect uncommitted files, confirm no unintended edits).
- [x] **Step 0.2:** Create and push backup point `backup/refactoring-bug-fix-before-dms-analytics-pod-fix` from `origin/refactoring/bug-fix`.
- [x] **Step 0.3:** Create and push feature branch `feature/dms-analytics-and-pod-optimization` from `origin/refactoring/bug-fix`.
- [x] **Step 0.4:** Run baseline backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) and record baseline pass count & timing.

---

### Phase 1: Schema, Startup DDL & Indexing (`step-1-dms-schema-and-indexes`)
- [x] **Step 1.1:** Create branch `step-1-dms-schema-and-indexes` from `feature/dms-analytics-and-pod-optimization`.
- [x] **Step 1.2:** Update `backend/Models/DmsDeliveryPerformance.cs` to add `[MaxLength(200)] public string? DriverName { get; set; }`.
- [x] **Step 1.3:** Update `backend/Models/TaskAttachment.cs` to remove `[MaxLength(500)]` on `FilePath` (using unbounded `text` column so real base64 POD images and long SAS URLs never fail PostgreSQL `22001`).
- [x] **Step 1.4:** Update `backend/Data/AppDbContext.cs` to configure `TaskAttachment.FilePath` (`HasColumnType("text")` on Npgsql / unbounded) and add indexes:
  - `DmsDeliveryPerformance.StarsTaskId`
  - `TaskDeliveryDetail.CourierEmployeeId`
  - `TaskAttachment (TaskId, CreatedAt)`
- [x] **Step 1.5:** Generate EF Core migration `AddDmsDriverNameAndPodTextFilePath` and add idempotent DDL statements to `backend/Data/DatabaseStartupDdl.cs` (`ADD COLUMN IF NOT EXISTS "DriverName"`, `ALTER COLUMN "FilePath" TYPE text`, `CREATE INDEX IF NOT EXISTS ...`).
- [x] **Step 1.6:** Run `dotnet build` and `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit, push, and merge into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 2: Defect 2 Fix — Reliable POD Persistence, Courier Name Wiring & Delivered-Sync Backfill (`step-2-dms-pod-and-courier-wiring`)
- [x] **Step 2.1:** Create branch `step-2-dms-pod-and-courier-wiring` from `feature/dms-analytics-and-pod-optimization`.
- [x] **Step 2.2:** Update `backend/Models/DTOs/DmsIntegrationDTOs.cs`:
  - Add setter aliases on `DmsStatusWebhookDTO` (`CourierName`, `DriverFullName`, `PodImageUrl`, `ProofOfDelivery`, `ProofOfDeliveryUrl`).
  - Add `PodFileName` and `PodUploadedBy` to `DmsDeliveryItemDTO` (matching frontend contract).
- [x] **Step 2.3:** Add clean private helpers in `backend/Modules/DmsIntegration/DmsIntegrationService.cs`:
  - `IsPlaceholderDriverValue(string? value, string? employeeId = null)` to detect empty/`"Unassigned"`/`"Field Courier"`/raw-ID placeholders.
  - `UpsertPodAttachmentAsync(Guid taskId, string podCandidate, string? waybillNo, Guid? preferredUploaderId, Guid? taskCreatorId)` that:
    - Guarantees a valid non-empty `UploadedById` (never `Guid.Empty`).
    - Computes `FileSize` accurately for base64 data URIs.
    - Updates an existing POD attachment when DMS provides a newer/valid `FilePath`.
    - Invalidates any negative POD cache entry (`dms_pod_miss:{taskId}`).
- [x] **Step 2.4:** Fix `ProcessStatusUpdateAsync`:
  - Overwrite placeholder `CourierFullName` values when DMS sends a real `driverName` or when `Users` lookup succeeds (case-insensitive `EmployeeNumber` match).
  - Use `UpsertPodAttachmentAsync` so real base64/URL PODs persist reliably.
  - Persist `DriverName` and clean `DriverId` (no `"Field Courier"` hardcoding) when auto-syncing `DmsDeliveryPerformances`.
- [x] **Step 2.5:** Fix `SyncDeliveryStatusForTaskAsync`:
  - When status is `Delivered`/`Completed`, check if both a non-placeholder `CourierFullName` and a local POD attachment exist.
  - If both exist, return `MapToDTO(detail, driverUser, podAttachment)` (fixing the bug where `null, null` was returned).
  - If either POD or courier name is missing, query DMS (`/api/integration/stars/delivery-orders/{taskId}`) to backfill `CourierEmployeeId`, `CourierFullName`, and POD attachment cleanly.
- [x] **Step 2.6:** Fix `GetTaskPodAsync` & `GetOrFetchPodAttachmentAsync`:
  - In `GetTaskPodAsync`, prefer resolved courier/driver full name for `UploadedByName` (instead of the Coordinator who created the task).
  - In `GetOrFetchPodAttachmentAsync`, gate outbound DMS calls to POD-eligible statuses, add a 30s negative-result cache (`dms_pod_miss:{taskId}`) to prevent duplicate concurrent outbound calls, check both `podImage`/`podUrl`/`potImage`/`podImageUrl`/`proofOfDelivery`, and backfill missing `CourierEmployeeId`/`CourierFullName` if returned by DMS.
- [x] **Step 2.7:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit, push, and merge into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 3: Defect 1 Fix — Delivery Analytics Driver Name Persistence & Zero-Miss Resolution (`step-3-delivery-analytics-driver-names`)
- [ ] **Step 3.1:** Create branch `step-3-delivery-analytics-driver-names` from `feature/dms-analytics-and-pod-optimization`.
- [ ] **Step 3.2:** Update `ProcessPerformanceBatchAsync` in `DmsIntegrationService.cs`:
  - Persist `DriverName` directly on `DmsDeliveryPerformance` (insert & update when non-placeholder).
  - Normalize `DriverId` (treat `"Field Courier"` / blank as `null`).
  - Backfill `TaskDeliveryDetails.CourierEmployeeId` and `CourierFullName` whenever existing values are empty or placeholders.
  - Invalidate the short-lived `GetPerformanceSummaryAsync` cache key.
- [ ] **Step 3.3:** Refactor `GetPerformanceSummaryAsync` in `DmsIntegrationService.cs`:
  - Fetch `DmsDeliveryPerformances` and bounded `deliveredDetails` (`OrderByDescending` + `Take(500)`).
  - Fetch `extraDetails` for `missingWaybills` **BEFORE** querying `Users`, so every `CourierEmployeeId` from `DmsDeliveryPerformances`, `deliveredDetails`, AND `extraDetails` is included in a **single case-insensitive batch `Users` query** (`u.EmployeeNumber.ToLower()`).
  - Resolve `DriverName` in strict priority order:
    1. Matched STARS `Users` full name (`FirstName + LastName`) + `DriverIsActive`.
    2. Persisted `DmsDeliveryPerformance.DriverName` (non-placeholder).
    3. Persisted `TaskDeliveryDetail.CourierFullName` (non-placeholder).
    4. `DriverId` if present; otherwise `"Unassigned"` (never `"Field Courier"`).
  - Support case-insensitive `?driverId=` filtering matching both `DmsDeliveryPerformance.DriverId` and linked `TaskDeliveryDetail.CourierEmployeeId`.
  - Add 15-second `IMemoryCache` caching for unfiltered summaries (invalidated on writes).
- [ ] **Step 3.4:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit, push, and merge into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 4: Backend Query & Payload Performance Optimization (`step-4-dms-query-projections`)
- [ ] **Step 4.1:** Create branch `step-4-dms-query-projections` from `feature/dms-analytics-and-pod-optimization`.
- [ ] **Step 4.2:** Optimize `GetAllDeliveriesAsync` in `DmsIntegrationService.cs`:
  - Replace `.Include(d => d.Task)` with an explicit scalar `.Select(...)` projection.
  - Replace full `Users` entity load with a 5-column `.Select(u => new { u.EmployeeNumber, u.FirstName, u.LastName, u.IsActive, u.IsDeactivated })` using case-insensitive lookup.
  - Replace full `TaskAttachments` entity load with a lightweight `.Select(a => new { a.TaskId, a.FileName, a.CreatedAt, a.UploadedById })` — **excluding `FilePath` completely** so multi-MB base64 PODs are never fetched on list polls.
  - Populate `PodFileName` and `PodUploadedBy` on `DmsDeliveryItemDTO`.
  - Project `[Pre-Delivery]` tasks to only required scalar fields.
- [ ] **Step 4.3:** Optimize `GetDeliveryDetailAsync` & `GetTaskPodAsync`:
  - Use scalar projection for `Users` lookup (`EmployeeNumber` case-insensitive) and avoid loading `TaskAttachments.FilePath` when only metadata is needed (load `FilePath` only in `DownloadTaskPodAsync`).
- [ ] **Step 4.4:** Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, commit, push, and merge into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 5: Approved Frontend Call-Pattern Optimizations (`step-5-frontend-dms-call-optimizations`)
- [ ] **Step 5.1:** Create branch `step-5-frontend-dms-call-optimizations` from `feature/dms-analytics-and-pod-optimization`.
- [ ] **Step 5.2 (`FE-OPT-1`):** Optimize `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`:
  - Remove redundant `GET /api/dms-integration/pending-orders` calls from `fetchDeliveries` (when `/api/dms-integration/deliveries` succeeds), `fetchPodAndDetail`, 8-second detail polling, and `handleSyncSelected` — keeping `/pending-orders` strictly in the fallback branch if `/deliveries` fails.
  - Preserve all existing metadata fields (`itemCount`, `taskType`, `packageType`, `weight`, `dmsFailureReason`, `courierFullName`, `podUrl`, etc.) returned by the backend.
- [ ] **Step 5.3 (`FE-OPT-2`):** Optimize `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`:
  - In `fetchPodAndDetail`, 8-second detail polling, and `handleSyncSelected`, call `GET /api/dms-integration/tasks/{taskId}/delivery-details` first and hydrate `podData` directly from `ddData.podUrl` / `podFileName` / `podUploadedAt` / `podUploadedBy` when present.
  - Only call `GET /api/dms-integration/tasks/{taskId}/pod` if `delivery-details` did not return `podUrl` and the shipment is in a POD-eligible status (`Delivered`/`Completed`) — preserving 403 RBAC error handling and POD preview/download behavior.
- [ ] **Step 5.4 (`FE-OPT-3`):** Optimize `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`:
  - In `augmentDmsRecords()`, treat genuinely unassigned records (where `driverId` is empty or `"Unassigned"` and `driverName` is empty or `"Unassigned"`) with a valid `starsTaskId` as already resolved so `needsEnrichment` does not trigger the 3-endpoint burst (`/deliveries`, `/pending-orders`, `/api/User?pageSize=200`).
- [ ] **Step 5.5:** Add/update Vitest unit tests in `frontend/src/test/` verifying `FE-OPT-1`, `FE-OPT-2`, and `FE-OPT-3` (asserting redundant API calls are eliminated while courier names and POD preview/download continue to render accurately).
- [ ] **Step 5.6:** Run `npm --prefix frontend test` and `npm --prefix frontend run build`, commit, push, and merge into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 6: Comprehensive Unit, Regression, Security & Performance Testing (`step-6-verification-tests`)
- [ ] **Step 6.1:** Create branch `step-6-verification-tests` from `feature/dms-analytics-and-pod-optimization`.
- [ ] **Step 6.2:** Add targeted backend unit/integration tests in `backend/Tests/DmsIntegration/DmsIntegrationTests.cs`:
  - **Defect 1 tests:**
    - `ProcessPerformanceBatch` persists `DriverName` for DMS-only drivers (`DRV-001`) even without a `TaskDeliveryDetail` or STARS `User` row.
    - `GetPerformanceSummary` resolves `Users` case-insensitively (`emp-010` -> `EMP-010` full name) and resolves drivers discovered via `extraDetails`.
    - `GetPerformanceSummary` never emits `"Field Courier"` and cleanly returns `"Unassigned"` only when no driver ID or name exists.
    - `GetPerformanceSummary` cache returns fast hit and invalidates immediately after `ProcessPerformanceBatchAsync` / `ProcessStatusUpdateAsync`.
  - **Defect 2 tests:**
    - `ProcessStatusUpdateAsync` persists realistic large base64 POD (>5,000 chars) and updates existing POD when re-uploaded, with valid non-empty `UploadedById`.
    - `SyncDeliveryStatusForTaskAsync` on already-`Delivered` task returns `CourierFullName` and `PodUrl`/`PodFileName`, and backfills from DMS if POD or courier name is missing.
    - `GetAllDeliveriesAsync` returns `CourierFullName`, `PodUrl`, `PodFileName`, and `PodUploadedBy` without loading `FilePath` blobs.
    - `GetTaskPodAsync` returns driver/courier name as `UploadedByName` (not Coordinator creator) and enforces RBAC (403 for unauthorized employee, 200 for Coordinator/Manager/assigned courier).
- [ ] **Step 6.3:** Run full backend regression suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) — target: **100% pass, 0 failures**.
- [ ] **Step 6.4:** Run full frontend Vitest regression suite (`npm --prefix frontend test`) and production build (`npm --prefix frontend run build`) — target: **100% pass, 0 errors**.
- [ ] **Step 6.5:** Run Security Audit verification:
  - Verify all RBAC / BOLA / API-key / MIME-type / logging hygiene tests pass (`SEC-01` – `SEC-21` regression checks).
  - Verify `POST /api/integration/dms/*` rejects missing/invalid `X-Api-Key` (401), `GET /pod` & `/pod/download` enforce task RBAC (403/404), and no sensitive data or base64 blobs are logged.
- [ ] **Step 6.6:** Run Performance Benchmarks:
  - Run `scripts/perf-test-runner.mjs` (and targeted benchmark measurements on `GET /api/dms-integration/deliveries`, `GET /api/integration/dms/performance-summary`, and `GET /api/dms-integration/tasks/{id}/delivery-details`) and compare before vs. after latency, throughput, DB query efficiency, and frontend network call counts.
- [ ] **Step 6.7:** Verify both QA defects are completely resolved (local API verification + `api-integration-tests/test-stars-dms-e2e.mjs` E2E verification for Integrations 2 & 3).
- [ ] **Step 6.8:** Commit, push, and merge `step-6-verification-tests` into `feature/dms-analytics-and-pod-optimization`.

---

### Phase 7: Archival, Comprehensive Report & Gated Production Promotion
- [ ] **Step 7.1:** Tick all completed checkboxes in this plan and archive it to `docs/archive/plans/dms-analytics-and-pod-optimization.md`.
- [ ] **Step 7.2:** Create comprehensive completion report at `docs/reports/DMS_DELIVERY_ANALYTICS_AND_POD_OPTIMIZATION_REPORT.md` including:
  - Executive summary & root causes resolved
  - Full inventory of created/modified files (Backend + Frontend)
  - Regression test results (Backend `dotnet test` + Frontend `npm test`)
  - Security audit verification summary (`SEC-01` – `SEC-21`)
  - Performance benchmark before-vs-after metrics (Backend + Frontend round-trip reduction)
  - QA Defect 1 & Defect 2 verification evidence
- [ ] **Step 7.3:** Confirm backup point `backup/refactoring-bug-fix-before-dms-analytics-pod-fix` exists on `origin`, merge `feature/dms-analytics-and-pod-optimization` into `refactoring/bug-fix`, and push to `origin/refactoring/bug-fix` (after user sign-off).
