# Implementation Plan: Configured & Custom KPI Integration in Reports and Performance Optimization

**Status:** Pending Approval (Do Not Code Yet)  
**Problem Statement:** In STARS, Managers can create role-based KPI configurations and custom KPI formulas under **KPI Configuration** (`KpiConfigurationTab`), **but those configured KPIs and custom formulas cannot be reliably selected or used in Reports** (`Reports → KPI Tracking` and its PDF/Excel exports). Specifically, selecting a KPI configuration in the default Company-level Reports view is silently dropped by the backend engine; Coordinators get `403 Forbidden` (plus false-positive `AccessDenied` audit logs) and never see the template selector; role-scoped KPI templates conflict with the default `"All Roles"` filter and omit the `Dispatcher` role; same-day effective KPIs and tasks are excluded by midnight `endDate` truncation; version labels, custom formula badges, dynamic trend tabs, and scope exports ignore configured/custom KPIs.  
**Target Architecture:** Full-Scope `configurationId` Propagation & Role-Aligned Resolution + Inclusive End-of-Day Normalization + `CoordinatorAndAbove` Cached Read-Only Template Catalog (`GET /api/kpi/templates`, 0 DB queries on hit) + Bounded AST Memoization in `SafeFormulaParser` + Dynamic Custom-Metric Cards, Trend Tabs, Role-Template Sync, and Formula-Aware Scope Exports.  
**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). Zero new NuGet or npm packages. Zero database schema changes required.

---

### Repository & Branch Mapping

> [!NOTE]
> Per repository branching discipline, **all backup, feature, and step branches must branch directly from `origin/main`** (never from an unmerged local feature branch).

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-kpi-reports-integration` | `feature/kpi-reports-integration-and-perf` | `step-1-backend-kpi-scope-templates-ast-and-exports`, `step-2-frontend-kpi-reports-template-sync-and-ui`, `step-3-regression-edge-case-and-perf-verification` |

- **Archive Destination (Post-Verification):** `docs/archived_implementation_plans/KPI_REPORTS_INTEGRATION_AND_PERF_PLAN.md`
- **Report Destination (Post-Verification):** `docs/reports/KPI_REPORTS_INTEGRATION_AND_PERF_REPORT.md`

---

## 1. Root Cause Analysis (Fullstack Audit)

Tracing the full lifecycle from **KPI Configuration** (`KpiConfigurationTab.tsx` → `KpiController.cs`) to **Reports** (`ReportsTab` → `KpiDrillDownView.tsx` → `KpiScopeControls.tsx` → `KpiMetricCards.tsx` → `KpiDrillDownTable.tsx` → `KpiController.cs` → `KpiCalculationEngine.cs` → `SafeFormulaParser.cs` → `KpiExportService.cs`) identified **7 concrete, interacting defects**:

### RC-1 (CRITICAL — Backend): `CalculateHierarchicalScopeAsync` Drops `configurationId` at Company Scope (Default Reports View)
- **Where:** `backend/Modules/Analytics/KpiCalculationEngine.cs` (L741 & L767)
- **What Happens:**
  - When a user opens **Reports → KPI Tracking**, the default view is **Company ("All Departments")** scope (`GET /api/kpi/scope?startDate=...&endDate=...&configurationId=<id>`).
  - `CalculateHierarchicalScopeAsync` passes `configurationId` to `LoadConfigurationsAsync` (L712) and `EvaluateEmployeesBatchAsync` (L718), **but omits `configurationId`** in both:
    - L741: `ResolveConfigurationForScopeInMemory(dept.Id, roleFilter, loadedConfigs, defaultSeedConfig)`
    - L767: `ResolveConfigurationForScopeInMemory(null, roleFilter, loadedConfigs, defaultSeedConfig)`
- **Impact:** Selecting any configured or custom-formula KPI template in the default Reports view is silently ignored for the Company KPI cards, `ConfigurationId`, `ConfigurationTitle`, overall score, and every department row — all stay stuck on the seeded Default Logistics Operations KPI.

### RC-2 (CRITICAL — Backend + Frontend): `GET /api/kpi/configurations` Is `ManagerOnly` → `403 Forbidden`, Audit-Log Spam & Missing Template Selector for Coordinators
- **Where:** `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx` (L98–120), `backend/Controllers/KpiController.cs` (L660–661), `backend/Middleware/AuditLogAccessMiddleware.cs` (L42–52)
- **What Happens:**
  - `KpiDrillDownView` calls `GET /api/kpi/configurations?isActive=true` on mount to populate the `Template:` dropdown.
  - Because `/api/kpi/configurations` is `ManagerOnly` (FR-063), every time a **Coordinator** opens Reports → KPI Tracking:
    1. The request fails with `403 Forbidden`.
    2. `AuditLogAccessMiddleware` writes a false-positive `AccessDenied` security audit log (`TargetEntity = "KpiConfiguration"`).
    3. `configOptions` stays empty (`[]`), so the `Template:` selector **never renders** for Coordinators.
- **Fix:** Keep `/api/kpi/configurations` strictly `ManagerOnly` (preserving FR-063 and all security tests). Add a lightweight, read-only, cache-backed `GET /api/kpi/templates` endpoint authorized with `CoordinatorAndAbove` returning only active latest-version template selector metadata (`Id`, `Title`, `TargetRole`, `DepartmentId`, `DepartmentName`, `VersionNumber`, `EffectiveStartDate`, `EffectiveEndDate`, `IsActive`, `Metrics` summary).

### RC-3 (HIGH — Backend + Frontend): Role Isolation Mismatch & Missing `Dispatcher` Role in Reports Filter
- **Where:** `backend/Modules/Analytics/KpiCalculationEngine.cs` (L418–425, L499–506, L682–689, L1183–1188, L1210–1214), `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiScopeControls.tsx` (L159–171, L220–243)
- **What Happens:**
  - Under FR-058, every new KPI configuration requires a `TargetRole` (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, or `Courier`).
  - `KpiScopeControls.tsx` **omits `Dispatcher`** from its Role dropdown (only lists 4 roles).
  - When a user selects a role-scoped template (e.g., `Courier Delivery KPI (Courier)`) while `Role` is `"All Roles"` (default), the backend evaluates non-Courier employees and aggregates their tasks into the Courier KPI formula while scoring them under other configs. Conversely, if `Role` is set to `"Encoder"` and the user picks a `"Courier"` template, `AppliesToRole` returns `false` and **silently drops the selected template**.
- **Fix:**
  - Add `Dispatcher` to `KpiScopeControls.tsx` (aligned with `KPI_ROLES`).
  - In `KpiScopeControls.tsx` / `KpiDrillDownView.tsx`: selecting a role-scoped template automatically aligns `filters.role` to that template's `targetRole` (and shows a clear active-template indicator); changing `filters.role` clears an incompatible `configurationId` and filters/highlights matching templates.
  - On the backend (`CalculateHierarchicalScopeAsync`, `CalculateDepartmentKpiAsync`, `CalculateTeamKpiAsync`): when `configurationId` is explicitly supplied and `roleFilter == null`, if the specified configuration has a non-empty `TargetRole`, automatically scope the employee query to that `TargetRole` (and reflect it in `RoleFilter`). This enforces FR-058 strict role isolation and guarantees mathematical consistency across Company, Department, Team, and Employee levels.

### RC-4 (HIGH — Backend): Date-End Midnight Truncation Excludes Same-Day Tasks & Newly Created KPI Configs
- **Where:** `backend/Modules/Analytics/KpiCalculationEngine.cs` (L43–44, L394–395, L475–476, L557–558, L1129)
- **What Happens:**
  - `KpiDrillDownView` sends date-only strings (`endDate=YYYY-MM-DD`), which ASP.NET Core binds to `YYYY-MM-DDT00:00:00Z` (midnight at the *start* of today).
  - `KpiCalculationEngine` compares `c.EffectiveStartDate <= normalizedEnd` and task timestamps `<= normalizedEnd` without extending date-only `endDate` to end-of-day (`23:59:59.9999999Z`), excluding tasks completed today and newly saved KPI configurations whose `EffectiveStartDate` has a same-day non-zero timestamp.
- **Fix:** Introduce a shared helper `NormalizeDateRange(DateTime startDate, DateTime endDate)` in `KpiCalculationEngine` that normalizes date-only `endDate` (`endDate.TimeOfDay == TimeSpan.Zero`) to inclusive end-of-day (`endDate.Date.AddDays(1).AddTicks(-1)`), matching `ReportService.GetKpiTrackingAsync` (L31).

### RC-5 (HIGH — Frontend): Version Field Mismatch, Stale Template List, Hardcoded Trend Tabs & Missing Custom Formula Display/Export Wiring
- **Where:** `KpiDrillDownView.tsx` (L25–30, L98–120, L417–435, L588–636), `KpiMetricCards.tsx` (L105–198), `KpiDrillDownTable.tsx` (L545–565)
- **What Happens:**
  - `KpiDrillDownView.tsx` L111 reads `c.version ?? c.Version`, whereas the backend DTO property is `versionNumber` — so version labels (`v2`, `v3`) never appear.
  - `KpiDrillDownView.tsx` fetches templates only once on mount with no invalidation hook from `KpiConfigurationTab`.
  - `KpiDrillDownView.tsx` L417–435 & L598–608 hardcode 4 trend tabs (`Overall`, `Tasks`, `Delivery`, `Accuracy`) and look up `TASK_COMPLETION_RATE` (while the backend default seeder uses `COMPLETION_RATE`), completely omitting custom KPI metrics/formulas.
  - `KpiMetricCards.tsx` does not show custom formula badges/expressions or `configurationVersion` on the scope banner.
  - `KpiDrillDownTable.tsx` L548 & L558 call `exportScorecard(emp.employeeId, format, data.periodStart, data.periodEnd)` **without passing `configurationId`**, causing employee PDF/Excel exports from Reports to ignore the selected template.

### RC-6 (MEDIUM — Backend): Scope PDF & Excel Exports Omit Configured/Custom KPI Metrics
- **Where:** `backend/Modules/Analytics/KpiExportService.cs` (L283–512), `backend/Models/DTOs/KpiScopeEvaluationDTOs.cs`
- **What Happens:**
  - `ExportHierarchyScopePdf` and `ExportHierarchyScopeExcel` only export hardcoded task count columns (`Assigned`, `Done`, `OTIF`, `Accurate`, `Rework`, `Hours`) and omit `scopeResult.Metrics` (configured/custom KPI names, formulas, targets, weights, actual values, ratings, weighted scores) and `ConfigurationVersion`.
- **Fix:** Add `ConfigurationVersion` (`int?`) to `KpiHierarchyScopeResultDTO`, `DepartmentKpiEvaluationResultDTO`, and `TeamKpiEvaluationResultDTO`, and include a clean **Configured KPI Metrics Breakdown** table in `ExportHierarchyScopePdf` and a `"KPI Metrics"` summary section/worksheet in `ExportHierarchyScopeExcel` (including custom formula expressions when present).

### RC-7 (PERFORMANCE — Backend + Frontend): Repeated Custom Formula Parsing in Batch Evaluations & Uncached Template Lookups
- **Where:** `backend/Modules/Analytics/SafeFormulaParser.cs` (L112–131), `backend/Modules/Analytics/KpiConfigurationCache.cs`, `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx`
- **What Happens:**
  - `SafeFormulaParser.EvaluateFormula` re-tokenizes, re-parses the AST, and copies the variables dictionary on **every** employee/team/department evaluation (e.g., 200 employees × 3 custom formulas = 600 redundant lex/parse passes + 600 dictionary allocations per report request).
  - `KpiDrillDownView` hits the DB via `GET /api/kpi/configurations` on every mount instead of a cached read-only catalog.

---

## 2. Standards & Credible Source Justification for Design Decisions & Values

Every architectural choice, access-control boundary, date-interval convention, caching strategy, and KPI reporting rule in this plan is backed by authoritative standards — **zero ad-hoc or invented values**:

| Finding / Design Choice | Concrete STARS Implementation | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-2: Separate Read-Only `GET /api/kpi/templates` (`CoordinatorAndAbove`) vs `GET /api/kpi/configurations` (`ManagerOnly`)** | Keep configuration CRUD & formula builder strictly `ManagerOnly` (FR-063); expose a minimal read-only template catalog for Reports under `CoordinatorAndAbove`. | **NIST SP 800-53 Rev. 5 (AC-6 Least Privilege)** & **OWASP ASVS v4.0.3 §4.1 (Access Control Design)** require granting operational roles only the minimum read-only data needed to perform their function without relaxing administrative write boundaries or triggering false-positive security denials. | [NIST SP 800-53 Rev. 5 AC-6](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AC-06) · [OWASP ASVS v4.0.3](https://owasp.org/www-project-application-security-verification-standard/) |
| **RC-4: Inclusive End-of-Day UTC Range (`endDate.Date.AddDays(1).AddTicks(-1)`)** | When `endDate` is date-only (`TimeOfDay == TimeSpan.Zero`), normalize to `23:59:59.9999999Z` (matching `ReportService.cs` L31). | **ISO 8601-1:2019** & **.NET DateTime Range Best Practices** establish that user-selected calendar date ranges (`YYYY-MM-DD` to `YYYY-MM-DD`) are inclusive of the entire end calendar day; truncating at `00:00:00Z` causes off-by-one exclusion of same-day records. | [ISO 8601 Date and Time Format](https://www.iso.org/iso-8601-date-and-time-format.html) · [Microsoft Learn: Best practices for DateTime](https://learn.microsoft.com/en-us/dotnet/standard/datetime/choosing-between-datetime) |
| **RC-5 & RC-6: Display Active Config Version, Formula Expression, Target, Weight & Rating in Reports & Exports** | Show `configurationTitle` + `v{configurationVersion}`, custom formula badge/expression on cards, dynamic trend tabs per metric, and full `Metrics` breakdown in PDF/Excel exports. | **ISO 22400-2 (KPIs for Operations Management)** specifies that operational KPIs must expose their definition, formula, unit, target, and scope context so reports remain transparent and auditable. | [ISO 22400-2:2014 Overview](https://www.iso.org/standard/54497.html) |
| **RC-7: Bounded AST Memoization (`ConcurrentDictionary<string, ExprNode>`, max `256` entries) in `SafeFormulaParser`** | Cache immutable parsed ASTs by trimmed formula string (capped at 256 entries to bound memory) and avoid copying `variables` when already an `OrdinalIgnoreCase` dictionary. | **OWASP Injection Prevention Cheat Sheet** (safe AST evaluation without dynamic code execution) + **Microsoft Learn: .NET Performance & Caching Guidelines** — memoizing immutable parse trees removes repeated lex/parse CPU & GC allocations across batch evaluations while bounding memory growth. | [OWASP Injection Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Injection_Prevention_Cheat_Sheet.html) · [Microsoft Learn: Caching in .NET](https://learn.microsoft.com/en-us/dotnet/core/extensions/caching) |
| **RC-7: 60s `IMemoryCache` TTL with Immediate Write Invalidation (`KpiConfigurationCache`)** | Cache both `ActiveConfigurationsKey` and `ReportTemplatesKey` for `60s` and invalidate both on every Manager `POST`/`PUT`/`DELETE` in `KpiController`. | **Microsoft Learn: Cache in-memory in ASP.NET Core** recommends bounded TTLs combined with explicit invalidation on write paths to achieve `O(1)` read throughput with immediate read-after-write consistency. | [Microsoft Learn: Cache in-memory in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/caching/memory) |

---

## 3. End-to-End Architecture & Performance Summary

```mermaid
flowchart LR
    M["Manager: KPI Configuration Tab"] -->|"POST/PUT/DELETE /api/kpi/configurations"| KC["KpiController"]
    KC -->|"Write DB + AuditLog"| DB[("PostgreSQL")]
    KC -->|"Immediate Invalidate"| Cache["KpiConfigurationCache (IMemoryCache 60s)"]
    M -->|"clearKpiScopeCache() + clearKpiTemplatesCache()"| FE["Reports: KpiDrillDownView"]

    FE -->|"GET /api/kpi/templates (CoordinatorAndAbove)"| KC
    KC -->|"O(1) Cache Hit (0 DB queries)"| Cache
    FE -->|"GET /api/kpi/scope?configurationId&role&startDate&endDate"| KC
    KC --> Engine["KpiCalculationEngine"]
    Engine -->|"Inclusive End-of-Day + Role-Aligned Scope + ConfigId Propagation"| Cache
    Engine -->|"Cached AST (0 re-parse)"| Parser["SafeFormulaParser"]
    KC -->|"GET /api/kpi/export/scope & /export/scorecard"| Export["KpiExportService (PDF + Excel w/ Configured Metrics & Formulas)"]
```

| Optimization | Before | After | Measurable Impact |
| :--- | :--- | :--- | :--- |
| **1. Bounded AST Memoization (`SafeFormulaParser`)** | Re-tokenizes, re-parses AST, and clones variables dict on every employee × custom metric | Cached immutable `ExprNode` AST (cap 256) + zero-copy `OrdinalIgnoreCase` dict fast path | Eliminates `O(N × M)` lex/parse allocations in batch scope evaluation |
| **2. Cached Read-Only Template Catalog (`GET /api/kpi/templates`)** | `GET /api/kpi/configurations` (DB query for Manager; `403` + AuditLog write for Coordinator) | Served from `KpiConfigurationCache` (`IMemoryCache`, 60s TTL, write-invalidated) | **0 DB queries** on warm cache; **0 false-positive 403 audit writes** for Coordinators |
| **3. Client-Side Template Cache + Sync Invalidation** | Re-fetches `/api/kpi/configurations` on every mount; never refreshed on save if cached | 60s module cache invalidated immediately by `KpiConfigurationTab` on save/delete | Instant Reports tab switches with guaranteed read-after-write freshness |
| **4. Single-Pass Role-Scoped Employee Query** | Loads all roles even when a role-specific `configurationId` is selected | Filters `Users` at SQL level when `configurationId` implies a `TargetRole` | Fewer employee rows, fewer task rows, faster batch aggregation |

---

## 4. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval before creating branches or editing source files.
- **Fullstack Alignment (Zero Disconnected Layers):** Backend DTOs (`KpiReportTemplateOptionDTO`, `KpiHierarchyScopeResultDTO`, `DepartmentKpiEvaluationResultDTO`, `TeamKpiEvaluationResultDTO`) and Frontend interfaces (`KpiConfigurationOption`, `KpiHierarchyScopeResultDTO`, `KpiScopeControls`, `KpiMetricCards`, `KpiDrillDownTable`, `KpiDrillDownView`) must match 1:1.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or npm packages.**
  - **Zero DB migrations required** (all required columns/indexes already exist from `AddRoleBasedKpiVersioningAndCalcParams`).
  - Keep `/api/kpi/configurations` strictly `ManagerOnly` (FR-063 intact).
- **Regression, Performance & Edge-Case Verification:**
  - Run full backend (`dotnet test`) and frontend (`npm --prefix frontend test`) regression suites + production builds.
  - Run targeted performance benchmark verifying cached template lookup (`0` DB queries) and custom-formula batch evaluation speed with AST memoization.
  - Verify all edge cases (`EC-01` .. `EC-10`) in Phase 4.
- **3-Failure Escalation Rule:** If coding, build, or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current state, write a concise failure report in `docs/reports/`, and notify the user instead of retrying indefinitely.
- **Git Branching, Backup Point & PR Discipline:**
  - Always `git fetch origin` and branch directly from `origin/main`.
  - Create and push `backup/main-before-kpi-reports-integration` from `origin/main` before any edits.
  - Use one step branch (`step-N-...`) per phase; merge into `feature/kpi-reports-integration-and-perf` after phase verification passes.
  - Open PR to `origin/main` via `gh pr create` with **zero AI attribution** in commits, PR title, or PR body.
- **Post-Verification Archival & Reporting:**
  1. Check off all steps and archive this plan to `docs/archived_implementation_plans/KPI_REPORTS_INTEGRATION_AND_PERF_PLAN.md`.
  2. Write a comprehensive verification report to `docs/reports/KPI_REPORTS_INTEGRATION_AND_PERF_REPORT.md` listing all created/modified files, regression results, edge-case results, and performance benchmarks.

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 1 — Git Safety, Backup Point & Test Baselines
- [x] **1.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **1.2** Create and push backup branch `backup/main-before-kpi-reports-integration` directly from `origin/main`.
- [x] **1.3** Create and checkout feature branch `feature/kpi-reports-integration-and-perf` directly from `origin/main`.
- [x] **1.4** Capture clean baseline test runs before any edits:
  - Backend: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
  - Frontend: `npm --prefix frontend test -- --run`

### Phase 2 — Backend: KPI Scope Resolution, Cached Templates Endpoint, AST Memoization & Export Alignment
*(Branch: `step-1-backend-kpi-scope-templates-ast-and-exports` from `feature/kpi-reports-integration-and-perf`)*
- [x] **2.1** **DTOs & Cache Keys (`KpiConfigurationDTOs.cs`, `KpiScopeEvaluationDTOs.cs`, `KpiConfigurationCache.cs`):**
  - Add lean `KpiReportTemplateOptionDTO` (`Id`, `Title`, `TargetRole`, `DepartmentId`, `DepartmentName`, `VersionNumber`, `EffectiveStartDate`, `EffectiveEndDate`, `IsActive`, `Metrics`: list of `{ MetricCode, Name, Unit, Weight, IsCustomFormula, CustomFormula }`).
  - Add `ConfigurationVersion` (`int?`) to `KpiHierarchyScopeResultDTO`, `DepartmentKpiEvaluationResultDTO`, and `TeamKpiEvaluationResultDTO`.
  - Add `ReportTemplatesKey` to `KpiConfigurationCache` and invalidate both `ActiveConfigurationsKey` and `ReportTemplatesKey` inside `KpiConfigurationCache.Invalidate`.
- [x] **2.2** **Fix `KpiCalculationEngine.cs` (`RC-1`, `RC-3`, `RC-4`):**
  - Add `NormalizeDateRange(startDate, endDate)` so date-only `endDate` (`TimeOfDay == TimeSpan.Zero`) becomes inclusive end-of-day (`endDate.Date.AddDays(1).AddTicks(-1)`), ensuring same-day KPI configs and tasks are included.
  - Pass `configurationId` to `ResolveConfigurationForScopeInMemory` in `CalculateHierarchicalScopeAsync` at **both** Department rollup (L741) and Company rollup (L767).
  - When `configurationId` is explicitly provided and `roleFilter == null`, resolve the target configuration first; if it has a non-empty `TargetRole`, parse and apply it as the effective `roleFilter` for the employee query (Department, Team, and Company scopes) so cross-role tasks never pollute a role-specific KPI evaluation.
  - Populate `ConfigurationVersion = config.VersionNumber` on Company, Department, Team, and Employee scope results.
- [x] **2.3** **Add Bounded AST Memoization in `SafeFormulaParser.cs` (`RC-7`):**
  - Add a thread-safe bounded AST cache (`ConcurrentDictionary<string, ExprNode>`, max `256` entries) in `SafeFormulaParser.EvaluateFormula` and skip cloning `variables` when it is already a `Dictionary<string, double>` using `StringComparer.OrdinalIgnoreCase`.
- [x] **2.4** **Add Cached Read-Only `GET /api/kpi/templates` in `KpiController.cs` (`RC-2`):**
  - Add `[HttpGet("templates")]` with `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]` (leaving `/api/kpi/configurations` strictly `ManagerOnly`).
  - Serve active latest-version (non-superseded) KPI configurations + default fallback from `KpiConfigurationCache` (`IMemoryCache`, 60s TTL, invalidated on every create/version/delete) via lean `.AsNoTracking().AsSplitQuery()` projection on cache miss.
  - Also pass `ConfigurationVersion = empResult.ConfigurationVersion` in `KpiController`'s Employee-scope wrapper (`EvaluateHierarchicalScope` & `ExportHierarchyScope`).
- [x] **2.5** **Include Configured & Custom KPI Metrics in Scope Exports (`KpiExportService.cs`, `RC-6`):**
  - In `ExportHierarchyScopePdf`: display `v{ConfigurationVersion}` in header and render a compact **Configured KPI Metrics Breakdown** table (Code, Metric + Formula preview if custom, Target, Actual, Weight, Rating, Points) before the Employee Breakdown table.
  - In `ExportHierarchyScopeExcel`: display `Configuration` + version in the summary header and add a dedicated `"KPI Metrics"` worksheet (Code, Name, Custom Formula, Actual, Unit, Target, Weight, G/A/R Thresholds, Rating, Weighted Score).
- [x] **2.6** Build & run backend Analytics/Reporting tests; merge `step-1-...` into `feature/kpi-reports-integration-and-perf`.

### Phase 3 — Frontend: Reports KPI Template Integration, Role Sync, Custom Formula UI & Export Wiring
*(Branch: `step-2-frontend-kpi-reports-template-sync-and-ui` from `feature/kpi-reports-integration-and-perf`)*
- [ ] **3.1** **Update Types & Cache Synchronization (`KpiDrillDown/types.ts`, `KpiDrillDownView.tsx`, `KpiConfigurationTab.tsx`):**
  - Extend `KpiConfigurationOption` with `versionNumber?: number`, `departmentId?: string`, `effectiveStartDate?: string`, `metrics?: Array<{ metricCode: string; name: string; unit: string; weight: number; isCustomFormula?: boolean; customFormula?: string }>`.
  - Add `configurationVersion?: number` to `KpiHierarchyScopeResultDTO`.
  - In `KpiDrillDownView.tsx`: switch template fetch from `/api/kpi/configurations` to `GET /api/kpi/templates`, add a 60s module-level cache with `clearKpiTemplatesCache()`, and call `clearKpiTemplatesCache()` alongside `clearKpiScopeCache()` in `KpiConfigurationTab.tsx` after every create/update/delete.
- [ ] **3.2** **Role-Template Sync & `Dispatcher` Support (`KpiScopeControls.tsx`, `KpiDrillDownView.tsx`):**
  - Add `Dispatcher` to the Role dropdown in `KpiScopeControls.tsx` (matching all 5 canonical `KPI_ROLES`: `Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier`).
  - Show version (`v{versionNumber}`), role label, and custom-formula indicator in the `Template:` dropdown options; filter/prioritize templates compatible with the currently selected Role (while always keeping `Default (Auto-Resolve)`).
  - When a user selects a role-scoped template, automatically synchronize `filters.role` to `template.targetRole` (and `filters.departmentId` if the template is department-scoped) so the selected KPI is immediately applied without silent fallback.
  - When a user changes `filters.role` to a role that conflicts with the currently selected `configurationId`, automatically reset `configurationId` to `undefined` (`Auto-Resolve`).
- [ ] **3.3** **Custom Formula Cards, Dynamic Trend Tabs & Employee Scorecard Export Wiring (`KpiMetricCards.tsx`, `KpiDrillDownView.tsx`, `KpiDrillDownTable.tsx`, `KpiDrillDown.css`):**
  - In `KpiMetricCards.tsx`: display `v{data.configurationVersion}` next to `Config: {data.configurationTitle}`, and render a compact `"Custom"` badge + formula expression preview on cards where `metric.isCustomFormula && metric.customFormula`.
  - In `KpiDrillDownView.tsx`: replace the hardcoded 4 trend tabs (`Overall`, `Tasks`, `Delivery`, `Accuracy`) with **dynamic tabs built from `data.metrics`** (`Overall` + each active metric in `data.metrics`, including custom KPI formulas), formatting chart Y-axis/tooltip with the active metric's `unit` (`%`, `hrs`, etc.) and resetting `trendTab` to `'overall'` if the active metric changes.
  - In `KpiDrillDownTable.tsx`: pass `configurationId` (`data.configurationId`) to `exportScorecard(...)` for both Employee PDF and Excel export buttons.
- [ ] **3.4** Run frontend tests and production build (`npm --prefix frontend run build`); merge `step-2-...` into `feature/kpi-reports-integration-and-perf`.

### Phase 4 — Verification (Unit, Edge-Case, Regression, Performance), Archival, Report & PR
*(Branch: `step-3-regression-edge-case-and-perf-verification` from `feature/kpi-reports-integration-and-perf`)*
- [ ] **4.1** **Backend Unit, Edge-Case & Performance Tests (`backend/Tests/Analytics/`):**
  - Verify all edge cases:
    - `EC-01`: Selecting a custom-formula KPI configuration at **Company** scope applies it to Company metrics, `ConfigurationId`/`ConfigurationTitle`/`ConfigurationVersion`, and Department rows.
    - `EC-02`: Selecting a role-scoped KPI configuration with `roleFilter == null` auto-scopes employees to that `TargetRole` (FR-058 strict role isolation).
    - `EC-03`: Selecting a newly created KPI configuration with `EffectiveStartDate = today` (non-zero UTC time) and date-only `endDate = today` resolves and evaluates same-day tasks cleanly.
    - `EC-04`: `GET /api/kpi/templates` succeeds (`200 OK`) for **Coordinator** and **Manager**, returns only active latest-version templates (excluding superseded parent versions), and does **not** trigger `AuditLogAccessMiddleware` `403` logs.
    - `EC-05`: `GET /api/kpi/configurations` remains `403 Forbidden` for Coordinators and still logs `AccessDenied` (FR-063 regression check).
    - `EC-06`: Custom formula division-by-zero (0 completed/assigned tasks) safely evaluates to `0.0` without throwing or returning `NaN`/`Infinity`.
    - `EC-07`: Scope PDF & Excel exports include configured/custom KPI metrics and custom formula expressions without throwing.
    - `EC-08`: Cache invalidation — creating/updating/deleting a KPI configuration immediately invalidates `KpiConfigurationCache.ReportTemplatesKey` and `ActiveConfigurationsKey`.
  - Add performance benchmark test in `KpiPerformanceOptimizationTests.cs`:
    - Verify `SafeFormulaParser` AST memoization handles `1,000` custom-formula evaluations within strict latency threshold (`< 50 ms`) and `GET /api/kpi/templates` hits `IMemoryCache` with `0` DB queries on repeat calls.
- [ ] **4.2** **Frontend Unit, Alignment & Edge-Case Tests (`frontend/src/test/KpiDrillDown.test.tsx`, `KpiConfiguration.test.tsx`):**
  - Verify `EC-09`: Selecting a custom-formula KPI template in `KpiDrillDownView` syncs `role` filter, passes `configurationId` to `/api/kpi/scope`, renders custom formula badge/expression on `KpiMetricCards`, renders dynamic custom-metric trend tabs, and passes `configurationId` on both Scope and Employee exports.
  - Verify `EC-10`: `Dispatcher` role option is selectable in `KpiScopeControls`; Coordinators receive templates from `/api/kpi/templates` (zero calls to `/api/kpi/configurations`); saving in `KpiConfigurationTab` invalidates both scope and template caches.
- [ ] **4.3** **Full Regression Suite & Builds:**
  - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
  - `npm --prefix frontend test -- --run`
  - `npm --prefix frontend run build`
  - Merge `step-3-...` into `feature/kpi-reports-integration-and-perf`.
- [ ] **4.4** **Archival, Report & Pull Request:**
  - Mark all steps `[x]` and move this plan to `docs/archived_implementation_plans/KPI_REPORTS_INTEGRATION_AND_PERF_PLAN.md`.
  - Create `docs/reports/KPI_REPORTS_INTEGRATION_AND_PERF_REPORT.md` with modified/created files, architecture summary, edge-case matrix, regression test counts, and performance benchmark results.
  - Push `feature/kpi-reports-integration-and-perf` to `origin` and open a PR to `main` via `gh pr create` (with zero AI attribution).
