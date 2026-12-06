# GitHub Issues #57, #60, #61, #62 — Frontend CI Failure Investigation & Resolution Report

**Date:** December 3, 2026  
**Hotfix Branch:** `hotfix/ci-frontend-issues-57-60-61-62`  
**Target Branch:** `refactoring/bug-fix` (`origin/refactoring/bug-fix`)  
**Audited GitHub Issues:**
- [#57 — CI Failure: frontend on fix/announcement-dismissal-and-dms-ui](https://github.com/FourDirections-Capstone-Organization/STARS/issues/57) (Run `46896686903`, Commit `6a9947c084a934e05876c64eba5065fadf91c8e6`)
- [#60 — CI Failure: frontend on step-manager-ui-improvements](https://github.com/FourDirections-Capstone-Organization/STARS/issues/60) (Run `46924216738`, Commit `f0a4ef67c3e054531f1116364ac434a384b26e8a`)
- [#61 — CI Failure: frontend on refactoring/bug-fix](https://github.com/FourDirections-Capstone-Organization/STARS/issues/61) (Run `47018677696`, Commit `4b95627352737739da8978304e3ed41dbe7021c0`)
- [#62 — CI Failure: frontend on fix/stars-foms-integration-diagnostic-and-perf](https://github.com/FourDirections-Capstone-Organization/STARS/issues/62) (Run `47018625488`, Commit `a3825b280af9f899c36098b12628ab440b577eee`)

---

## 1. Executive Summary

Investigation of all 4 open GitHub CI issues revealed **two distinct root causes**, each shared by a pair of issues:

1. **Issues #57 & #60 (`PreDeliveryDefectResolution.test.tsx` SyntaxError — Already Fixed on `refactoring/bug-fix`):**
   - Both `fix/announcement-dismissal-and-dms-ui` (#57) and `step-manager-ui-improvements` (#60) failed Vitest transform with `SyntaxError: Identifier 'createBtn' has already been declared` in `frontend/src/test/PreDeliveryDefectResolution.test.tsx`.
   - This was already resolved on `refactoring/bug-fix` in commit `17a86c5` (`test(pre-delivery): fix duplicate createBtn declaration and stale action selector`).

2. **Issues #61 & #62 (`FomsGraphRoutingPanel.tsx` Early Return on Empty Structured Alerts):**
   - Commit `a3825b2` (`fix(foms-integration): resolve dual-auth 401, O(N*M) scans, health readiness, and frontend polling`) on `fix/stars-foms-integration-diagnostic-and-perf` (#62) — subsequently merged into `refactoring/bug-fix` at `4b95627` (#61) — reordered `fetchExistingCollectionTasks()` in [FomsGraphRoutingPanel.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx) to query `GET /api/foms-integration/collection-alerts` as Priority 1 instead of `GET /api/Task?search=[Collection Follow-up]&pageSize=20`.
   - However, the new Priority 1 block unconditionally called `setAlerts(directItems); return;` even when `directItems.length === 0`.
   - Whenever `/api/foms-integration/collection-alerts` returned `{ isSuccess: true, data: [] }` (including in legacy/unmigrated task-only scenarios and in [FomsFinancialMetricsView.test.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/test/FomsFinancialMetricsView.test.tsx), where only `[Collection Follow-up]` is mocked and unhandled routes resolve to `{ isSuccess: true, data: [] }`), the fallback to `/api/Task` was skipped.
   - This caused **4 test failures** in `FomsFinancialMetricsView.test.tsx` (`Unable to find an element with the text: Trans-Pacific Express Cargo`).

With a minimal 2-line guard (`if (directItems.length > 0)`) in [FomsGraphRoutingPanel.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx), the full frontend test suite now passes **72/72 files (668/668 tests, 0 failures)** and `vite build` succeeds with **0 errors**.

---

## 2. Root-Cause Analysis

| Issue(s) | Branch / Run | Failing File / Symbol | Root Cause | Impact |
| :--- | :--- | :--- | :--- | :--- |
| **#57**, **#60** | `fix/announcement-dismissal-and-dms-ui` (`46896686903`), `step-manager-ui-improvements` (`46924216738`) | `frontend/src/test/PreDeliveryDefectResolution.test.tsx` | Duplicate `const createBtn = ...` declaration in the same block scope caused an esbuild/Vitest `SyntaxError`. | Blocked frontend CI on both branches; previously fixed on `refactoring/bug-fix` via commit `17a86c5`. |
| **#61**, **#62** | `refactoring/bug-fix` (`47018677696`), `fix/stars-foms-integration-diagnostic-and-perf` (`47018625488`) | [FomsGraphRoutingPanel.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx#L190-L203) (`fetchExistingCollectionTasks`) | Commit `a3825b2` switched Priority 1 to `/api/foms-integration/collection-alerts` and unconditionally returned after `setAlerts(directItems)` without checking `directItems.length > 0`. | When `/api/foms-integration/collection-alerts` returned `[]`, the `/api/Task?search=[Collection Follow-up]&pageSize=20` fallback was unreachable, breaking all 4 routing-tab tests in [FomsFinancialMetricsView.test.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/test/FomsFinancialMetricsView.test.tsx). |

---

## 3. Implemented Solution (Performance-Optimal & Minimal)

In [FomsGraphRoutingPanel.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx#L192-L205):

```ts
// Priority 1: Direct structured records from STARS database
try {
    const directRes = await api.get('/api/foms-integration/collection-alerts');
    const directData = directRes.data;
    const directItems: any[] = directData.isSuccess && Array.isArray(directData.data)
        ? directData.data
        : [];
    if (directItems.length > 0) {
        setAlerts(directItems as FomsOverdueAlertItem[]);
        return;
    }
} catch {
    // Fallback to /api/Task when primary endpoint errors or returns empty
}
```

### Why This Is Optimal
- **Preserves `O(1)` Fast Path in Production:** When structured `TaskFomsCollectionDetails` records exist (`directItems.length > 0`), `fetchExistingCollectionTasks()` still completes in **1 API call** (`GET /api/foms-integration/collection-alerts`) with zero client-side regex parsing and zero `/api/Task` fallback overhead.
- **Restores Graceful Fallback:** When structured records are empty (`[]`) or the endpoint errors, it cleanly falls back to `GET /api/Task?search=[Collection Follow-up]&pageSize=20`.
- **Zero Overengineering:** No extra state, wrappers, or test-only workarounds were added.

---

## 4. Verification Results

- **Targeted Test File (`npx vitest run src/test/FomsFinancialMetricsView.test.tsx`):**
  - **1 passed (1) test file, 9 passed (9) tests** (Duration: 6.46s).
- **Full Frontend Test Suite (`npm test` in `frontend`):**
  - **72 passed (72) test files**
  - **668 passed (668) tests, 0 failed** (Duration: 108.99s).
- **Frontend Production Build (`npm run build` in `frontend`):**
  - **Passed** (`✓ built in 1.41s`, 2,734 modules transformed, 0 errors).
- **Backend Test Suite (`dotnet test backend\Tests\Backend.Tests.csproj`):**
  - **1,272 passed**, 2 failed (`LiveGroq_*` integration tests due to local Windows SSL `PartialChain` against external Groq API; unrelated to this frontend hotfix).

---

## 5. Git & Issue Resolution Actions

1. Branched `hotfix/ci-frontend-issues-57-60-61-62` from `refactoring/bug-fix`.
2. Applied the `if (directItems.length > 0)` guard in [FomsGraphRoutingPanel.tsx](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/frontend/src/components/FomsFinancialMetrics/FomsGraphRoutingPanel.tsx) and added this audit report.
3. Verified all 668 frontend tests and `vite build` pass.
4. Merged `hotfix/ci-frontend-issues-57-60-61-62` into `refactoring/bug-fix` and pushed to `origin/refactoring/bug-fix`.
5. Closed GitHub issues **#57**, **#60**, **#61**, and **#62** with root-cause and verification comments.
