# Implementation Plan: Stakeholder UI, Security Hygiene, Biomarker/KPI Cleanup, DMS-FOMS Alignment & Organizational Structure Refactoring

> **Status:** COMPLETED (Dec 10, 2026). All phases verified and archived. Report: `docs/reports/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_REPORT.md`  
> **Source:** 8-page Stakeholder Issue Review PDF (Dec 10, 2026)  
> **Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero new NuGet or npm packages.**

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, both the backup branch and feature branch will be created directly from `origin/main`. Each phase is isolated on its own `step-N-*` branch and merged into the feature branch before opening the PR to `origin/main`.

| Repository | Base / Target Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-stakeholder-ui-security-and-org-cleanup` | `fix/stakeholder-ui-security-and-org-cleanup` | `step-1-audit-logs-pk-removal-and-trusted-device-current`, `step-2-biomarker-scan-ref-and-card-cleanup`, `step-3-remove-legacy-sla-and-report-emojis`, `step-4-dms-foms-header-alignment-and-pill-cleanup`, `step-5-org-structure-assignment-and-transfers-fix`, `step-6-verification-archive-report-and-pr` |

- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_PLAN.md`
- **Comprehensive Report Destination (Post-Verification):** `docs/reports/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Optimal, Straightforward Code (Zero Overengineering):** Modify only the exact backend services/controllers/models and frontend views/hooks/styles required for each categorized issue. Zero new NuGet or npm dependencies, zero redundant wrappers, and zero unnecessary abstractions.
- **Fullstack Alignment (Connected End-to-End):**
  - **Audit Logs:** Backend fallback descriptions (`AuditLogService.cs`) and all 3 frontend dashboard Audit Log tables (`SystemAdmin`, `OpAdmin`, `OpEmployee`) stop exposing raw database primary key UUIDs.
  - **Trusted Devices (`Current Device`):** Backend links `UserSession.TrustedDeviceId` during sign-in/MFA verification and resolves `IsCurrentDevice` across origins (Speedex Portal SSO → STARS) via cookie selector → `UserSession.TrustedDeviceId` → active session fingerprint fallback; frontend renders `"Current Device"` consistently.
  - **Biomarker Scan:** Frontend eliminates synthetic `DepartmentId` UUID prefixes (`${metricName}-${deptId.slice(0,8)}`) and fake `SCAN-YYYYMMDD-001` batch IDs, replacing `Task Ref` with the actual represented subject/metric ID and aligning `Next Scan:` with the backend's UTC midnight schedule.
  - **Legacy SLA Overview Removal:** Backend endpoint (`GET /api/reports/kpi`), service method, DTOs, and tests are removed in lockstep with the frontend toggle, view state, JSX, CSS, and tests.
  - **DMS & FOMS Alignment:** DMS removes `(DMS Integration)` and the redundant `Live Sync ON` toggle while keeping silent visibility-aware polling, adopting FOMS's header design with `Live DMS Feed`, relative sync timestamp, and `Sync Now`; FOMS removes the redundant `AUTOMATED` pill from `Collection Alerts`.
  - **Organizational Structure:** Frontend fetches all paginated users (eliminating the `pageSize=10` cap that hid Encoder `0028`), passes the selected department context into `DepartmentAssignmentModal`, removes hardcoded `"3 Client Departments"` UI constraints, aligns `DepartmentService.cs` error copy with dynamic departments, and updates the `Transfers` banner to clarify that the 3 teams are **default** departments.
- **Regression, Edge-Case & Performance Verification:**
  - Run full backend test suite (`dotnet test`), full frontend test suite (`npx vitest run`), TypeScript check (`npx tsc --noEmit`), and production build (`npm run build`) to ensure zero regressions in unrelated features.
  - Verify every edge case in Section 5.
  - Run performance checks where applicable (Trusted Devices lookup latency, Org Structure parallel user pagination vs. sequential, dead-code/LOC reduction from Legacy SLA removal).
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a failure report in `docs/reports/`, and notify the user before retrying.
- **Archival, Reporting & PR Rules:** Once all phases are verified and checked off:
  1. Archive this plan to `docs/archived_implementation_plans/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_PLAN.md`.
  2. Write a comprehensive report to `docs/reports/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_REPORT.md` (files created/modified, root causes resolved, regression/edge-case/performance results, PR link).
  3. Push the backup branch and feature branch to `origin`, then create a PR into `origin/main` via `gh pr create` with clean engineering language and **zero AI/Claude attribution**.

---

## 2. Issue Categorization & Fullstack Root Cause Audit

All issues from the 8-page PDF have been audited across the backend and frontend and grouped into **5 clean functional categories**:

| Cat | PDF Page(s) | Issue Summary | Root Cause & Exact Files |
| :--- | :--- | :--- | :--- |
| **C1: Security & Data Hygiene** | Page 1 | Audit Log / Activity Logs show raw DB primary key UUIDs (`2922dfc7…` under Actor and `ID: 2922dfc7…` under Target). | `SystemAdmin_Dashboard.tsx` (`L533, L536, L6136–6165, L6217–6232`), `OpAdmin_Dashboard.tsx` (`L662, L12359–12377, L12420–12435`), `OpEmployee_Dashboard.tsx` (`L3893–3911, L3954–3969`), and backend fallback `AuditLogService.cs` (`L292`) render truncated PostgreSQL `Guid` PKs (`UserId`, `TargetEntityId`). |
| **C1: Security & Data Hygiene** | Page 3 (mid) | Trusted Devices (`Profile → Settings`) does not show a `"Current Device"` indicator for the active browser. | `__Host-stars_mfa_device` is host-locked to Speedex Portal (`speedex-system.vercel.app`) on SSO login and is not sent to the STARS origin. `AuthService.GetTrustedDevicesAsync` (`AuthService.cs:3129–3164`) only checks `currentSelectors.Contains(d.Selector)` with no `UserSession` link or fallback. `TrustedDevicesCard.tsx:139` also labels it `"This device"` instead of `"Current Device"`. |
| **C2: Biomarker Scan** | Pages 2 & 3 (top) | `TASK REF` column shows confusing keys (`InactiveEmployee-c467e85b`, `OTIF-3d97c800`). | `useBiomarker.ts:112–114` synthetically concatenates `${a.metricName}-${a.departmentId?.slice(0, 8)}` — exposing the raw 8-char `DepartmentId` UUID! Biomarker alerts are aggregate employee/department/system metrics (not individual tasks) and already carry `employeeNumber`, `departmentName`, and `metricName`. |
| **C2: Biomarker Scan** | Page 4 (#2) | `Biomarker Scan Engine` card shows `SCAN-20261210-001`, `Scanned:`, `Duration: ~1s`, `Next:`. | `useBiomarker.ts:168–177` synthesizes a fake `batchId`, hardcodes `duration: '~1s'`, and computes local midnight instead of backend UTC midnight (`BiomarkerScanService.cs:34–36`). Rendered in `BiomarkerDashboard.tsx:411–425` (plus `batchId` at `L478, L646, L669`). |
| **C3: KPI & Reports Cleanup** | Page 3 (bot) | `Legacy SLA Overview` button and all its dependencies are no longer needed. | Frontend toggle, state, handlers, JSX (`OpAdmin_Dashboard.tsx:5773, 6289–6370, 6816–6821, 6867–6868, 6970–7362`), `KpiDrillDownView.tsx:99,118,566,606`, `KpiDrillDown.css:92–126`, and exclusive backend endpoint `GET /api/reports/kpi` (`ReportController.cs:28–68`, `IReportService.cs:9–14`, `ReportService.cs:24–150+`, `KpiTrackingDTO.cs`, `KpiFilterDTO.cs`, `KPITrackingTests.cs`). |
| **C3: KPI & Reports Cleanup** | Page 4 (#1) | Reports tab dropdowns contain Unicode emojis (`📅 Monthly`, `📊 Quarterly`, `🗓️ Annually`). | `OpAdmin_Dashboard.tsx` `DateRangeEngineField` (`L5677–5681`) embeds Unicode emojis in `<option>` text (`📅`, `📊`, `🗓️`, `🏢`). Lucide SVG icons elsewhere must remain intact. |
| **C4: DMS & FOMS Alignment** | Page 4 (#3–#5) | DMS header needs `(DMS Integration)` & `Live Sync ON` removed and redesigned to match FOMS with `Live DMS Feed`; FOMS `Collection Alerts` needs `AUTOMATED` pill removed. | `DmsDeliveryTab.tsx:144, 926–933, 2290–2407` uses a local `autoSync` toggle and plain white header without `lastSyncedTime`; `FomsFinancialMetricsView.tsx:802–851` uses `.foms-header-bar` + pulsing `Live FOMS Feed` beacon + relative `Synced` time + teal `Sync Now`, and defines `badge: 'Automated'` on `Collection Alerts` (`L864`). |
| **C5: Organizational Structure** | Pages 5–8 | (1) `DepartmentAssignmentModal` misses Encoder `0028`; (2) remove `Employee ID (Search Field - Must exist in database)`; (3) `Assign` button doesn't pre-select/contextually bind the selected department; (4) remove `Required: 3 Client Departments` & `Select one of 3 client departments`; (5) rephrase `Transfers` `Client Department Structure` banner as default departments. | (1) `OrgStructureTab.tsx:2805` calls `api.get('/api/user')` with **no `pageSize`**, hitting `UserController.GetAll` default `pageSize = 10` (clamped max 100 in `UserService.cs:318–321`), hiding all users past row 10! (2–4) `OrgStructureTab.tsx:1419–1575, 1924–1926, 2090–2099, 2543` doesn't pass `selectedDept`, overwrites `selectedDeptId` on employee click (`L1454–1459`), and has hardcoded "3 client departments" copy (also in `DepartmentService.cs:293`). (5) `DefinedDepartmentsBanner` (`OrgStructureTab.tsx:187–239`) hardcodes "three defined departments". |

---

## 3. Target Architecture & Performance-Optimal Design

### 3.1 Cross-Origin `"Current Device"` Resolution (`TrustedDevices`)
```mermaid
flowchart LR
    Req["GET /api/Auth/trusted-devices\n(JWT sid + optional __Host- cookie)"] --> Ctrl["AuthController\nextracts userId, sid, cookie"]
    Ctrl --> Svc["AuthService.GetTrustedDevicesAsync"]
    Svc --> T1{"1. Cookie selector\nmatches device?"}
    T1 -- Yes --> Match["IsCurrentDevice = true\n(Exact cryptographic match)"]
    T1 -- No --> T2{"2. UserSession.TrustedDeviceId\n== device.Id?"}
    T2 -- Yes --> Match
    T2 -- No --> T3{"3. Pre-existing SSO session:\nActive session (Browser, OS, DeviceType)\nmatches latest trusted device?"}
    T3 -- Yes --> MatchSingle["IsCurrentDevice = true\n(Single most-recently-used match)"]
    T3 -- No --> None["IsCurrentDevice = false\n(Browser not trusted)"]
```
- **Zero extra round-trips on the frontend:** Still a single `GET /api/Auth/trusted-devices` call.
- **O(1) / PK-indexed backend query:** Adds a single primary-key lookup on `UserSessions` (`WHERE Id = @sid AND UserId = @userId`, `< 0.5 ms`) only when cookie selector does not already match.
- **Zero migration risk:** Idempotent startup DDL (`ALTER TABLE "UserSessions" ADD COLUMN IF NOT EXISTS "TrustedDeviceId" uuid NULL;`) matches STARS's existing schema rollout pattern and works seamlessly on both PostgreSQL and InMemory EF test providers.

### 3.2 Performance-Optimal Full Employee Loading in `OrgStructureTab`
- **Before:** `GET /api/user` (no query params) → silently returns only **10 users** (`UserController` default), making Encoder `0028` and all users after #10 invisible.
- **After:** Fetch `/api/user?pageNumber=1&pageSize=100` in the existing `Promise.all(...)` inside `fetchAll()`. If `totalPages > 1`, fetch pages `2..totalPages` **in parallel** (`Promise.all`) instead of sequentially.
  - For ≤100 users: **still 1 single HTTP request** (0 extra latency).
  - For 101–500 users: **1 parallel batch** instead of a sequential loop, guaranteeing 100% employee visibility in `DepartmentAssignmentModal` and `TransfersTab` with sub-100ms overhead.
- **Context-Aware `DepartmentAssignmentModal`:** Passing `initialDepartment={selectedDept}` eliminates redundant department re-selection and avoids mutating `selectedDeptId` when clicking an employee row. Employees already in `initialDepartment` are clearly badged (`Already in {dept.name}`) while all other active employees remain immediately selectable.

### 3.3 Performance Optimization Summary

| Area | Before | After | Impact |
| :--- | :--- | :--- | :--- |
| **Trusted Devices Current Detection** | Cookie-only check (fails 100% on Speedex Portal SSO cross-origin). | 3-tier resolution (cookie → indexed `UserSession.TrustedDeviceId` PK lookup → session UA fallback), `< 0.5 ms` overhead. | 100% accurate `"Current Device"` badge across both direct STARS login and Speedex Portal SSO. |
| **Legacy SLA Overview Removal** | ~400 dead lines + 7 unused React states + extra Recharts sub-tree + unused `/api/reports/kpi` backend query/DTOs. | Completely removed across backend & frontend. | Smaller frontend bundle, fewer hooks/re-renders in `OpAdmin_Dashboard`, cleaner backend surface. |
| **Org Structure User Fetch** | Unpaginated `/api/user` returns only 10 users. | `/api/user?pageNumber=1&pageSize=100` + parallel `Promise.all` for `page 2..N` when `totalPages > 1`. | 100% employee discovery (fixes missing `0028`) with 1 request for ≤100 users and zero sequential waterfall for >100 users. |
| **DMS Header Sync** | Redundant `autoSync` toggle state + manual tooltip mismatch (`20s` vs `8s`). | Always-on visibility-aware 8s polling (matching FOMS) + lightweight `lastSyncedTime` display. | Simpler state, consistent UX with FOMS, zero background polling when tab is hidden. |

---

## 4. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and write a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-stakeholder-ui-security-and-org-cleanup` directly from `origin/main`.
- [x] **0.3** Create feature branch `fix/stakeholder-ui-security-and-org-cleanup` directly from `origin/main`.

---

### Phase 1: Security & Data Hygiene — Audit Logs PK Removal & Trusted Devices `"Current Device"`
**Step Branch:** `step-1-audit-logs-pk-removal-and-trusted-device-current` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **1.1 Backend — Remove Raw UUID Fallback in Audit Logs**
  - Edit `backend/Modules/TaskManagement/AuditLogService.cs` (`MapToResponseDTO`, ~L292):
    - Remove the `(#${entry.TargetEntityId.Value.ToString().Substring(0, 8)})` suffix appended when `entry.Description` is empty, keeping the clean human-readable action + entity description.
- [x] **1.2 Frontend — Remove Raw DB Primary Key UUIDs from All Audit/Activity Log Tables**
  - Edit `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`:
    - Remove `shortId` (`log.userId.slice(0, 8)`) display under Actor (`L6136–6165`).
    - Remove `ID: {affectedRecord[1]}` (`log.targetEntityId.slice(0, 8)`) under Affected Record / Target (`L6142–6147, L6217–6232`), displaying only the clean entity type (`log.targetEntity || '—'`).
    - Remove raw UUID fallbacks in `getActivityDescription` (`L533, L536`).
  - Edit `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`:
    - Remove `shortId` under Actor (`L12359–12377`), remove `ID: {affectedId}` under Target (`L12361, L12420–12435`), and remove `(#guid)` fallback in `getActivityDescription` (`L662`).
  - Edit `frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`:
    - Remove `shortId` under Actor (`L3893–3911`) and remove `ID: {affectedId}` under Target (`L3895, L3954–3969`).
- [x] **1.3 Backend — Link `UserSession.TrustedDeviceId` & Cross-Origin `IsCurrentDevice` Resolution**
  - Edit `backend/Models/UserSession.cs`:
    - Add `public Guid? TrustedDeviceId { get; set; }` (nullable FK/reference to `TrustedDevices.Id`).
  - Edit startup DDL / `AppDbContext` configuration (matching existing idempotent DDL pattern):
    - Ensure `ALTER TABLE "UserSessions" ADD COLUMN IF NOT EXISTS "TrustedDeviceId" uuid NULL;` runs safely on startup.
  - Edit `backend/Modules/AuthenticationAndCredentials/AuthService.cs` & `IAuthService.cs`:
    - When creating a `UserSession` after a trusted-device MFA bypass or after MFA verification with `rememberDevice == true`, persist `session.TrustedDeviceId = trustedDevice.Id`.
    - Extend `GetTrustedDevicesAsync(Guid userId, string? currentDeviceToken = null, Guid? currentSessionId = null)`:
      1. First match via `currentSelectors.Contains(d.Selector)` (cookie jar).
      2. If no device matched and `currentSessionId.HasValue`, load the active `UserSession` (`Id == currentSessionId && UserId == userId && RevokedAt == null`) with `AsNoTracking()`:
         - If `session.TrustedDeviceId.HasValue`, mark the matching active trusted device as `IsCurrentDevice = true`.
         - Else (pre-existing SSO sessions created before this column), match the single most-recently-used active trusted device whose `(Browser, OperatingSystem, DeviceType)` matches the session (preferring matching `IpAddress` if multiple devices share the same browser/OS).
      3. Order results with `IsCurrentDevice` first, then `LastUsedAt` descending.
  - Edit `backend/Controllers/AuthController.cs` (`GetTrustedDevices`, ~L451–461):
    - Extract `currentSessionId` from JWT `sid` claim and pass it to `GetTrustedDevicesAsync(userId, ReadTrustedDeviceCookie(), currentSessionId)`.
- [x] **1.4 Frontend — Update `TrustedDevicesCard` Label to `"Current Device"`**
  - Edit `frontend/src/components/TrustedDevicesCard/TrustedDevicesCard.tsx`:
    - Rename the current-device pill text at `L139` from `This device` to `Current Device` (keeping `data-testid="trusted-device-current"`).
    - Update the fallback note at `L127–131`: replace the stale cross-origin disclaimer (`"The 'This device' label only appears on the site where you signed in."`) with a concise, accurate note only when the active browser is genuinely not trusted (`"This browser is not currently in your trusted devices list."`).
- [x] **1.5 Phase 1 Unit Tests & Merge**
  - Add/update backend tests in `backend/Tests/` covering `UserSession.TrustedDeviceId` cross-origin `IsCurrentDevice` resolution (exact link + legacy session fallback + untrusted browser) and AuditLog fallback description without raw UUIDs.
  - Update frontend tests for `TrustedDevicesCard` (`"Current Device"` label) and Audit Log rendering (no truncated UUIDs).
  - Merge `step-1-audit-logs-pk-removal-and-trusted-device-current` into `fix/stakeholder-ui-security-and-org-cleanup`.

> [!NOTE]
> **Phase 1 implementation notes (Dec 10, 2026):**
> - **Legacy-session fallback anchored on the sign-in timestamp:** matching on `(Browser, OperatingSystem, DeviceType)` alone would mark another trusted `Chrome on Windows` machine as current on a new *untrusted* `Chrome on Windows` session, contradicting EC-5. Every trusted sign-in stamps `TrustedDevice.LastUsedAt` with the same `now` as `UserSession.CreatedAt`, so the fallback requires that exact match plus the same browser/OS/device type. It marks at most one row (EC-4) and never an untrusted session (EC-5).
> - **Schema rollout:** besides the idempotent startup DDL, an idempotent EF migration (`20261210105914_AddUserSessionTrustedDeviceId`, `ADD COLUMN IF NOT EXISTS`) and the model snapshot were added, matching `AddTrustedDeviceRotationGrace`. Without them EF 9 `MigrateAsync` would stop on pending model changes.
> - **Frontend Audit Log test:** a source-level regression test (`frontend/src/test/AuditLogPrimaryKeyHygiene.test.tsx`, same pattern as `DashboardLoadOptimization.test.tsx`) covers all 3 dashboards.
> - **Results:** backend `dotnet test` 2,199/2,199 passed; frontend `npx vitest run` 90 files / 993 tests passed; `npx tsc --noEmit` 224 errors before and after (all pre-existing, no new errors); `npm run build` succeeded.

---

### Phase 2: Biomarker Scan Cleanup — Replace `Task Ref` UUID Keys & Simplify Scan Engine Card
**Step Branch:** `step-2-biomarker-scan-ref-and-card-cleanup` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **2.1 Replace Synthetic UUID-Suffixed `Task Ref` Column with Represented Biomarker ID / Reference**
  - Edit `frontend/src/components/Analytics/useBiomarker.ts`:
    - Remove `${a.metricName}-${a.departmentId?.slice(0, 8) || ''}` (`L112–114`).
    - Compute a clean, human-readable `referenceId` (stored on `taskReference` for interface compatibility or renamed cleanly) based on what the Biomarker alert actually represents:
      - **Employee-level alert** (`emp.employeeNumber` present): `#${emp.employeeNumber}` (or `emp.employeeNumber` if already prefixed) — the actual Employee ID represented by the scan alert.
      - **Department-level alert** (no employee number, `a.departmentName` present): readable metric code/label (e.g., `OTIF`, `Overdue Backlog`, `On-Time Rate`, `Stuck Tasks`, `Dept KPI Score`, or the clean KPI `metricName`) without any `-<8-char-uuid>` suffix.
      - **System-wide alert**: clean readable metric label (e.g., `Overall SLA`), never a trailing hyphen.
    - Align `nextScan` calculation (`L174–177`) with the backend's actual UTC midnight schedule (`Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0)`).
  - Edit `frontend/src/Pages/EmergingTechAI/BiomarkerDashboard.tsx`:
    - Rename column header `Task Ref` (`L318`) to `Reference ID` (or `Subject Ref`) and render the clean human-readable identifier (zero raw UUID prefixes).
- [x] **2.2 Simplify `Biomarker Scan Engine` Card & Remove Fake `SCAN-YYYYMMDD-001`**
  - Edit `frontend/src/Pages/EmergingTechAI/BiomarkerDashboard.tsx`:
    - In `bd-scan-meta` (`L405–426`):
      - Remove the `safeScanMeta.batchId` (`SCAN-20261210-001`) span and its divider (`L410–413`).
      - Rename `Scanned:` → `Recent Scan:` (`L416`).
      - Remove the `Duration:` span and its divider (`L418–421`).
      - Rename `Next:` → `Next Scan:` (`L424`).
    - Also remove the synthetic `safeScanMeta.batchId` from:
      - `Biomarker Flag Summary` heading (`L478` → `<h4>Biomarker Flag Summary</h4>`).
      - `Detected Violations` DataTable title (`L646` → `title="Detected Violations"`).
      - Compliance note (`L669` → `"Dashboard reflects the latest completed scan."`).
  - Clean unused `batchId` / `duration` fields (and unused `Calendar` import if no longer referenced) in `BiomarkerDashboard.tsx` and `useBiomarker.ts`.
- [x] **2.3 Phase 2 Tests & Merge**
  - Verify/update Biomarker frontend tests to assert no UUID suffixes in the reference column, no `SCAN-` batch ID, no `Duration`, and presence of `Recent Scan:` and `Next Scan:`.
  - Merge `step-2-biomarker-scan-ref-and-card-cleanup` into `fix/stakeholder-ui-security-and-org-cleanup`.

> [!NOTE]
> **Phase 2 implementation notes (Dec 10, 2026):**
> - **Field renamed, not reused:** `BiomarkerViolation.taskReference` became `referenceId` (only `useBiomarker.ts`, `BiomarkerDashboard.tsx` and the 2 Biomarker tests used it). `ScanMeta` lost `batchId` and `duration`.
> - **Reference rule:** any alert carrying an employee number (including `HighWorkload`, which previously showed `—`) shows `#<EmployeeNumber>`. Other alerts show a readable label for the built-in metrics (`On-Time Rate`, `Overdue Backlog`, `Stuck Tasks`, `Dept KPI Score`, `Employee KPI Score`, `Overall SLA`) and the KPI metric code as-is otherwise (e.g. `OTIF`). Empty metric names fall back to `—`. The column width went from 70px to 96px to fit the labels.
> - **EC-7:** with zero violations `scanMeta` stays `null`; `formatTime` now returns `—` for an empty or invalid timestamp instead of rendering `Invalid Date` next to `Recent Scan:`.
> - **Schedule copy:** the compliance note now reads `Automated scan runs daily at 12:00 AM UTC.`, matching `BiomarkerScanService` and the UTC-midnight `Next Scan:` value. The `Calendar` icon is kept on `Next Scan:`.
> - **Results:** frontend `npx vitest run` 90 files / 997 tests passed (4 new); `npx tsc --noEmit` 224 errors, unchanged from Phase 1, none in touched files; `npm run build` succeeded. No backend files changed.

---

### Phase 3: KPI & Reports Cleanup — Remove `Legacy SLA Overview` (Fullstack) & Strip Dropdown Emojis
**Step Branch:** `step-3-remove-legacy-sla-and-report-emojis` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **3.1 Backend — Remove Exclusive `Legacy SLA Overview` Endpoint, Service Method, DTOs & Tests**
  - Edit `backend/Controllers/ReportController.cs`: remove `[HttpGet("kpi")] GetKpiTracking(...)` (`L28–68`).
  - Edit `backend/Modules/TaskManagement/IReportService.cs`: remove `GetKpiTrackingAsync` (`L9–14`).
  - Edit `backend/Modules/TaskManagement/ReportService.cs`: remove `GetKpiTrackingAsync` implementation (`L24–150+`).
  - Delete exclusive DTO files:
    - `backend/Models/DTOs/KpiTrackingDTO.cs`
    - `backend/Models/DTOs/KpiFilterDTO.cs`
  - Delete exclusive test file:
    - `backend/Tests/Reporting/KPITrackingTests.cs`
  - Edit `backend/Modules/Analytics/KpiCalculationEngine.cs` (`L1096`): clean stale doc comment referencing `ReportService.GetKpiTrackingAsync`.
- [x] **3.2 Frontend — Remove `Legacy SLA Overview` UI, State, Toggle & CSS**
  - Edit `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`:
    - Remove `kpiPage`, `kpiViewMode`, `initialKpiDates`, `kpiFilter`, `kpiData`, `kpiLoading`, `kpiError`, `kpiNoRecords`, `handleKpiGenerate`, `kpiExportFormat`, `handleKpiExport`, `pagedEmployeeKpis`, `totalKpiPages`, and the `kpiViewMode === 'legacy'` auto-load branch (`L5773, L5783, L6289–6370, L6816–6821, L6867–6868`).
    - Render `<KpiDrillDownView />` directly without `viewModeControls` (`L6970–7002`) and delete the entire Legacy SLA Overview JSX block (`L7003–7362`).
  - Edit `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx`:
    - Remove `viewModeControls` prop (`L99, L118`) and render slots (`L566, L606`).
  - Edit `frontend/src/Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDown.css`:
    - Remove unused `.kpi-mode-toggle-bar` and `.kpi-mode-toggle-btn*` rules (`L92–126`).
  - Update affected frontend tests:
    - `frontend/src/test/KpiDrillDown.test.tsx` (remove legacy mode toggle assertions; assert `Legacy SLA Overview` button does not exist).
    - `frontend/src/test/DeliveryAnalyticsAndCompletedStatusFix.test.tsx` (remove obsolete `/api/reports/kpi` mock if unused).
- [x] **3.3 Frontend — Remove Unicode Emojis from Reports Tab Dropdowns (Preserve All SVG Icons)**
  - Edit `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (`DateRangeEngineField`, `L5677–5681`):
    - Replace:
      - `📅 Monthly` → `Monthly`
      - `📊 Quarterly` → `Quarterly`
      - `🗓️ Annually (Calendar)` → `Annually (Calendar)`
      - `🏢 Fiscal Year (Speedex)` → `Fiscal Year (Speedex)`
  - Audit all other `<select>` / `<option>` and custom dropdowns inside `ReportsTab` to confirm zero Unicode emojis remain while all Lucide/SVG icons (`<Calendar />`, `<Download />`, `<Filter />`, `<FileText />`, `<RotateCcw />`, etc.) remain completely untouched.
- [x] **3.4 Phase 3 Verification & Merge**
  - Run `dotnet build` + `dotnet test` and `npx vitest run` on KPI/Reports tests.
  - Merge `step-3-remove-legacy-sla-and-report-emojis` into `fix/stakeholder-ui-security-and-org-cleanup`.

> [!NOTE]
> **Phase 3 implementation notes (Dec 10, 2026):**
> - **Exclusive scope confirmed before deletion:** `/api/reports/kpi`, `GetKpiTrackingAsync`, `KpiTrackingDTO` (incl. `EmployeeKpiDTO`) and `KpiFilterDTO` had no other callers in backend or frontend. `GET /api/reports/kpi/department/{deptId}` is a separate endpoint and stays. `ReportService` still uses `IAuditLogService` in other methods, so the constructor is unchanged.
> - **Frontend removal:** `kpiPage` (and its reset in the sub-tab effect), `kpiViewMode`, `initialKpiDates`, `kpiFilter`, `kpiData`, `kpiLoading`, `kpiError`, `kpiNoRecords`, `handleKpiGenerate`, `kpiExportFormat`, `handleKpiExport`, `pagedEmployeeKpis`, `totalKpiPages` and the legacy auto-load branch are gone. `KPI Tracking` renders `<KpiDrillDownView departments onNavigateToConfig />` directly. The legacy block's own `📊 KPI Tracking & SLA Performance` heading went with it.
> - **Emoji audit:** after the 4 `DateRangeEngineField` options were cleaned, no `<option>` in `DateRangeEngineField`/`ReportsTab`, `ExportDropdown`, `SearchableSelect`, `DataTable` or `KpiDrillDown/*` contains an emoji. The emojis still in `ReportsTab` are status pills (e.g. `✅ On-Time`, `🌿 Balanced`), not dropdowns, so they were left as they are.
> - **Tests:** the legacy toggle test was replaced with EC-8 (no toggle, no `/api/reports/kpi` request) and EC-9 (Date Range Preset options read `Monthly`, `Quarterly`, `Annually (Calendar)`, and no rendered `<option>` matches `\p{Extended_Pictographic}`). `Fiscal Year (Speedex)` only renders with `showFiscalYear`, which no current sub-tab sets. Obsolete `/api/reports/kpi` mocks were removed.
> - **Dead code removed:** 1,047 lines deleted, 37 added (12 files; 3 deleted).
> - **Results:** backend `dotnet build` 0 errors; `dotnet test` 2,185/2,185 passed (the 14 tests in the deleted `KPITrackingTests.cs` account for the drop from 2,199). Frontend `npx vitest run` 90 files / 998 tests passed; `npx tsc --noEmit` 222 errors (224 before; 2 pre-existing errors were in the deleted legacy code, no new ones); `npm run build` succeeded.

---

### Phase 4: DMS & FOMS Header Alignment & Pill Cleanup
**Step Branch:** `step-4-dms-foms-header-alignment-and-pill-cleanup` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **4.1 FOMS — Remove `AUTOMATED` Pill from `Collection Alerts`**
  - Edit `frontend/src/components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx`:
    - Remove `badge: 'Automated'` from the `Collection Alerts` tab definition (`L864`) and clean up the badge rendering/CSS if no other FOMS sub-tab uses `.foms-tab-badge`.
- [x] **4.2 DMS — Redesign Header to Match FOMS Design (`Live DMS Feed`, No `(DMS Integration)`, No `Live Sync ON`)**
  - Edit `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`:
    - Remove `autoSync` / `setAutoSync` state (`L144`) and the `Live Sync ON / OFF` button (`L2388–2396`).
    - Keep the 8s silent background polling always active when `!selectedDelivery && !document.hidden` (`L926–933`), matching FOMS's always-on live feed model.
    - Add `lastSyncedTime` state (`useState<Date | null>(null)`), set it to `new Date()` at the end of every successful `fetchDeliveries`, and add `getRelativeSyncTime()` (matching FOMS: `'Just now'`, `'Xs ago'`, `'Xm ago'`, plus a lightweight 15s tick while visible so the relative text stays fresh).
    - Restructure the header JSX (`L2290–2407`) to mirror `FomsFinancialMetricsView.tsx`:
      - Title: `Delivery Management` (removed `(DMS Integration)`).
      - Inline pulsing green live beacon pill next to the title: **`Live DMS Feed`**.
      - Subtitle directly below: `Real-time parcel tracking, Waybill management, and driver telemetry linked with STARS tasks.`
      - Right action group: `Synced {getRelativeSyncTime()}`, `Download Report` dropdown, and solid teal `Sync Now` (`Syncing...` while refreshing) button wired to `handleRefreshAll`.
  - Edit `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.css`:
    - Update `.dms-tab-header` and add `.dms-live-beacon`, `.dms-beacon-dot`, `.dms-sync-time`, and `.dms-btn-sync` matching `.foms-header-bar` visual tokens (`linear-gradient(135deg, rgba(27, 37, 75, 0.03) 0%, rgba(0, 169, 157, 0.05) 100%), #ffffff`, `border: 1px solid rgba(0, 169, 157, 0.2)`, `border-radius: 14px`, `#ecfdf5`/`#065f46`/`#10b981` pulsing beacon, `#00A99D` primary sync button).
- [x] **4.3 Phase 4 Tests & Merge**
  - Verify/update DMS and FOMS frontend tests (assert `Delivery Management` title without `(DMS Integration)`, `Live DMS Feed` beacon present, no `Live Sync ON` button, and no `AUTOMATED` pill on FOMS `Collection Alerts`).
  - Merge `step-4-dms-foms-header-alignment-and-pill-cleanup` into `fix/stakeholder-ui-security-and-org-cleanup`.

> [!NOTE]
> **Phase 4 implementation notes (Dec 10, 2026):**
> - **FOMS badge plumbing removed:** `Collection Alerts` was the only hub tab with a badge, so the `badge`/`badgeClass` fields, both render sites (tab bar and `More` menu) and all `.foms-tab-badge` CSS rules (incl. `.badge-endorsement`) were deleted. The pulsing `Zap` icon on the tab stays.
> - **DMS header:** `Delivery Management` + `Live DMS Feed` beacon (`data-testid="dms-live-beacon"`) on one row, subtitle below, then `Synced {relative time}`, `Download Report` and a teal `Sync Now` (`Syncing...` while `loading`) wired to the existing `handleRefreshAll`. The Truck icon box was dropped to match the FOMS layout. CSS copies the `.foms-header-bar` tokens under `dms-` names; the unused `.dms-action-btn.active` and `.dms-refresh-btn` rules were removed (`.dms-action-btn` is still used by `Sync with DMS` in the detail view).
> - **Polling:** `autoSync` is gone; the 8s silent poll runs whenever the list view is open and `document.hidden` is false (unchanged otherwise). `lastSyncedTime` is set on each of the 3 successful `fetchDeliveries` paths (local mock, deliveries endpoint, per-task fallback). A 15s tick, skipped while hidden, keeps the relative text current. The stale `every 20s` tooltip went with the toggle.
> - **Tests:** new `frontend/src/test/DmsFomsHeaderAlignment.test.tsx` (4 tests): DMS title/beacon/`Synced Just now`, no `Live Sync ON/OFF` or `Refresh`, EC-10 (no poll while hidden over 24s, one poll 8s after refocus, `Sync Now` refetches immediately), and FOMS `Collection Alerts` with no badge. No existing test referenced the removed controls.
> - **Results:** frontend `npx vitest run` 91 files / 1,002 tests passed; `npx tsc --noEmit` 222 errors, unchanged from Phase 3 (the hits in `DmsDeliveryTab.tsx`/`FomsFinancialMetricsView.tsx` are pre-existing and not on edited lines); `npm run build` succeeded. No backend files changed.

---

### Phase 5: Organizational Structure — Full Employee Discovery, Context-Aware Assignment & Transfers Copy
**Step Branch:** `step-5-org-structure-assignment-and-transfers-fix` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **5.1 Fix Limited Employee List in `OrgStructureTab` (Fixes Missing Encoder `0028`)**
  - Edit `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx` (`fetchAll`, ~L2798–2830):
    - Change `api.get<EmployeeDTO[]>('/api/user')` (`L2805`) to `/api/user?pageNumber=1&pageSize=100` (keeping lowercase `/api/user` for existing test mock compatibility).
    - Inspect pagination metadata (`totalPages` / `data.totalPages`) on the first response; if `totalPages > 1`, fetch pages `2..totalPages` in parallel via `Promise.all` and merge all items into `employees` (deduplicated by `id`).
    - Ensure `DepartmentAssignmentModal` and `TransfersTab` search across the complete active employee list (by `employeeNumber`, `firstName`, `lastName`, full name, and `email`).
- [x] **5.2 Make `Assign` Button Context-Aware & Clean Up `DepartmentAssignmentModal` Copy**
  - Edit `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx`:
    - Pass `initialDepartment={selectedDept}` from `DepartmentsTab` (`L2090–2099`) into `<DepartmentAssignmentModal />`.
    - Inside `DepartmentAssignmentModal` (`L1419–1590`):
      - Accept optional `initialDepartment?: DeptDTO | null`.
      - Initialize `selectedDeptId` to `initialDepartment?.id ?? ''` whenever the modal opens or `initialDepartment` changes.
      - Display a clear context banner/indicator when `initialDepartment` is set (e.g., `Assigning to: {initialDepartment.name}`) so stakeholders immediately know which department they clicked `Assign` from.
      - Update `handleSelect(emp)` (`L1454–1459`): when `initialDepartment` is set, **preserve** `initialDepartment.id` instead of overwriting `selectedDeptId` with `emp.departmentId`! Show the selected employee's current department as a subtle informational badge (e.g., `Current: Forwarding Team`), and clearly mark employees already in `initialDepartment` so stakeholders aren't confused.
      - Remove `Employee ID (Search Field - Must exist in database)` (`L1513`) — replace with clean label `Select Employee` (or rely cleanly on the search placeholder `Search by Employee ID, Name, or Email...`).
      - Remove `Required: 3 Client Departments` (`L1563`, and also `L2543` in `TransfersTab`).
      - Change placeholder `Select one of 3 client departments` (`L1571`) → `Select a department`.
      - Change modal subtitle (`L1506`) from `"Assign an employee account to exactly one of the three client departments."` → `"Assign an employee account to a department."`.
      - Change validation error (`L1467`) from `"Department is required. Select one of the three defined departments."` → `"Department is required. Select a department."`.
- [x] **5.3 Backend — Align `DepartmentService` Validation Copy with Dynamic Departments**
  - Edit `backend/Modules/OrganizationalStructure/DepartmentService.cs` (`AssignEmployeeDepartmentAsync`, `L293`):
    - Update the inactive/missing department error message from `"Selected department not found or is inactive. Must select Coordinator & Customer Service Team, Dispatch Team, or Forwarding Team."` to `"Selected department not found or is inactive."` (matching the actual DB query that already supports all active custom departments).
- [x] **5.4 Rephrase `Transfers` Tab `Client Department Structure` Banner**
  - Edit `frontend/src/Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx` (`DefinedDepartmentsBanner`, `L187–239`):
    - Rephrase title to `Default Department Structure` (or `Default Client Departments`).
    - Rephrase subtitle from `"Every employee account belongs to exactly one of the three defined departments."` to `"These are the default system departments. Custom departments created in Organizational Structure are also supported for employee assignments and transfers."`
    - Keep the 3 default department pills clearly labeled as defaults.
- [x] **5.5 Phase 5 Tests & Merge**
  - Add/update tests in `frontend/src/test/OrgStructure*.test.tsx` covering:
    - Multi-page `/api/user?pageNumber=1&pageSize=100` loading & finding employee `0028` beyond index 10.
    - Clicking `Assign` on a selected department pre-selects that department and preserves it when selecting an employee from another department.
    - Absence of `"Employee ID (Search Field - Must exist in database)"`, `"Required: 3 Client Departments"`, and `"Select one of 3 client departments"`.
    - Updated `Transfers` default department banner copy.
  - Merge `step-5-org-structure-assignment-and-transfers-fix` into `fix/stakeholder-ui-security-and-org-cleanup`.

> [!NOTE]
> **Phase 5 implementation notes (Dec 10, 2026):**
> - **Full user load:** a new module-level `fetchAllUsers()` in `OrgStructureTab.tsx` requests `/api/user?pageNumber=1&pageSize=100` inside the existing `Promise.all`. Only when the response reports `totalPages > 1` does it fetch pages `2..N` in parallel and merge them, deduplicated by `id`. A failed extra page is skipped so the rest still loads. A plain array response (no paging metadata) counts as one page, so the existing test mocks still work. Search in `DepartmentAssignmentModal` and `TransfersTab` already matched ID, full name and email over the whole list; the 10-row fetch was the only cause of the missing `0028`.
> - **Context-aware Assign:** `DepartmentsTab` passes `initialDepartment={selectedDept}`. The modal starts on that department (and re-binds if it changes), shows an `Assigning to: {name}` banner, badges rows already in it as `Already in {name}`, and shows `Current: {department}` under the selected employee. Picking an employee keeps the clicked department. Their current job position is kept only when they are already in that department; otherwise it is cleared, because the old position belongs to another department. Without `initialDepartment` the modal works as before.
> - **Copy:** `Select Employee` label, `Assign an employee account to a department.` subtitle, `Select a department` placeholder, `Department is required. Select a department.` error. `Required: 3 Client Departments` is removed from the modal and from `TransfersTab`. The banner now reads `Default Department Structure` with the new subtitle, and still shows the 3 default pills.
> - **Backend copy (beyond 5.3):** `TransferService.cs` had the same hardcoded `Must select Coordinator & Customer Service Team, Dispatch Team, or Forwarding Team.` suffix on its destination check, which already accepts any active department. It now reads `Target department not found or is inactive.`, matching the Transfers banner. No backend test asserted either message.
> - **Tests:** new `frontend/src/test/OrgStructureAssignmentAndTransfers.test.tsx` (6 tests): EC-11 (120 users over 2 pages fetched in parallel, `0028` on page 2 found by search), a single `/api/user` request for 35 users, EC-12 (Dispatch stays selected for a Forwarding employee; POST sends `dept-dispatch`), EC-13 (custom `Team DMS` pre-selected and assigned), absence of the removed copy, and the new Transfers banner.
> - **Results:** backend `dotnet test` 2,185/2,185 passed. Frontend `npx vitest run` 92 files / 1,008 tests passed. `npx tsc --noEmit` 222 errors, unchanged; the 10 in `OrgStructureTab.tsx` were there before this phase and only moved line numbers. `npm run build` succeeded.

---

### Phase 6: Regression, Edge-Case & Performance Verification, Archival, Report & PR
**Step Branch:** `step-6-verification-archive-report-and-pr` (branched from `fix/stakeholder-ui-security-and-org-cleanup`)

- [x] **6.1 Full Regression Suite**
  - Run `dotnet test` across all backend test projects (0 failures).
  - Run `npx vitest run` across all frontend test files (0 failures).
  - Run `npx tsc --noEmit` and `npm run build` in `frontend/` (0 errors).
- [x] **6.2 Edge-Case Verification**
  - Verify every scenario in Section 5 below (automated tests + build verification).
- [x] **6.3 Performance Verification**
  - Measure `GET /api/Auth/trusted-devices` resolution latency (cookie hit vs. `UserSession.TrustedDeviceId` PK hit vs. legacy session fallback).
  - Verify `OrgStructureTab` issues only **1** `/api/user` request when `totalPages === 1` and parallelizes `2..N` when `totalPages > 1`.
  - Record net LOC / dead-code reduction from removing `Legacy SLA Overview`.
- [x] **6.4 Archive Plan & Write Comprehensive Report**
  - Check off all completed items in this plan and move it to `docs/archived_implementation_plans/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_PLAN.md`.
  - Write comprehensive report at `docs/reports/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_REPORT.md` documenting all created/modified/deleted files, root causes, test results, edge cases, and performance metrics.
- [x] **6.5 Merge, Push & Create PR**
  - Merge `step-6-verification-archive-report-and-pr` into `fix/stakeholder-ui-security-and-org-cleanup`.
  - Push `backup/main-before-stakeholder-ui-security-and-org-cleanup` and `fix/stakeholder-ui-security-and-org-cleanup` to `origin`.
  - Create PR against `origin/main` using `gh pr create` with clean engineering summary and **zero AI/Claude attribution**.

> [!NOTE]
> **Phase 6 implementation notes (Dec 10, 2026):**
> - **Regression:** backend `dotnet test` 2,185/2,185 passed. The first full `npx vitest run` had 1 failure, `SuitabilityTriggerAntiSpam.test.tsx` › `renders the Evaluate Suitability button…`, which hit the 5,000 ms default timeout under full-suite load. This branch does not touch that file or its component; it passed 10/10 alone (1.3 s), and a second full run passed 92 files / 1,008 tests. `npm run build` succeeded.
> - **`tsc` deviation from "0 errors":** `npx tsc --noEmit` reports 222 errors, all pre-existing. `origin/main` has 224; the 2 that went away were in the deleted legacy SLA code. This branch adds none. A zero count would mean fixing unrelated app-wide typing debt, which is out of scope.
> - **Edge cases:** EC-1 to EC-13 are each covered by an automated test (mapping in the report). EC-2 is covered at source level: no actor `shortId` remains, and the actor falls back to name, then `A user`/`System`. EC-9's `Fiscal Year (Speedex)` option is clean in source; no current sub-tab renders it (`showFiscalYear`).
> - **Performance:** measured with throwaway benchmarks that were removed afterwards and are not committed. Trusted-device lookups (EF InMemory, 500 samples each) took 0.24–0.42 ms median on every resolution path. The Org Structure user load (50 ms simulated latency per request) used 1 request for 35 and 100 users, and for 500 users used 5 requests with 4 in flight, in 117 ms instead of ~250 ms sequential. Legacy SLA removal: 1,047 lines deleted, 37 added. No live PostgreSQL or browser run was done.
> - **Archive:** this plan moved to `docs/archived_implementation_plans/`, and the report is `docs/reports/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_REPORT.md`.

---

## 5. Edge-Case Verification Matrix

| # | Area | Edge Case | Expected Result |
| :--- | :--- | :--- | :--- |
| **EC-1** | Audit Logs | `log.description` is null/empty and `log.targetEntityId` is a valid GUID. | Neither backend nor frontend appends `(#<8-char-guid>)`; only clean action & entity name appear. |
| **EC-2** | Audit Logs | `log.userId` is null (system action) or `log.actorName` is present. | Displays actor name + role (or `System`), never a truncated UUID. |
| **EC-3** | Trusted Devices | User signed in via Speedex Portal SSO (`__Host-` cookie absent on STARS host) with a trusted device. | `UserSession.TrustedDeviceId` matches the active device → `"Current Device"` pill renders on the exact browser row. |
| **EC-4** | Trusted Devices | User has 3 `Chrome on Windows` trusted devices and signed in on an older pre-migration SSO session. | Fallback marks **at most 1** device (most recently used matching browser/OS/IP) — never duplicates `"Current Device"` on multiple rows. |
| **EC-5** | Trusted Devices | User signs in on an **untrusted** browser (did not check "Trust this device") while other trusted devices exist. | No row shows `"Current Device"`; accurate note informs user this browser is not in their trusted devices list. |
| **EC-6** | Biomarker Scan | Alert is employee-scoped (`InactiveEmployee`), department-scoped (`OTIF`), or system-scoped (`OverallSlaCompliance`). | `Reference ID` shows `#<EmployeeNumber>` for employee alerts and clean readable metric name for department/system alerts; zero UUID fragments or trailing hyphens. |
| **EC-7** | Biomarker Scan | Zero violations returned from latest scan (`transformed.length === 0`). | `Biomarker Scan Engine` card still renders cleanly with `Recent Scan:` and `Next Scan:` (UTC midnight) and no `SCAN-` ID or `Duration`. |
| **EC-8** | Legacy SLA Removal | User navigates to `Reports → KPI Tracking`. | Opens `Hierarchical KPI & Performance Drill-Down` directly with no `Legacy SLA Overview` button; `GET /api/reports/kpi` no longer exists. |
| **EC-9** | Reports Emojis | User opens `Date Range Preset` in `Task Completion Reports & Logs` (and other Report sub-tabs with `showFiscalYear`). | Options read `Monthly`, `Quarterly`, `Annually (Calendar)`, `Fiscal Year (Speedex)` with zero Unicode emojis; all Lucide SVG icons remain intact. |
| **EC-10** | DMS & FOMS Headers | Browser tab is backgrounded (`document.hidden === true`) on DMS tab, then refocused. | Background 8s polling pauses while hidden; clicking `Sync Now` refreshes immediately and updates `Synced Just now`. |
| **EC-11** | Org Structure Search | Database has >10 users (e.g., 35 or 120 users) and user searches `0028` (Encoder) in `DepartmentAssignmentModal`. | Encoder `0028` appears immediately in the search results. |
| **EC-12** | Org Structure Assign | User selects `Dispatch Team` in `Departments`, clicks `Assign`, then clicks an employee currently in `Forwarding Team`. | Modal stays pre-selected on `Dispatch Team` (does not flip to `Forwarding Team`), clearly showing the employee's current department and allowing transfer/assignment to `Dispatch Team`. |
| **EC-13** | Org Structure Assign | User clicks `Assign` for a custom-created department (e.g., `Team DMS`). | Dropdown includes `Team DMS`, pre-selects it, and backend `POST /api/Department/assign` succeeds cleanly. |
