# GitHub Issues #115 & #116 — Frontend CI Failure Fix Report

**Issues:** #115 (`CI Failure: frontend on fix/frontend-ui-defects-dec10`), #116 (`CI Failure: frontend on main`)
**CI evidence:** GitHub Actions run `48372919131`, commit `4b7a9b6`: 917 passed, 1 failed.

## Root Cause

`EmployeeDashboard` (`frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/EmployeeDashboard/EmployeeDashboard.tsx`, lines 188 and 245) now renders the 403 copy:

> You do not have permission to view this employee dashboard. Only Managers or the assigned Coordinator can access this organizational overview.

`frontend/src/test/EmployeeDashboardEdgeCases.test.tsx:368` still asserted the older text `/only managers can access this organizational overview/i`, so the "Access Restricted" test failed. This is a stale test assertion only. The component behaviour is correct.

## Fix

Updated the assertion to `/only managers or the assigned coordinator can access this organizational overview/i`.

**File modified:** `frontend/src/test/EmployeeDashboardEdgeCases.test.tsx` (one line).

## Verification

| Check | Result |
| :--- | :--- |
| `npm test` (Node 22.23.5) | 86 files passed, 918 tests passed, 0 failed |
| `npm run build` | Built successfully |

## Delivery

Pushed directly to `origin/main`. Backup branch `backup/main-before-ci-issues-115-116-fix` was created from the prior `origin/main`. Issues #115 and #116 closed.
