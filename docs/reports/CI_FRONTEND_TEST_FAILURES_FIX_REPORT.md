# CI Frontend Test Failures Fix Report

**Date:** 2026-12-01  
**Branch:** `refactoring/bug-fix`  
**Related GitHub Issues:** `#46`, `#48`, `#49`, `#50`, `#51`  

---

## 1. Summary

All 5 open GitHub issues (`#46`, `#48`, `#49`, `#50`, `#51`) were automatically opened by `.github/workflows/ci.yml` due to the **Frontend (React + Vite)** CI job failing on the `Run tests` (`npm test` / `vitest run`) step while **Backend (.NET)** and **Docker Images** jobs succeeded.

Reproducing `npm test` locally on `refactoring/bug-fix` confirmed **2 failing test files (6 failing tests out of 624 total)**:
1. `src/test/CoordinatorBoardDragDrop.test.tsx` — 5 of 6 tests failing with `TypeError: Cannot read properties of undefined (reading 'length')` in `TaskManager.tsx` (`getAc` / `AssigneeAvatar`).
2. `src/test/TaskViewDmsRedeliveryDecision.test.tsx` — 1 of 12 tests failing with `TestingLibraryElementError: Unable to find an element with the text: Approve Redelivery`.

Both regressions originated from UI polish commit `f6844000662b9362613fa67d0d91f216e2c7e933` (*"ui: polish Task Management, TaskView, Create Task, and FormModal layouts for Manager & Coordinator"*).

---

## 2. Open GitHub Issues Checked

| Issue | Branch | Commit | CI Run | Failed Job / Step |
| :--- | :--- | :--- | :--- | :--- |
| `#51` | `backup/refactoring-bug-fix-before-smtp-account-fix` | `cddf580e` | `46541694880` | `Frontend (React + Vite)` → `Run tests` |
| `#50` | `step-1-reports-tab-ui` | `cddf580e` | `46511327036` | `Frontend (React + Vite)` → `Run tests` |
| `#49` | `refactoring/bug-fix` | `f6844000` | `46487814696` | `Frontend (React + Vite)` → `Run tests` |
| `#48` | `fix/ui-task-management-layout` | `f6844000` | `46487457777` | `Frontend (React + Vite)` → `Run tests` |
| `#46` | `fix/ui-dashboard-and-foms-consistency` | `dc007489` | `46392722667` | `Frontend (React + Vite)` → `Run tests` |

---

## 3. Root Cause Analysis

### Issue A: `AssigneeAvatar` / `getAc` crash in `TaskManager.tsx` (`CoordinatorBoardDragDrop.test.tsx` — 5 failed)
- **What happened:** Commit `f684400` updated the `TaskManager` list view to render multi-assignee chips using `t.assignees` (`{ id: string; name: string }[]`) and passing `a.name` into `<AssigneeAvatar name={a.name} size={17} />`.
- **Root cause (2 parts):**
  1. In `frontend/src/components/TaskManager/TaskManager.tsx`, `AssigneeAvatar` already guarded `(name || '?').charAt(0).toUpperCase()`, but `getAc = (n: string) => ASSIGNEE_COLORS[n.length % ASSIGNEE_COLORS.length]` accessed `n.length` without guarding against `undefined`/`null`.
  2. In `frontend/src/test/CoordinatorBoardDragDrop.test.tsx`, `makeTask` constructed `assignees: ['u1']` (an array of strings instead of `{ id: string; name: string }[]`), so `a.name` evaluated to `undefined` when `TaskManager` rendered its initial list view. (The 6th test passed only because it rendered `<TMKanbanBoard>` directly, which skipped `<AssigneeAvatar>` when `primaryName` was falsy.)

### Issue B: Outdated button text assertion in `TaskViewDmsRedeliveryDecision.test.tsx` (1 failed)
- **What happened:** Commit `f684400` shortened the coordinator decision button labels in `frontend/src/components/TaskView/TaskView.tsx` from `"Approve Redelivery"` / `"Reject Redelivery"` to `"Approve"` / `"Reject"` (retaining `title="Approve Redelivery"` for tooltip/accessibility).
- **Root cause:** While `f684400` updated `TaskViewDmsFailureFollowUp.test.tsx` for the UI copy changes, `frontend/src/test/TaskViewDmsRedeliveryDecision.test.tsx` (lines 152–153) still asserted `screen.getByText('Approve Redelivery')` and `screen.getByText('Reject Redelivery')`.

---

## 4. Fixes Applied

The fixes were kept minimal, defensive, and straightforward:

1. **`frontend/src/components/TaskManager/TaskManager.tsx`**
   - Made `getAc` null-safe (`O(1)`):
     ```ts
     const getAc = (n?: string) => ASSIGNEE_COLORS[(n?.length ?? 0) % ASSIGNEE_COLORS.length];
     ```
   - Updated `AssigneeAvatar` prop type to `name?: string` with `title={name || ''}` so missing/undefined assignee names never crash rendering in production or tests.

2. **`frontend/src/test/CoordinatorBoardDragDrop.test.tsx`**
   - Updated `makeTask` to pass a valid `TMTask['assignees']` object array:
     ```ts
     assignees: [{ id: 'u1', name: 'Coordinator One' }],
     ```

3. **`frontend/src/test/TaskViewDmsRedeliveryDecision.test.tsx`**
   - Updated lines 152–154 to assert the exact button text on each `data-testid` element (`decision-option-approve` → `'Approve'`, `decision-option-reject` → `'Reject'`, `decision-option-rts` → `'Return to Sender'`).

---

## 5. Verification Results

All frontend CI checks were run locally after the final edit:

| Check | Command | Result |
| :--- | :--- | :--- |
| Targeted test suites | `npx vitest run src/test/CoordinatorBoardDragDrop.test.tsx src/test/TaskViewDmsRedeliveryDecision.test.tsx` | **Passed** — 2 test files, 18 tests passed |
| Production build | `npm run build` (`vite build`) | **Passed** — built in 1.51s (2,730 modules) |
| Full frontend test suite | `npm test` (`vitest run`) | **Passed** — 66 test files passed, **624 / 624 tests passed** |

> **Note:** Issue `#49` (on `refactoring/bug-fix`) will be automatically closed by `.github/workflows/ci.yml` (`Close stale CI failure issue` step) once these fixes are pushed and CI passes on `refactoring/bug-fix`. Issues `#46`, `#48`, `#50`, and `#51` are tied to separate feature/backup branches and will close when those branches receive the fix or are cleaned up.
