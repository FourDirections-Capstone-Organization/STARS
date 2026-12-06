# Implementation Plan: Task & Announcement Attachment Download Fix & Fullstack Performance Optimization

> **Status:** Planned — Awaiting Approval to Execute  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-attachment-download-fix`  
> **Feature Branch:** `fix/attachment-download-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_REPORT.md`

---

## 1. Root Cause Investigation & Architecture Audit

A fullstack audit of the STARS attachment pipeline across **Task Attachments**, **Announcement Attachments**, and **Task Comment Attachments** identified **five interconnected defects** and **four performance bottlenecks**.

### Root Causes of Download Failures

#### Root Cause 1 — Announcement Frontend Runtime Crash & Unauthenticated Download (`AnnouncementDetailModal.tsx`, `AnnouncementsTab.tsx`)
- Both [AnnouncementDetailModal.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/AnnouncementsTab/AnnouncementDetailModal.tsx#L234-L238) and [AnnouncementsTab.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/AnnouncementsTab/AnnouncementsTab.tsx#L358-L362) import `api` from [frontend/src/api.ts](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/api.ts) and execute:
  ```ts
  const baseUrl = api.defaults.baseURL || '';
  const downloadUrl = `${baseUrl}/api/Announcement/${id}/attachment`;
  window.open(downloadUrl, '_blank');
  ```
- **Failure 1 (Immediate JS Crash):** `api` in `frontend/src/api.ts` is a plain wrapper object (`{ get, post, put, patch, delete, upload, uploadPut }`), **not** an Axios instance. `api.defaults` is `undefined`, throwing an uncaught `TypeError: Cannot read properties of undefined (reading 'baseURL')` on click.
- **Failure 2 (401 Unauthorized):** Even if `baseUrl` resolved, `window.open(downloadUrl, '_blank')` issues a bare browser GET without the `Authorization: Bearer <token>` header. Because [AnnouncementController.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/AnnouncementController.cs#L14) enforces `[Authorize]`, the request is rejected with `401 Unauthorized`.
- **UX Gap:** Neither component displays loading feedback, download error messages, or an inline preview (`View`) option for announcement PDFs/images.

#### Root Cause 2 — Ephemeral Local Filesystem Storage Wiped Across Deployments & Restarts (`AttachmentService.cs`, `AnnouncementService.cs`, `TaskCommentService.cs`)
- [AttachmentService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/AttachmentService.cs#L53-L70), [AnnouncementService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/Notifications/AnnouncementService.cs#L105-L118), and [TaskCommentService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/TaskCommentService.cs#L58-L99) write uploaded files to `Path.Combine(Directory.GetCurrentDirectory(), "uploads", ...)` and store the **machine-specific absolute path** in PostgreSQL (`TaskAttachments.FilePath`, `Announcements.AttachmentFilePath`, `TaskCommentAttachments.FilePath`).
- In production ([.github/workflows/main_STARS.yml](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/.github/workflows/main_STARS.yml#L65-L71)), every `azure/webapps-deploy@v3` deployment replaces the application root (`Directory.GetCurrentDirectory()`), and [docker-compose.yml](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docker-compose.yml#L23-L38) mounts no persistent volume for `/app/uploads`.
- Consequently, any Task Attachment or Announcement Attachment uploaded prior to a deployment, container rebuild, or environment switch fails `System.IO.File.Exists(attachment.FilePath)` and returns **HTTP 404 (`"File not found on disk"` / `"Attachment not found"`)** even though the database record still exists and displays in the UI.

#### Root Cause 3 — Task Attachment BOLA Edge Cases Causing False `403 Forbidden` (`AttachmentService.cs`)
- [AttachmentService.CanUserAccessAttachmentAsync](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/AttachmentService.cs#L177-L214) checks `Manager`, `UploadedById`, `Task.CreatedById`, `Task.Assignments`, and `user.DepartmentId == task.AssignedDepartmentId`.
- It omits two legitimate access paths present in STARS:
  1. **Team-scoped tasks** (`task.TeamId != null`): members of the assigned team are denied if `AssignedDepartmentId` is null or differs.
  2. **Coordinator department oversight on Individual-scoped tasks**: if a task has `AssignedDepartmentId == null` (e.g., created by a Manager or DMS/FOMS integration and assigned directly to an employee in the Coordinator's department), the department Coordinator can view the task on their board but receives `403 Forbidden` when downloading its attachment.
- Conversely, [AnnouncementController.DownloadAttachment](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/AnnouncementController.cs#L56-L64) performs **no targeted-audience check**, inconsistent with `AcknowledgeAsync` and `AddCommentAsync`.

#### Root Cause 4 — Hardcoded MIME Type, Missing CORS Header Exposure & Opaque Blob Error Handling
- [AttachmentController.GetById](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/AttachmentController.cs#L83) and [TaskCommentController.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/TaskCommentController.cs#L79) hardcode `"application/octet-stream"` instead of returning accurate MIME types (`.pdf`, `.png`, `.jpg`, `.docx`, `.xlsx`).
- [Program.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Program.cs#L36-L42) CORS policy `"AllowFrontend"` does not call `.WithExposedHeaders("Content-Disposition")`, hiding download filename metadata on cross-origin requests (Vercel frontend → Azure backend).
- In [TaskView.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/TaskView/TaskView.tsx#L1934) and [OpEmployee_Dashboard.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx#L530), `responseType: 'blob'` error responses are swallowed without parsing the server's JSON error body (`403` vs `404` vs `401`), making diagnosis impossible for users.

#### Root Cause 5 — Premature `URL.revokeObjectURL` in Task Comment Downloads (`TaskComments.tsx`)
- [TaskComments.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/TaskComments/TaskComments.tsx#L384-L390) calls `URL.revokeObjectURL(objectUrl)` synchronously right after `a.click()`, which can cancel or corrupt downloads in Chromium browsers before the download stream begins.

---

### Performance Bottlenecks Identified

1. **Double/Triple DB Round-Trips & Entity Tracking on Task Attachment Download (`AttachmentController.cs` + `AttachmentService.cs`):**
   - `GetById` calls `CanUserAccessAttachmentAsync` (loads `TaskAttachment` + `Task` + `Assignments` + `User` with change tracking) and then calls `GetByIdAsync` (queries `TaskAttachments` a second time). Consolidating into a single `.AsNoTracking()` authorization + retrieval flow cuts DB round-trips from 3 down to 1 (or 2 max when department/team fallback check is needed).
2. **Large-Object-Heap (LOH) Buffering on Disk Fallback (`AttachmentController.cs`, `AnnouncementService.cs`, `TaskCommentController.cs`):**
   - `File.ReadAllBytesAsync(...)` buffers up to 20 MB per concurrent download onto the .NET LOH. Streaming disk fallbacks with `PhysicalFile(..., enableRangeProcessing: true)` or `FileStreamResult` avoids unnecessary heap allocations.
3. **2N+1 Query Pattern in `AnnouncementService.GetActiveAsync` ([AnnouncementService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/Notifications/AnnouncementService.cs#L221-L257)):**
   - Inside `foreach (var a in announcements)`, two separate queries (`AnnouncementAcknowledgments` and `AnnouncementComments`) run **per announcement**. Batching by `announcementIds` reduces `1 + 2N` queries to **3 total queries** with `.AsNoTracking()`.
4. **Duplicate Frontend Network Downloads (View → Download):**
   - In `TaskView.tsx` and `OpEmployee_Dashboard.tsx`, clicking **View** downloads the full file blob, and clicking **Download** inside the preview modal re-downloads the entire file over the network a second time. A lightweight, bounded in-memory blob cache keyed by endpoint URL makes repeated View/Download instant (`0 ms` network latency).

---

## 2. Proposed Performance-Optimal Fullstack Solution

All changes are intentionally **minimal, direct, and dependency-free** (no external blob-storage SDKs or new npm packages required):

### Backend Architecture & Optimizations
1. **Durable PostgreSQL `bytea` Storage with Zero List-Query Overhead:**
   - Add nullable `byte[]? FileContent` to `TaskAttachment` and `TaskCommentAttachment`, and nullable `byte[]? AttachmentContent` to `Announcement`.
   - PostgreSQL 16 automatically stores `bytea` values out-of-line via **TOAST compression**.
   - **Strict Projection Rule:** Every list/metadata query (`AttachmentService.GetByTaskIdAsync`, `AnnouncementService.GetActiveAsync`, `AnnouncementService.GetAllAsync`, `TaskCommentService.GetByTaskIdAsync`) MUST use `.AsNoTracking()` and explicit `.Select(...)` projections **excluding** the `byte[]` column so binary data is never fetched or serialized on list views.
   - **Backward-Compatible Hybrid Retrieval:** On download, serve from DB `bytea` when present; if `null` (pre-existing legacy row), stream from disk via `FilePath` (with `PhysicalFile` / `FileStreamResult` and `enableRangeProcessing: true`).
   - Apply schema changes safely via both an EF Core migration and idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements in [DatabaseStartupDdl.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Data/DatabaseStartupDdl.cs).
2. **Single-Pass Download & Accurate HTTP Semantics:**
   - Add a lightweight internal helper `FileMimeTypeHelper` (in `backend/Modules/Utilities/`) mapping extensions (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.docx`, `.xlsx`, `.txt`, `.csv`, `.gif`, `.webp`) to canonical MIME types.
   - Consolidate `AttachmentService.GetDownloadableAttachmentAsync(id, userId, userRole)` to perform BOLA/IDOR authorization (including Team membership and Coordinator department-assignee oversight) and return the file payload in one lean `.AsNoTracking()` pass while keeping `CanUserAccessAttachmentAsync` intact for existing callers/tests.
   - Add targeted-audience validation to `AnnouncementService.GetAttachmentForUserAsync(announcementId, userRole)` (allowing `Manager`, `Coordinator`, `IsPublic`, `All`, or matching role) while keeping `GetAttachmentAsync` backward-compatible.
   - Return accurate `Content-Type`, `Content-Disposition` (via ASP.NET Core `File(...)` with `enableRangeProcessing: true`), and `Cache-Control: private, max-age=300` + `ETag` (`"att-{id}-{size}"`) so repeat browser requests are fast.
   - Expose `Content-Disposition` in [Program.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Program.cs#L36-L42) CORS policy (`WithExposedHeaders("Content-Disposition")`).
3. **Eliminate 2N+1 Queries in `AnnouncementService.GetActiveAsync`:**
   - Fetch active announcements with `.AsNoTracking().Select(...)` (excluding `AttachmentContent`), then batch-fetch all acknowledgments and comments for the returned announcement IDs in 2 grouped queries.

### Frontend Alignment & Optimizations
1. **Shared Lightweight Utility (`frontend/src/utils/fileDownload.ts`):**
   - `inferAttachmentMimeType(fileName: string): string`
   - `fetchAuthenticatedFileBlob(endpoint: string, fileName: string): Promise<{ blob: Blob; mimeType: string; fileName: string }>`
     - Routes through `api.get(endpoint, undefined, { responseType: 'blob' })` so the central Axios interceptor in `main.tsx` automatically injects the fresh Bearer token and handles 401 token refresh.
     - Uses a bounded LRU-style in-memory cache (max 15 entries, 5-minute TTL, cleared on logout) so **View → Download** or reopening a preview costs zero extra HTTP requests.
     - Parses Blob JSON error responses (`await blob.text()`) to surface clear, actionable messages (`403` permission denied vs `404` file unavailable vs network error).
   - `triggerBlobDownload(blob: Blob, fileName: string)` with deferred `URL.revokeObjectURL` (`10_000 ms`) so browser downloads never abort prematurely.
   - `isInlinePreviewSupported(mimeType: string): boolean`
2. **Fix & Upgrade Announcement Downloads (`AnnouncementDetailModal.tsx`, `AnnouncementsTab.tsx`):**
   - Replace the broken `api.defaults.baseURL` + `window.open(...)` with `fetchAuthenticatedFileBlob(`/api/Announcement/${id}/attachment`, fileName)` + `triggerBlobDownload(...)`.
   - Add a **View** (inline preview modal for PDF/images) button alongside **Download**, plus loading spinner and inline error banner if a legacy file is unavailable.
3. **Unify Task & Comment Attachment Downloads (`TaskView.tsx`, `OpEmployee_Dashboard.tsx`, `TaskComments.tsx`):**
   - Replace duplicated blob-fetch/MIME helpers in `TaskView.tsx` and `OpEmployee_Dashboard.tsx` with `fileDownload.ts`.
   - Update `TaskComments.tsx` to use `fileDownload.ts` (fixing synchronous `URL.revokeObjectURL` and aligning auth handling through `api`).

---

## 3. Execution Guardrails

- **Minimal & Straightforward:** Touch only the attachment/announcement models, migration, startup DDL, controllers/services, CORS header exposure, the shared frontend `fileDownload.ts` utility, the 5 frontend components that download attachments, and their tests. No overengineering or new third-party dependencies.
- **Fullstack Contract Alignment:** Backend routes (`/api/attachments/{id}/download`, `/api/Announcement/{id}/attachment`, `/api/tasks/{taskId}/comments/{commentId}/attachments/{attachmentId}/download`), HTTP status codes (`200`, `401`, `403`, `404`), MIME types, and `Content-Disposition` headers must match frontend callers 1:1.
- **3-Strike Failure Stop Rule:** If any coding, build, or test step fails **3 consecutive times**, **STOP immediately**, notify the user, and write a concise failure report in `docs/reports/` rather than retrying indefinitely.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety & Branch Setup
- [ ] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [ ] **0.2** Create backup branch from `origin/main`: `backup/main-before-attachment-download-fix` and push to `origin`.
- [ ] **0.3** Create and checkout feature branch from `origin/main`: `fix/attachment-download-and-perf`.
- [ ] **0.4** Verify baseline backend (`dotnet test backend/Tests/Backend.Tests.csproj`) and frontend (`npm --prefix frontend test -- --run`) pass cleanly before making code edits.

### Phase 1 — Backend Schema, EF Migration & Idempotent Startup DDL
- [ ] **1.1** Add nullable `byte[]? FileContent` to [backend/Models/TaskAttachment.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Models/TaskAttachment.cs) and [backend/Models/TaskCommentAttachment.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Models/TaskCommentAttachment.cs), and nullable `byte[]? AttachmentContent` to [backend/Models/Announcement.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Models/Announcement.cs).
- [ ] **1.2** Create EF Core migration (`AddDurableAttachmentBinaryStorage`) adding the nullable `bytea` columns.
- [ ] **1.3** Update [backend/Data/DatabaseStartupDdl.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Data/DatabaseStartupDdl.cs) with idempotent `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements for `TaskAttachments.FileContent`, `Announcements.AttachmentContent`, and `TaskCommentAttachments.FileContent` (plus migration history entry).
- [ ] **1.4** Add [backend/Modules/Utilities/FileMimeTypeHelper.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/Utilities/FileMimeTypeHelper.cs) for safe extension-to-MIME resolution and `ETag` helper.
- [ ] **1.5** Expose `Content-Disposition` in [backend/Program.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Program.cs) CORS `"AllowFrontend"` policy (`WithExposedHeaders("Content-Disposition")`).

### Phase 2 — Backend Task Attachments, Announcements & Comment Attachments Refactoring
- [ ] **2.1** Update [backend/Modules/TaskManagement/AttachmentService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/AttachmentService.cs) & [IAttachmentService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/IAttachmentService.cs):
  - Persist uploaded file bytes in `TaskAttachment.FileContent` (and best-effort disk copy only if local storage is writable, never failing upload if ephemeral disk is read-only).
  - Optimize `GetByTaskIdAsync` with `.AsNoTracking()` and explicit `.Select(...)` projection **excluding** `FileContent`.
  - Update `CanUserAccessAttachmentAsync` to also grant access to assigned `TeamId` members and department `Coordinator`s when an assignee belongs to their department, while preserving strict SEC-05 BOLA denial for unauthorized cross-department users.
  - Add single-pass `GetDownloadableAttachmentAsync(Guid id, Guid userId, UserRole userRole)` returning authorization outcome + metadata + `FileContent` (or disk fallback path) in minimal `.AsNoTracking()` queries.
- [ ] **2.2** Update [backend/Controllers/AttachmentController.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/AttachmentController.cs):
  - Refactor `GetById` (`/api/attachments/{id}/download`) to call `GetDownloadableAttachmentAsync`, return proper MIME type via `FileMimeTypeHelper`, support `ETag` / `Cache-Control: private, max-age=300`, serve DB bytes directly or stream legacy disk files via `PhysicalFile(..., enableRangeProcessing: true)` without `File.ReadAllBytesAsync`, and return clear `403` / `404` JSON payloads.
- [ ] **2.3** Update [backend/Modules/Notifications/AnnouncementService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/Notifications/AnnouncementService.cs), [IAnnouncementService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/Notifications/IAnnouncementService.cs), & [backend/Controllers/AnnouncementController.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/AnnouncementController.cs):
  - Persist uploaded announcement attachment bytes in `Announcement.AttachmentContent` (with disk fallback for legacy records).
  - Refactor `GetActiveAsync` and `GetAllAsync` to use `.AsNoTracking()` + explicit `.Select(...)` projections excluding `AttachmentContent`, and eliminate the **2N+1** acknowledgments/comments loop in `GetActiveAsync` via 2 batched queries.
  - Add targeted-audience validation and streaming disk fallback to `DownloadAttachment` (`/api/Announcement/{id}/attachment`) with proper MIME type and `Cache-Control` / `ETag` headers.
- [ ] **2.4** Update [backend/Modules/TaskManagement/TaskCommentService.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Modules/TaskManagement/TaskCommentService.cs) & [backend/Controllers/TaskCommentController.cs](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/backend/Controllers/TaskCommentController.cs):
  - Persist uploaded comment attachment bytes in `TaskCommentAttachment.FileContent`, exclude `FileContent` from `GetByTaskIdAsync` projections, and serve with accurate MIME type + streaming disk fallback.

### Phase 3 — Frontend Unified Attachment Download & Announcement Preview Alignment
- [ ] **3.1** Create [frontend/src/utils/fileDownload.ts](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/utils/fileDownload.ts):
  - Implement `inferAttachmentMimeType`, `isInlinePreviewSupported`, `fetchAuthenticatedFileBlob` (using `api.get(..., { responseType: 'blob' })`, bounded in-memory cache with 5-minute TTL, and Blob JSON error parsing), `triggerBlobDownload` (with deferred `URL.revokeObjectURL`), and `clearFileDownloadCache()`.
- [ ] **3.2** Clear the download blob cache on logout in [frontend/src/components/Auth/authRedirect.ts](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/Auth/authRedirect.ts) (`clearAuthStorage`) so cached blobs never leak across user sessions.
- [ ] **3.3** Fix [frontend/src/components/AnnouncementsTab/AnnouncementDetailModal.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/AnnouncementsTab/AnnouncementDetailModal.tsx) and [frontend/src/components/AnnouncementsTab/AnnouncementsTab.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/AnnouncementsTab/AnnouncementsTab.tsx):
  - Replace the broken `api.defaults.baseURL` + `window.open(...)` handler with `fetchAuthenticatedFileBlob` + `triggerBlobDownload`.
  - Add a **View** button with inline PDF/image preview modal, download loading state, and clear inline error feedback.
- [ ] **3.4** Align [frontend/src/components/TaskView/TaskView.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/TaskView/TaskView.tsx), [frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx), and [frontend/src/components/TaskComments/TaskComments.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/TaskComments/TaskComments.tsx):
  - Route downloads and previews through `fileDownload.ts` (removing duplicated helpers, fixing synchronous `URL.revokeObjectURL` in `TaskComments.tsx`, and surfacing specific error messages from backend `403`/`404` responses).

### Phase 4 — Automated Tests, Regression Tests & Performance Benchmarks
- [ ] **4.1** Add/update backend unit & security tests:
  - Durable DB `bytea` upload → download round-trip when disk file is deleted/missing (proving deployment survival) for both `TaskAttachment` and `Announcement`.
  - Legacy disk-only fallback download test (when `FileContent == null` and file exists on disk).
  - BOLA/IDOR security regression tests: cross-department unauthorized user still gets `403`; assigned user, team member, department coordinator, and manager succeed (`200`); non-targeted role on non-public announcement gets `403`.
  - Accurate MIME type (`application/pdf`, `image/png`, `image/jpeg`) and `Cache-Control` / `ETag` verification.
- [ ] **4.2** Add/update backend performance benchmark tests:
  - Verify `AnnouncementService.GetActiveAsync` executes in constant query count / low latency across 50 announcements (no 2N+1) and does not materialize `AttachmentContent`.
  - Verify `AttachmentService.GetByTaskIdAsync` does not load `FileContent` blobs on list calls.
- [ ] **4.3** Add/update frontend Vitest unit tests:
  - `fileDownload.test.ts`: authenticated `api.get` call, MIME inference, Blob JSON error parsing, deferred `URL.revokeObjectURL`, and cache hit on repeated View → Download.
  - Announcement attachment download & inline preview test (`AnnouncementDetailModal` & `AnnouncementsTab`) confirming zero `api.defaults` crash and authenticated blob download.
  - Task attachment download & preview regression test.
- [ ] **4.4** Run full regression suites and production builds:
  - `dotnet test backend/Tests/Backend.Tests.csproj` (0 failures).
  - `dotnet build backend/Backend.csproj -c Release` (0 errors).
  - `npm --prefix frontend test -- --run` (0 failures).
  - `npm --prefix frontend run build` (0 TypeScript/Vite errors).

### Phase 5 — Verification, Archival, Reporting & Pull Request
- [ ] **5.1** Verify end-to-end that both reported defects are resolved:
  - Task Attachment downloads (and previews) succeed reliably even without local disk persistence.
  - Announcement Attachment downloads (and previews) succeed with authentication and no runtime error.
- [ ] **5.2** Check off all completed items in this plan and archive it to `docs/archived_implementation_plans/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_PLAN.md`.
- [ ] **5.3** Write comprehensive completion report (root causes, files created/modified, regression & performance test results) to `docs/reports/ATTACHMENT_DOWNLOAD_FIX_AND_PERF_REPORT.md`.
- [ ] **5.4** Commit all changes cleanly on `fix/attachment-download-and-perf`, push to `origin`, and open a Pull Request to `origin/main` using `gh pr create`.
