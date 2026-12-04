# Implementation Plan: Task Template Discard Confirmation, Delete Wiring & Fullstack Performance Optimization

> **Status:** Completed & Verified  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-task-template-discard-delete-fix`  
> **Feature Branch:** `fix/task-template-discard-delete-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_REPORT.md`

---

## 1. Problem Statement & Root Cause Analysis

### Reported Defect
> *"There is a problem with the creation of task template, when editing them and trying to discard them there is not discard confirmation modal and it goes back to the task template lists or page and it is not deleted."*

### Architecture Scan & Root Causes Identified

#### Root Cause 1 — Broken Dirty-State Tracking & Skipped Discard Confirmation Modal (`TaskTemplateEditor.tsx`)
- **File:** `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplateEditor.tsx` (lines 127–182, 334–341)
- **What happens:**
  1. `handleDiscardClick()` only opens `<ConfirmationModal />` when `isDirty === true`; otherwise it immediately calls `onDiscard()` and navigates straight back to the Task Templates list without any confirmation.
  2. `initialSnapshot` only tracks `checklistCount: template?.checklist?.length ?? 0` rather than the actual checklist items (`text`, `required`, and order). Editing checklist text, toggling `Required`/`Optional`, or drag-reordering steps leaves `isDirty === false`, so clicking **Discard** skips the modal completely.
  3. `recurrenceStartDate` is omitted from `initialSnapshot` and `isDirty`.
  4. `title` state initializes to `template?.defaultTitle ?? template?.templateName ?? ''` while `initialSnapshot` uses `template?.defaultTitle ?? ''`.
  5. For new templates (`template === null`), `checklist` initializes with 2 default items while `initialSnapshot` sets `checklistCount: 0`, causing a false positive on mount.
  6. Clicking the explicit **Discard** footer button while editing a template does not prompt for confirmation when `isDirty` evaluates to `false`, causing accidental navigation back to the list.

#### Root Cause 2 — Missing Delete Flow (Frontend ↔ Backend Disconnection)
- **Backend (Already Implemented):**
  - `backend/Controllers/TaskTemplateController.cs` (lines 72–90): `DELETE /api/TaskTemplate/{id:guid}` protected by `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]`.
  - `backend/Modules/TaskManagement/TaskTemplateService.cs` (lines 314–334): `DeleteAsync(Guid id, Guid requestUserId)` deletes the entity from `AppDbContext.TaskTemplates` and writes an `AuditActionType.Delete` entry to `IAuditLogService`.
- **Frontend (Disconnected):**
  - `TaskTemplatesTab.tsx`, `TaskTemplateCard.tsx`, and `TaskTemplateEditor.tsx` **never call `DELETE /api/TaskTemplate/{id}`**.
  - There is no **Delete Template** button in `TaskTemplateEditor.tsx` (when editing an existing template) and no **Delete Template** option in the card or list-view `ActionsDropdown` (`...` menu).
  - Consequently, users trying to remove/discard an existing template from the editor only trigger `onDiscard()` (which closes the editor without deleting the record), so the template remains in the list.

#### Root Cause 3 — SLA Due-Days Mismatch Between List Card, Editor & Backend
- `TaskTemplatesTab.tsx` (line 95) sets `getDueDaysFromPriority('High')` to `3`, whereas:
  - `TaskTemplateEditor.tsx` (`PRIORITY_SLA_CONFIG.High.maxDays`) enforces `2` days.
  - `TaskTemplateService.CalculateDeadline(PriorityLevel.High, ...)` enforces `2` days (`createdAt.AddDays(2)`).
- Result: High-priority template cards display *"Due in 3 days"*, while opening the editor clamps `dueAfterDays` to `2` (`Max 2 days`), creating an immediate mismatch.

#### Root Cause 4 — Fullstack Performance Bottlenecks Identified
1. **Backend Over-Fetching & Tracking Overhead (`TaskTemplateService.cs:114–161`):**
   - `GetAllAsync` and `GetByIdAsync` load full tracked EF Core entity graphs (`Include(DefaultAssignee).Include(DefaultDepartment).Include(CreatedBy)`), pulling entire `Users` rows (including auth/lockout fields) into EF change tracking, and loop through `await MapToResponseDTOAsync(template)` with unnecessary async state-machine allocations.
   - `UpdateAsync` (lines 264–274) redundantly reloads `CreatedBy` (already loaded and immutable) and unconditionally reloads `DefaultAssignee`/`DefaultDepartment` even when unchanged.
2. **Frontend Redundant Network Refetches (`TaskTemplatesTab.tsx`):**
   - `handleSaveTemplate` calls `await fetchTemplates()` (full `GET /api/TaskTemplate?pageNumber=1&pageSize=100` + loading skeleton flash) even though `POST /api/TaskTemplate` and `PUT /api/TaskTemplate/{id}` already return the saved `TaskTemplateResponseDTO`.
   - Deleting a template should similarly update local `templates` state immediately upon `200 OK` without a redundant full list refetch.
   - `fetchEmployees` depends on the `teamMembers = []` default prop, which creates a new array reference on parent re-renders if not stabilized, risking unnecessary `/api/Task/assignable-users` refetches.

---

## 2. Proposed Optimal Fullstack Solution (Simple, Direct & Aligned)

1. **Accurate Dirty Tracking & Discard Confirmation (`TaskTemplateEditor.tsx`):**
   - Capture an exact initial form snapshot from the initialized state values (including serialized checklist items `text`/`required`/order and `recurrenceStartDate`).
   - Clicking the **Discard** footer button always opens the warning `ConfirmationModal` (*"Discard Changes?"* / *"Discard Template Draft?"* for new vs. existing templates) so the user always gets explicit confirmation before leaving.
   - Clicking the `← Task templates` breadcrumb opens the discard confirmation modal whenever `isDirty` is `true`, and navigates back directly when pristine.
2. **End-to-End Template Deletion (`TaskTemplatesTab.tsx`, `TaskTemplateCard.tsx`, `TaskTemplateEditor.tsx` ↔ `DELETE /api/TaskTemplate/{id}`):**
   - Wire `handleDeleteTemplate(id: string)` in `TaskTemplatesTab.tsx` to call `api.delete(\`/api/TaskTemplate/${id}\`)`, update local `templates` state in-place, close the editor if open, and show a success/error toast.
   - Add a **Delete Template** danger button in `TaskTemplateEditor.tsx` (visible when `!isNew`, i.e., editing an existing template) backed by a danger `ConfirmationModal` (`variant="danger"`, `isLoading={isDeleting}`).
   - Add a **Delete Template** action (`variant: 'danger'`, `<Trash2 size={13} />`) to `ActionsDropdown` in both `TaskTemplateCard.tsx` (grid view) and `TaskTemplatesTab.tsx` (list view), reusing a single `ConfirmationModal` in `TaskTemplatesTab.tsx`.
3. **Backend Alignment & Query Optimization (`TaskTemplateService.cs`):**
   - Switch `GetAllAsync` and `GetByIdAsync` to `.AsNoTracking()` with direct SQL `.Select(t => new TaskTemplateResponseDTO { ... })` projection; replace async `MapToResponseDTOAsync` with a synchronous `MapToResponseDTO` helper.
   - In `UpdateAsync`, avoid redundant `CreatedBy` reload and only reload `DefaultAssignee`/`DefaultDepartment` when their IDs actually changed.
   - In `DeleteAsync`, validate creator/actor role consistency (Coordinator/Manager, aligned with `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]`) and ensure clean `NotFound` / `Success` responses.
4. **Frontend State & SLA Alignment (`TaskTemplatesTab.tsx`):**
   - Extract `mapTemplateDtoToItem(t: any): TaskTemplateItem` helper so `fetchTemplates`, `handleSaveTemplate` (create & update), and state updates share one single mapping path and eliminate redundant `GET /api/TaskTemplate` refetches after save/delete.
   - Fix `getDueDaysFromPriority('High')` from `3` → `2` to match `PRIORITY_SLA_CONFIG.High.maxDays` and backend `TaskTemplateService.CalculateDeadline`.
   - Stabilize `teamMembers` fallback via `useRef` so `fetchEmployees` does not re-trigger on parent re-renders.

---

## 3. Execution Guardrails

- **Minimal & Maintainable:** Only touch files directly involved in Task Templates and their tests. No unnecessary abstractions, state libraries, or new dependencies.
- **Fullstack Alignment:** Every frontend API call (`GET`, `POST`, `PUT`, `DELETE`, `POST .../deploy`) must match backend DTOs, routes, status codes, and SLA rules.
- **3-Strike Failure Stop Rule:** If any coding, build, or test step fails **3 consecutive times**, **STOP immediately**, notify the user, and write a concise failure report in `docs/reports/` rather than retrying indefinitely.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety & Branch Setup
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create backup branch from `origin/main`: `backup/main-before-task-template-discard-delete-fix` and push backup ref to origin (or keep local + remote backup as standard).
- [x] **0.3** Create and checkout feature branch from `origin/main`: `fix/task-template-discard-delete-and-perf`.
- [x] **0.4** Verify clean baseline build & existing tests pass before making edits.

### Phase 1 — Backend Optimization & Delete/Update Alignment
- [x] **1.1** Refactor `backend/Modules/TaskManagement/TaskTemplateService.cs`:
  - Replace tracked `.Include(...)` queries in `GetAllAsync` and `GetByIdAsync` with `.AsNoTracking()` + direct SQL `.Select(...)` projection into `TaskTemplateResponseDTO`.
  - Convert `MapToResponseDTOAsync` to synchronous `MapToResponseDTO` (remove unnecessary `async`/`Task` overhead).
  - In `UpdateAsync`, skip redundant `CreatedBy` reload and only reload `DefaultAssignee`/`DefaultDepartment` when changed.
  - Review `DeleteAsync` to ensure clean error handling, role/audit alignment, and zero orphaned state.
- [x] **1.2** Verify `backend/Controllers/TaskTemplateController.cs` `DELETE /api/TaskTemplate/{id:guid}` contract and status codes (`200 OK`, `404 NotFound`, `400 BadRequest`, `401 Unauthorized`).
- [x] **1.3** Add/expand backend unit tests in `backend/Tests/TaskManagement/` covering:
  - `GetAllAsync` / `GetByIdAsync` projection accuracy & pagination.
  - `DeleteAsync` (existing template deleted + audit logged; non-existent template returns failure).
  - `UpdateAsync` (partial update, assignee/department clearing, unchanged navigation properties).
  - Existing `TaskTemplateCreationValidationTests` and `RecurringTemplateStateTests` remain green.

### Phase 2 — Frontend Discard Confirmation, Delete Wiring & Performance Optimization
- [x] **2.1** Update `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplateEditor.tsx`:
  - Add optional `onDelete?: (id: string) => Promise<void>` and `isDeleting?: boolean` props.
  - Fix `initialSnapshot` & `isDirty` to compare all initialized fields accurately (including full checklist `text`/`required`/order and `recurrenceStartDate`).
  - Update **Discard** button handler so clicking **Discard** always opens the warning `ConfirmationModal` (with clear messaging for new vs. existing template), while the top-left `← Task templates` breadcrumb prompts when `isDirty` is `true` and returns directly when pristine.
  - Add a **Delete Template** danger button (shown only when `!isNew && template?.id && onDelete`) that opens a `variant="danger"` `ConfirmationModal` and invokes `onDelete(template.id)` on confirm.
- [x] **2.2** Update `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplateCard.tsx`:
  - Add `onDelete?: (template: TaskTemplateItem) => void` prop.
  - Add `Delete Template` (`variant: 'danger'`, `<Trash2 size={13} />`) to `ActionsDropdown`.
- [x] **2.3** Update `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplatesTab.tsx`:
  - Extract shared `mapTemplateDtoToItem(t: any): TaskTemplateItem` helper.
  - Fix `getDueDaysFromPriority('High')` from `3` → `2` to match Editor SLA & Backend `CalculateDeadline`.
  - Eliminate redundant `await fetchTemplates()` calls in `handleSaveTemplate`: use the returned DTO from `POST`/`PUT` to update `templates` state directly in-place (prepend on create, replace on update).
  - Implement `handleDeleteTemplate(id: string)` calling `api.delete(\`/api/TaskTemplate/${id}\`)`, removing the template from local `templates` state in-place, closing the editor if deleting the open template, and displaying toast feedback.
  - Add `Delete Template` (`variant: 'danger'`) to the List View `ActionsDropdown` and mount a `ConfirmationModal` (`variant="danger"`, `isLoading={isDeleting}`) for card/list deletions.
  - Stabilize `teamMembers` fallback with a ref so `fetchEmployees` does not re-fetch unnecessarily on parent re-renders.
- [x] **2.4** Update `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplates.css`:
  - Add clean, minimal styling for `.tt-danger-btn` (matching existing `.tt-secondary-btn` / danger token styling) for the editor footer's **Delete template** button.

### Phase 3 — Automated Regression, Functional & Performance Verification
- [x] **3.1** Add comprehensive frontend Vitest suite `frontend/src/test/TaskTemplatesDiscardAndDelete.test.tsx` testing:
  - Editing a template and clicking **Discard** displays the discard `ConfirmationModal`; cancelling stays in editor; confirming navigates back without deleting.
  - Modifying checklist item text, toggling `Required`/`Optional`, or editing `recurrenceStartDate` marks the form dirty so the breadcrumb also triggers the discard confirmation modal.
  - Editing an existing template and clicking **Delete template** opens the danger `ConfirmationModal`; confirming calls `DELETE /api/TaskTemplate/{id}`, removes the template from the list, and returns to the list view without a redundant `GET /api/TaskTemplate` refetch.
  - Clicking **Delete Template** from a card's or list row's `ActionsDropdown` opens the danger `ConfirmationModal` and deletes the template on confirm.
  - Creating/updating a template updates local state directly from the `POST`/`PUT` response with **0 extra `GET /api/TaskTemplate` calls**.
  - High-priority template cards display `Due in 2 days` (matching editor & backend SLA).
- [x] **3.2** Run full backend test suite: `dotnet test` (verify 0 regressions across all backend tests).
- [x] **3.3** Run frontend tests & build: `npm test` (Vitest) and `npm run build` (TypeScript + Vite production build).
- [x] **3.4** Run performance verification checks:
  - Backend: verify `GetAllAsync`/`GetByIdAsync` execute via `AsNoTracking` SQL projection (no tracked entity overhead) and measure response/execution time on representative dataset in test.
  - Frontend: assert API call counts (save = 1 `POST`/`PUT` + 0 extra `GET`; delete = 1 `DELETE` + 0 extra `GET`; mount = 1 `GET` each for templates, departments, assignable users).

### Phase 4 — Finalization, Archival, Reporting & Pull Request
- [x] **4.1** Mark all completed checklist items in this plan as `[x]`.
- [x] **4.2** Archive this completed plan to `docs/archived_implementation_plans/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_PLAN.md`.
- [x] **4.3** Write comprehensive final report at `docs/reports/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_REPORT.md` documenting:
  - Root causes & fullstack fixes applied.
  - Exact list of created and modified files.
  - Regression test results, functional verification results, and performance metrics.
- [x] **4.4** Commit all changes cleanly on `fix/task-template-discard-delete-and-perf` and push to `origin/fix/task-template-discard-delete-and-perf`.
- [x] **4.5** Open a Pull Request to `origin/main` using `gh pr create` with a clear summary, root cause, verification results, and backup branch reference.

---

## 5. Files Planned for Modification / Creation

| Layer | File | Change Summary |
|---|---|---|
| Backend | `backend/Modules/TaskManagement/TaskTemplateService.cs` | `.AsNoTracking()` + SQL DTO projection in `GetAllAsync`/`GetByIdAsync`; sync `MapToResponseDTO`; skip redundant reloads in `UpdateAsync`; verify `DeleteAsync` |
| Backend Tests | `backend/Tests/TaskManagement/TaskTemplateServiceTests.cs` *(new)* | Unit tests for `GetAllAsync`, `GetByIdAsync`, `UpdateAsync`, `DeleteAsync`, and projection/performance checks |
| Frontend | `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplateEditor.tsx` | Fix `isDirty` snapshot (full checklist + `recurrenceStartDate`); always confirm on **Discard** button; add **Delete template** button + danger `ConfirmationModal` when editing |
| Frontend | `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplateCard.tsx` | Add `Delete Template` danger action in `ActionsDropdown` |
| Frontend | `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplatesTab.tsx` | Wire `DELETE /api/TaskTemplate/{id}` + danger `ConfirmationModal`; in-place state updates on create/update/delete (0 extra refetches); fix High SLA `dueAfterDays` (`3` → `2`); stabilize `fetchEmployees` |
| Frontend | `frontend/src/Pages/OpAdmin_Dashboard/TaskTemplates/TaskTemplates.css` | Add `.tt-danger-btn` style for editor delete button |
| Frontend Tests | `frontend/src/test/TaskTemplatesDiscardAndDelete.test.tsx` *(new)* | Regression, discard modal, delete flow, SLA consistency, and API call-count performance tests |
| Docs | `docs/archived_implementation_plans/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_PLAN.md` | Archived completed plan (post-verification) |
| Docs | `docs/reports/TASK_TEMPLATE_DISCARD_DELETE_AND_PERF_REPORT.md` | Comprehensive completion report (post-verification) |
