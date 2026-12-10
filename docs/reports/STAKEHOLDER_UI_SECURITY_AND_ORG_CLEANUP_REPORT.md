# Stakeholder UI, Security Hygiene, Biomarker/KPI Cleanup, DMS–FOMS Alignment & Org Structure — Final Report

**Date:** 2026-12-10
**Plan:** `docs/archived_implementation_plans/STAKEHOLDER_UI_SECURITY_AND_ORG_CLEANUP_PLAN.md`
**Source:** 8-page Stakeholder Issue Review PDF (Dec 10, 2026)
**Branch:** `fix/stakeholder-ui-security-and-org-cleanup` (from `origin/main` at `0360ce7`). Backup: `backup/main-before-stakeholder-ui-security-and-org-cleanup`.
**Pull request:** see the PR opened from `fix/stakeholder-ui-security-and-org-cleanup` into `main`.
**Dependencies:** no new NuGet or npm packages.

## 1. Root causes resolved

| Cat | Issue | Root cause | Fix |
| :--- | :--- | :--- | :--- |
| C1 | Audit/Activity Logs showed raw database primary keys | All 3 dashboards rendered `userId.slice(0, 8)` under Actor and `ID: <targetEntityId>` under Target. `getActivityDescription` and `AuditLogService.MapToResponseDTO` appended `(#<guid>)` when the description was empty. | Removed every UUID display and fallback. Actor shows the name (or `A user`/`System`), Target shows the entity type. |
| C1 | No "Current Device" on Trusted Devices after Speedex Portal SSO | The `__Host-stars_mfa_device` cookie is host-locked to the origin where the user signed in, so STARS never received it. `GetTrustedDevicesAsync` only matched cookie selectors. | New nullable `UserSession.TrustedDeviceId`, set on a trusted-device MFA bypass and on MFA with "Trust this device". Lookup order: cookie selector, then the session's `TrustedDeviceId` (session found by its primary key from the JWT `sid`), then, for sessions created before this column existed, the device whose `LastUsedAt` equals the session's `CreatedAt` with the same browser/OS/device type. The current device is listed first, and the pill reads `Current Device`. |
| C2 | Biomarker `TASK REF` showed `OTIF-3d97c800` | `useBiomarker.ts` concatenated `metricName` with the first 8 characters of `DepartmentId`. | The `Reference ID` column shows `#<EmployeeNumber>` for employee alerts and a readable metric label otherwise. |
| C2 | Scan Engine card showed `SCAN-YYYYMMDD-001` and `Duration: ~1s` | Both values were made up on the client, and `Next` used local midnight. | Removed both. The card shows `Recent Scan:`, plus `Next Scan:` at the next UTC midnight, which matches `BiomarkerScanService`. |
| C3 | `Legacy SLA Overview` was no longer needed | A separate legacy view had its own exclusive endpoint `GET /api/reports/kpi`. | Removed across the stack: endpoint, service method, 2 DTOs, 14 tests, about 500 lines of `OpAdmin_Dashboard` code, the toggle prop and CSS. |
| C3 | Emojis in the Reports dropdowns | Emoji characters were embedded in the `<option>` text of `DateRangeEngineField`. | Plain text (`Monthly`, `Quarterly`, `Annually (Calendar)`, `Fiscal Year (Speedex)`). Lucide icons unchanged. |
| C4 | DMS header out of line with FOMS; FOMS `AUTOMATED` pill | DMS had its own `autoSync` toggle and a plain header. `Collection Alerts` defined `badge: 'Automated'`. | The DMS header copies the FOMS layout: `Delivery Management`, a `Live DMS Feed` beacon, `Synced <relative>`, `Sync Now`. Polling every 8 s is always on and pauses while the tab is hidden. The FOMS badge and its CSS are removed. |
| C5 | Encoder `0028` missing from the Assignment modal | `GET /api/user` had no paging parameters and got the controller's default `pageSize = 10`. | `fetchAllUsers()` requests `pageSize=100`. When `totalPages > 1` it loads the remaining pages in parallel and merges them by `id`. |
| C5 | `Assign` ignored the selected department; hardcoded "3 client departments" copy | The modal got no department context. Clicking an employee overwrote the department with the employee's own. The copy was written for the original 3 departments. | `initialDepartment` is passed in and kept, with an `Assigning to:` banner, `Already in` and `Current:` badges, and neutral copy. The `DepartmentService` and `TransferService` errors no longer list 3 departments. The Transfers banner now reads `Default Department Structure`. |

## 2. Files changed (43 files vs `origin/main`, plus this report)

**Backend (20):**
- Modified: `Controllers/AuthController.cs`, `Controllers/ReportController.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Models/UserSession.cs`, `Modules/Analytics/KpiCalculationEngine.cs`, `Modules/AuthenticationAndCredentials/AuthService.cs`, `Modules/AuthenticationAndCredentials/IAuthService.cs`, `Modules/OrganizationalStructure/DepartmentService.cs`, `Modules/OrganizationalStructure/TransferService.cs`, `Modules/TaskManagement/AuditLogService.cs`, `Modules/TaskManagement/IReportService.cs`, `Modules/TaskManagement/ReportService.cs`, `Tests/AuthenticationAndCredentials/TrustedDeviceAuthTests.cs`.
- Added: `Migrations/20261210105914_AddUserSessionTrustedDeviceId.cs` (+ `.Designer.cs`), `Tests/AuditLogging/AuditLogFallbackDescriptionTests.cs`.
- Deleted: `Models/DTOs/KpiFilterDTO.cs`, `Models/DTOs/KpiTrackingDTO.cs`, `Tests/Reporting/KPITrackingTests.cs`.

**Frontend (22):**
- Modified: `Pages/EmergingTechAI/BiomarkerDashboard.tsx`, `Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDown.css`, `Pages/OpAdmin_Dashboard/KpiDrillDown/KpiDrillDownView.tsx`, `Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`, `Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx`, `Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`, `components/Analytics/useBiomarker.ts`, `components/DmsDeliveryTab/DmsDeliveryTab.css`, `components/DmsDeliveryTab/DmsDeliveryTab.tsx`, `components/FomsFinancialMetrics/FomsFinancialMetricsView.css`, `components/FomsFinancialMetrics/FomsFinancialMetricsView.tsx`, `components/TrustedDevicesCard/TrustedDevicesCard.tsx`, `services/analyticsService.ts`, `test/BiomarkerDashboard.test.tsx`, `test/DeliveryAnalyticsAndCompletedStatusFix.test.tsx`, `test/KpiDrillDown.test.tsx`, `test/TrustedDevicesCard.test.tsx`, `test/useBiomarker.test.ts`.
- Added: `test/AuditLogPrimaryKeyHygiene.test.tsx`, `test/DmsFomsHeaderAlignment.test.tsx`, `test/OrgStructureAssignmentAndTransfers.test.tsx`.

**Docs:** the archived plan and this report.

**Schema:** one nullable column, `UserSessions.TrustedDeviceId uuid NULL`. It is added both by idempotent startup DDL and by an idempotent EF migration (`ADD COLUMN IF NOT EXISTS`). No data backfill is needed: older sessions use the timestamp fallback.

## 3. Regression results

| Check | Result |
| :--- | :--- |
| Backend `dotnet test` | **2,185/2,185** passed (36 s). Baseline 2,199 minus the 14 deleted `KPITrackingTests`, which were for the removed endpoint. |
| Frontend `npx vitest run` | **92 files / 1,008 tests** passed (second full run). |
| Frontend `npm run build` | Succeeded. |
| Frontend `npx tsc --noEmit` | 222 errors, all pre-existing (`origin/main`: 224). No new errors; the 2 that went away were in the deleted legacy code. |

The first full vitest run had one failure: `SuitabilityTriggerAntiSpam.test.tsx` › `renders the Evaluate Suitability button and triggers evaluation on demand` hit the 5,000 ms default timeout under full-suite load. This branch does not touch that test or its component. It passed 10/10 when run alone (1.3 s), and the second full run passed completely.

The plan's "0 `tsc` errors" target was not met. The remaining errors are app-wide typing debt that predates this work, and fixing them is outside this change.

## 4. Edge-case verification

| # | Covered by |
| :--- | :--- |
| EC-1 | `AuditLogFallbackDescriptionTests.EmptyDescription_FallbackOmitsTargetEntityPrimaryKey` (backend); `AuditLogPrimaryKeyHygiene` › no `(#guid)` snippet, no truncated target id (all 3 dashboards). |
| EC-2 | `AuditLogPrimaryKeyHygiene` › no truncated actor id. Source check: the actor resolves to the name, then `A user`/`System`. |
| EC-3 | `CurrentDevice_MfaTrustedSession_ResolvesFromSessionWithoutCookie`, `CurrentDevice_TrustedDeviceBypassSession_ResolvesFromSessionWithoutCookie`. |
| EC-4 | `CurrentDevice_LegacySessionWithoutLink_MarksAtMostTheDeviceItSignedInWith` (3 identical Chrome/Windows devices, exactly 1 marked). |
| EC-5 | `CurrentDevice_UntrustedSessionOnSameBrowserType_MarksNoDevice`, `CurrentDevice_RevokedOrForeignSession_MarksNoDevice`; `TrustedDevicesCard` › untrusted-browser note. |
| EC-6 | `useBiomarker` › reference IDs from the alert subject with no UUID fragments. |
| EC-7 | `BiomarkerDashboard` › scan engine card with zero violations. |
| EC-8 | `KpiDrillDown` › EC-8 (no toggle, no `/api/reports/kpi` request); endpoint removed from the backend. |
| EC-9 | `KpiDrillDown` › EC-9 (no rendered `<option>` matches `\p{Extended_Pictographic}`). `Fiscal Year (Speedex)` is clean in source; no current sub-tab enables `showFiscalYear`. |
| EC-10 | `DmsFomsHeaderAlignment` › EC-10 (no poll while hidden for 24 s, a poll 8 s after the tab is shown again, `Sync Now` refetches immediately). |
| EC-11 | `OrgStructureAssignmentAndTransfers` › 120 users on 2 pages, `0028` on page 2 is found. |
| EC-12 | `OrgStructureAssignmentAndTransfers` › Dispatch stays selected for a Forwarding employee; the POST sends `dept-dispatch`. |
| EC-13 | `OrgStructureAssignmentAndTransfers` › custom `Team DMS` is pre-selected and assigned. |

All checks are automated tests and builds. There was no manual browser run against a live PostgreSQL database or the Speedex Portal.

## 5. Performance

These are throwaway benchmarks, removed after the run and not committed.

**`GetTrustedDevicesAsync` per resolution path** (EF InMemory provider, Release build, 50 warm-up calls + 500 samples each):

| Path | Median | p95 | Current marked |
| :--- | :--- | :--- | :--- |
| No cookie, no session (old behaviour on the SSO origin) | 0.406 ms | 0.998 ms | No |
| 1. Cookie selector hit | 0.236 ms | 0.456 ms | Yes |
| 2. `UserSession.TrustedDeviceId` hit | 0.416 ms | 1.033 ms | Yes |
| 3. Legacy session fallback | 0.351 ms | 0.825 ms | Yes |
| Untrusted session | 0.352 ms | 0.832 ms | No |

Every path stays under half a millisecond median. The session lookup uses the primary key (`Id`) plus `UserId` and runs only when no cookie matched. These numbers come from the in-memory provider, so they show the code's own cost, not PostgreSQL round-trip latency.

**Org Structure user loading** (component rendered with a mocked API, 50 ms latency per request, 100 users per page):

| Users | `/api/user` requests | Max in flight | Wall time | Sequential equivalent |
| :--- | :--- | :--- | :--- | :--- |
| 35 | 1 | 1 | 66 ms | — |
| 100 | 1 | 1 | 64 ms | — |
| 120 | 2 | 1 | 126 ms | ~100 ms |
| 500 | 5 | 4 | 117 ms | ~250 ms |

Loading always takes 2 round trips (page 1, then pages 2..N together), whatever the number of pages. Before this change one request returned only 10 users.

**Legacy SLA Overview removal:** 1,047 lines deleted and 37 added across 12 files (3 files deleted). That removes 13 state variables and handlers plus a Recharts subtree from `OpAdmin_Dashboard.tsx`, and one backend endpoint with its query.

## 6. Notes

- The legacy-session fallback matches on the sign-in timestamp rather than on browser/OS alone. Matching on browser/OS alone would mark a different trusted `Chrome on Windows` machine as current on an untrusted session (EC-5).
- `TransferService.cs` had the same hardcoded 3-department error message as `DepartmentService.cs`, and it was fixed the same way. No test asserted either message.
- The PR description contains no AI attribution, per project rules.
