# GitHub Issue #117 — CI Failure: frontend on backup/main-before-ci-issues-115-116-fix

## Findings
- Run 48430038802 (push to `backup/main-before-ci-issues-115-116-fix`, commit `4b7a9b6`) failed with 1 test: `EmployeeDashboardEdgeCases.test.tsx` > "renders Access Restricted state when receiving 403 Forbidden".
- Cause: the test still asserted the old 403 copy ("only managers can access this organizational overview"), while `EmployeeDashboard` renders "Only Managers or the assigned Coordinator can access this organizational overview." This is the same stale assertion as issues #115 and #116.
- The backup branch is a frozen snapshot of `main` taken before that fix, so pushing it re-ran CI on the unfixed commit. No product defect.

## Fix
- None needed in code: the assertion was corrected on `main` in `15e1da7`. `main` CI is green (runs 48430521308 and 48440381177).
- The backup branch is intentionally left untouched so it stays a faithful pre-fix snapshot. Its failing CI run is expected.

## Changes
- This report only. Issue #117 closed as resolved by `15e1da7`.
