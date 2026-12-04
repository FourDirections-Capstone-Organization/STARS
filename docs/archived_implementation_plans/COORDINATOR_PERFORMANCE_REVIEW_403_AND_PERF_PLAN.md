# Implementation Plan: Coordinator Performance Review 403 Fix & Fullstack Performance Optimization

> **Status:** Completed — Archived  
> **Target Base Branch:** `origin/main`  
> **Backup Branch:** `backup/main-before-coordinator-performance-review-403-fix`  
> **Feature Branch:** `fix/coordinator-performance-review-403-and-perf`  
> **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/COORDINATOR_PERFORMANCE_REVIEW_403_AND_PERF_PLAN.md`  
> **Report Destination (Post-Verification):** `docs/reports/COORDINATOR_PERFORMANCE_REVIEW_403_AND_PERF_REPORT.md`

---

## 1. Problem Statement & Root Cause Analysis

### Reported Defect
When logged in as a **Coordinator** (e.g., `Jaycee Yoder`, `role: "Coordinator"` in JWT) and navigating to **Coordinator → Performance Reviews** (`OpAdmin_Dashboard` → `PerformanceReviewTab`), the UI immediately displays an error toast:
- `Request failed with status code 403`
- Console request: `GET /api/performance/templates?activeOnly=true` → **`HTTP/2 403 Forbidden`**
- Review list shows **"No Performance Reviews Found"** even when reviews exist, and clicking **Manage Templates** or **+ New Review Cycle** also fails with `403 Forbidden`.

### Architecture Scan & Root Causes Identified

#### Root Cause 1 — Backend Authorization Policy Mismatch (`PerformanceEvaluationController.cs`)
- **Frontend UI Intent:**
  - `OpAdmin_Dashboard.tsx` (Coordinator workspace) explicitly exposes both **Performance Reviews** (`PerformanceReviewTab`, lines 12474–12482) and **Settings → Evaluation Templates** (`EvaluationTemplateTab`, lines 12448, 12465–12467), including *Manage Templates*, *+ New Review Cycle*, rating grids, workflow transitions, AI recommendations, development plans, and CSV export.
  - `AuthorizationPolicies.cs` already defines `AuthorizationPolicies.CoordinatorAndAbove` (`Manager`, `Coordinator`), which is the established pattern used across `TaskTemplateController`, `TeamController`, and `KpiController` (aligned previously in `hotfix/coordinator-reports-kpi-scope-403`).
- **Backend Defect (9 `[Authorize]` attributes):**
  - `backend/Controllers/PerformanceEvaluationController.cs` restricts all administrative/management endpoints to `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` instead of `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]`:
    1. `GET /api/performance/templates` (`GetAllTemplates`, line 58) — **directly causes the reported 403 toast on mount**
    2. `GET /api/performance/templates/{id:guid}` (`GetTemplateById`, line 86)
    3. `POST /api/performance/templates` (`CreateTemplate`, line 104)
    4. `PUT /api/performance/templates/{id:guid}` (`UpdateTemplate`, line 137)
    5. `DELETE /api/performance/templates/{id:guid}` (`DeleteTemplate`, line 168)
    6. `POST /api/performance/reviews` (`CreateReview`, line 194)
    7. `POST /api/performance/reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}` (`GenerateAiRecommendation`, line 735)
    8. `PUT /api/performance/reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}` (`UpdateAiRecommendation`, line 769)
    9. `POST /api/performance/reviews/{reviewId:guid}/development-plan/{employeeId:guid}` (`CreateDevelopmentPlan`, line 897)

#### Root Cause 2 — Controller Role Helper Excludes `Coordinator` (`PerformanceEvaluationController.cs`)
- `IsManagerOrAdmin()` (lines 1270–1290) only checks `Manager`, `Admin`, and `SystemAdmin` — it returns `false` for `Coordinator`.
- Because `CanAccessEmployeeData(Guid employeeId)` and all review/rating/workflow/export endpoints rely on `IsManagerOrAdmin()`, **every remaining endpoint in `PerformanceEvaluationController.cs` is also broken for Coordinators**:
  - `GET /api/performance/reviews` (line 307): Restricts Coordinators to only reviews where they are the evaluated employee (`r.EmployeeId == currentUserId`), causing the empty **"No Performance Reviews Found"** state.
  - `GET /api/performance/reviews/{id:guid}` (lines 398, 433): Returns `403 Forbidden` when opening any team/department/employee review.
  - `GET /api/performance/reviews/{id:guid}/score` (lines 475, 483): Returns `403`/`404` for Coordinator.
  - `PUT /api/performance/reviews/{id:guid}/ratings` (lines 567, 575, 587): Blocks Coordinator from submitting `ManagerReview` ratings (`403 Forbidden`).
  - `POST /api/performance/reviews/{id:guid}/transition` (line 686): Blocks Coordinator from advancing/reverting workflow stages (`Draft → SelfAssessment`, `ManagerReview → HrReview`, etc.).
  - `GET /api/performance/reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}` (lines 821, 836): Returns `403 Forbidden`.
  - `GET /api/performance/reviews/{reviewId:guid}/development-plan/{employeeId:guid}` (line 861), `PUT /api/performance/development-plan/{itemId:guid}` (line 1030), `GET /api/performance/employees/{employeeId:guid}/development-plan` (line 1135): Returns `403 Forbidden`.
  - `GET /api/performance/reviews/{id:guid}/export/csv` (lines 1194, 1229): Returns `403 Forbidden`.
- **Security Boundary Preserved:** Non-coordinator employee roles (`Dispatcher`, `Encoder`, `Courier`, `Accountant`) must remain strictly blocked (`403 Forbidden`) from all template endpoints, review creation, other employees' reviews/scores/exports, manager-stage ratings, non-employee workflow transitions, AI recommendation management, and other employees' development plans.

#### Root Cause 3 — Fullstack Performance Bottlenecks in Performance Reviews & Evaluation Templates
1. **Backend — Tracked Entity Graphs & Cartesian Explosion (`EvaluationTemplateService.cs` lines 211–254):**
   - `GetAllTemplatesAsync` and `GetTemplateByIdAsync` omit `.AsNoTracking()` and `.AsSplitQuery()` while combining multi-level collection `.Include(t => t.Sections).ThenInclude(s => s.Criteria)` with `.Include(t => t.RatingBands)`. On PostgreSQL, this triggers a Cartesian product (`|Criteria| × |RatingBands|` rows per template) plus full EF Core change-tracking overhead on read-only queries.
2. **Backend — Heavy Over-Fetching on Review List (`PerformanceEvaluationController.cs` lines 298–367):**
   - `GetReviews` uses 5 `.Include(...)` joins (`Template`, `Department`, `Team`, `Employee`, `Reviewer`) and materializes full entities (including `Users` auth/lockout columns and large `FrozenScoresJson` payloads on finalized reviews), only to immediately project them into `PerformanceReviewSummaryDTO`.
   - `CreateReview` (line 214) calls `_templateService.GetTemplateByIdAsync` (loading all sections, criteria, rating bands, department, and creator) just to verify the template exists and read `template.Title`.
3. **Backend — N+1 Database Queries in `UpdateRatings` (`PerformanceEvaluationController.cs` lines 618–655):**
   - Upserting criterion ratings loops through `normalizedRatings` and executes `await _context.CriterionRatings.FirstOrDefaultAsync(...)` once **per criterion** (15–20 sequential DB round-trips per save).
4. **Backend — Redundant Full `Ratings` Load in `GetReviewById` & `ExportReviewCsv` (`PerformanceEvaluationController.cs` lines 387–390, 1183–1186):**
   - Both endpoints `.Include(r => r.Ratings)` solely for the non-privileged access check before calling `_scoringService.CalculateReviewScoreAsync(id)`, which queries the full review + ratings again. For Managers/Coordinators, this loads the entire `Ratings` collection twice unnecessarily.
5. **Frontend — Redundant Template Re-fetches & Duplicate `/api/User` Calls (`PerformanceReviewTab.tsx`):**
   - `loadData()` (lines 254–336) bundles `fetchTemplates({ activeOnly: true })` inside the same `useCallback` that depends on `[filterStatus, filterScope, startDate, endDate, error]`. Every filter change re-fetches active templates unnecessarily.
   - The employee-fetching `useEffect` (lines 167–251) includes `teamsList` in its dependency array, causing **two** back-to-back `GET /api/User?pageNumber=1&pageSize=200` requests on mount (once with initial `[]`, and again as soon as `/api/Team` resolves).

---

## 2. Proposed Optimal Fullstack Solution (Simple, Direct & Aligned)

1. **Backend RBAC Alignment (`PerformanceEvaluationController.cs`):**
   - Update the 9 `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` attributes on template, review creation, AI recommendation, and development plan endpoints to `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]`.
   - Rename `IsManagerOrAdmin()` → `IsCoordinatorOrAbove()` (matching `KpiController.cs`) and include `UserRole.Coordinator` in both claim and `User.IsInRole(...)` checks.
   - Keep `CanAccessEmployeeData(Guid employeeId)` backed by `IsCoordinatorOrAbove()` so `Dispatcher`, `Encoder`, `Courier`, and `Accountant` remain strictly scoped to their own data (`403 Forbidden` on any unauthorized access).
   - Update XML doc comments and error messages cleanly to reflect Coordinator & Manager access.

2. **Backend Query & Latency Optimizations (Straightforward, Zero New Dependencies):**
   - **`EvaluationTemplateService.cs`:** Add `.AsNoTracking().AsSplitQuery()` to `GetAllTemplatesAsync` and `GetTemplateByIdAsync`.
   - **`PerformanceEvaluationController.cs` (`GetReviews`):** Replace the 5 `.Include(...)`s + in-memory `MapToSummaryDTO` loop with a direct SQL `.Select(r => new PerformanceReviewSummaryDTO { ... })` projection on the `.AsNoTracking()` query (excludes `FrozenScoresJson` and unused `User` columns from SQL `SELECT`).
   - **`PerformanceEvaluationController.cs` (`CreateReview`):** Validate template existence and fetch `Title` via a single lightweight `.AsNoTracking().Where(t => t.Id == request.TemplateId).Select(t => t.Title).FirstOrDefaultAsync(...)` instead of loading the entire template graph.
   - **`PerformanceEvaluationController.cs` (`UpdateRatings`):** Pre-load existing `CriterionRatings` for `(reviewId, targetEmployeeId)` in **1 query** (`ToDictionaryAsync(r => r.CriterionId)`), then upsert in-memory and save once (`O(1)` DB round-trips instead of `O(N)`).
   - **`PerformanceEvaluationController.cs` (`GetReviewById` & `ExportReviewCsv`):** Use a lightweight projection (`Id`, `Title`, `Scope`, `EmployeeId`, plus `HasRatingForCurrentUser` only when `!IsCoordinatorOrAbove()`) instead of `.Include(r => r.Ratings)` before invoking `_scoringService.CalculateReviewScoreAsync(id)`.

3. **Frontend Alignment & Call Optimizations (`PerformanceReviewTab.tsx`):**
   - Separate `loadTemplates` (run once on mount and on manual Refresh) from `loadReviews` (run on mount, Refresh, and filter changes) so changing `Scope`, `From`, or `To` does not redundantly re-fetch `GET /api/performance/templates?activeOnly=true`.
   - Eliminate the duplicate `GET /api/User?pageNumber=1&pageSize=200` call on mount by decoupling the `/api/User` fetch from `teamsList` state changes (use a ref for team-member fallback if `/api/User` fails or returns empty).
   - Verify `EvaluationTemplateTab.tsx` and `ReviewDetailView.tsx` remain cleanly aligned with all updated backend contracts.

---

## 3. Execution Guardrails

- **Minimal & Maintainable:** Modify only the Performance Evaluation controller, template service, `PerformanceReviewTab.tsx`, and their unit/regression/performance tests. No unnecessary abstractions, caching frameworks, or new dependencies.
- **Fullstack Alignment:** Every frontend call in `PerformanceReviewTab.tsx`, `EvaluationTemplateTab.tsx`, `ReviewDetailView.tsx`, and `performanceEvaluationService.ts` must align 1:1 with `PerformanceEvaluationController.cs` policies, routes, and DTOs.
- **3-Strike Failure Stop Rule:** If any coding, build, or test step fails **3 consecutive times**, **STOP immediately**, notify the user, and write a concise failure report in `docs/reports/` rather than retrying indefinitely.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 0 — Git Safety & Branch Setup
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create backup branch from `origin/main`: `backup/main-before-coordinator-performance-review-403-fix` and push backup ref to `origin`.
- [x] **0.3** Create and checkout feature branch from `origin/main`: `fix/coordinator-performance-review-403-and-perf`.
- [x] **0.4** Verify clean baseline build & existing backend/frontend tests pass before making edits.

### Phase 1 — Backend RBAC Fix & Query Performance Optimization
- [x] **1.1** Update `backend/Controllers/PerformanceEvaluationController.cs` RBAC:
  - Replace `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` with `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]` on all 9 administrative endpoints (`GetAllTemplates`, `GetTemplateById`, `CreateTemplate`, `UpdateTemplate`, `DeleteTemplate`, `CreateReview`, `GenerateAiRecommendation`, `UpdateAiRecommendation`, `CreateDevelopmentPlan`).
  - Rename `IsManagerOrAdmin()` → `IsCoordinatorOrAbove()` and include `UserRole.Coordinator` (`"Coordinator"`) alongside `Manager`/`Admin`/`SystemAdmin`.
  - Verify `CanAccessEmployeeData` and every non-privileged branch still strictly block `Dispatcher`, `Encoder`, `Courier`, and `Accountant` with `403 Forbidden`.
- [x] **1.2** Optimize queries in `backend/Modules/PerformanceEvaluation/EvaluationTemplateService.cs`:
  - Add `.AsNoTracking().AsSplitQuery()` to `GetAllTemplatesAsync` and `GetTemplateByIdAsync` to eliminate tracking overhead and SQL Cartesian explosion across `Sections → Criteria` and `RatingBands`.
- [x] **1.3** Optimize queries in `backend/Controllers/PerformanceEvaluationController.cs`:
  - Refactor `GetReviews` to use direct SQL `.Select(r => new PerformanceReviewSummaryDTO { ... })` projection on `.AsNoTracking()` (eliminating 5 `.Include(...)`s and excluding `FrozenScoresJson` and unused `User` columns).
  - Refactor `CreateReview` to validate template existence and fetch `Title` with a lightweight `.AsNoTracking().Select(t => t.Title)` query.
  - Refactor `UpdateRatings` to pre-fetch existing `CriterionRatings` in a single `ToDictionaryAsync(r => r.CriterionId)` query instead of N+1 `FirstOrDefaultAsync` calls inside the loop.
  - Refactor `GetReviewById` and `ExportReviewCsv` pre-checks to project only needed fields (avoiding duplicate full `Ratings` loading for Managers/Coordinators).

### Phase 2 — Frontend Alignment & Network Call Optimization
- [x] **2.1** Update `frontend/src/Pages/OpAdmin_Dashboard/PerformanceEvaluation/PerformanceReviewTab.tsx`:
  - Split `loadTemplates` (once on mount + explicit Refresh) from `loadReviews` (mount + filter changes + Refresh) so filter changes do not redundantly call `GET /api/performance/templates?activeOnly=true`.
  - Fix the duplicate `GET /api/User?pageNumber=1&pageSize=200` request on mount by removing `teamsList` from the `/api/User` effect dependency and reading `teamsList` via ref for fallback extraction.
- [x] **2.2** Audit `EvaluationTemplateTab.tsx`, `ReviewDetailView.tsx`, and `performanceEvaluationService.ts` to confirm zero disconnected endpoints, broken role assumptions, or stale error handling for Coordinators.

### Phase 3 — Regression, Security & Performance Verification
- [x] **3.1** Add/update backend unit & RBAC tests in `backend/Tests/Analytics/PerformanceEvaluationControllerTests.cs` and `EvaluationTemplateServiceTests.cs`:
  - Verify `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]` metadata on all 9 template/review/AI/dev-plan endpoints.
  - Verify `UserRole.Coordinator` succeeds (`200 OK` / `201 Created`) on `GetAllTemplates`, `CreateReview`, `GetReviews` (sees department/team/other employees' reviews), `GetReviewById`, `GetReviewScore`, `UpdateRatings` (`ManagerReview`), `TransitionReviewStatus`, `CreateDevelopmentPlan`, `UpdateDevelopmentPlanItem`, and `ExportReviewCsv`.
  - Regression-verify non-coordinator employee roles (`UserRole.Courier`, `UserRole.Encoder`, etc.) still receive `403 Forbidden` on unauthorized access.
  - Add performance verification tests confirming:
    - `UpdateRatings` batch upsert handles 20+ criteria cleanly in a single pre-fetch + single save.
    - `GetReviews` projection returns accurate `PerformanceReviewSummaryDTO` fields without tracking overhead.
    - `GetAllTemplatesAsync` returns complete ordered sections/criteria/rating bands with `AsNoTracking`.
- [x] **3.2** Add/update frontend regression & call-count tests in `frontend/src/test/PerformanceReviews.test.tsx`:
  - Verify `GET /api/performance/templates?activeOnly=true` is called once on mount and **not** re-called when changing review filters (`scope`, `startDate`, `endDate`).
  - Verify `GET /api/User?pageNumber=1&pageSize=200` is called at most once on mount (no duplicate fetch when `/api/Team` resolves).
  - Verify existing `PerformanceReviews.test.tsx` and `EvaluationTemplates.test.tsx` suites remain 100% green.
- [x] **3.3** Run full regression test suites:
  - Backend: `dotnet test` (Performance Evaluation + Analytics + RBAC test suites).
  - Frontend: `npm test -- --run` (PerformanceReviews, EvaluationTemplates, performanceEvaluationService) + `npm run build` (`tsc` / Vite production build check).

### Phase 4 — Archive, Comprehensive Report & Production PR
- [x] **4.1** Check off all completed items in this plan and archive it to `docs/archived_implementation_plans/COORDINATOR_PERFORMANCE_REVIEW_403_AND_PERF_PLAN.md`.
- [x] **4.2** Create comprehensive verification report at `docs/reports/COORDINATOR_PERFORMANCE_REVIEW_403_AND_PERF_REPORT.md` documenting root causes, modified/created files, RBAC verification results, regression test output, and performance improvements.
- [x] **4.3** Commit all changes cleanly on `fix/coordinator-performance-review-403-and-perf` and push to `origin`.
- [x] **4.4** Create Pull Request to `main` (`origin/main`) using `gh pr create` with full summary and verification checklist.
