# Coordinator Reports Tab (`GET /api/kpi/scope`) 403 Forbidden Hotfix Report

**Date:** 2026-11-30  
**Hotfix Branch:** `hotfix/coordinator-reports-kpi-scope-403`  
**Target Branch:** `origin/refactoring/bug-fix`  
**Status:** Fixed, Tested, and Verified  

---

## 1. Executive Summary

When logging in with a **Coordinator** role account and navigating to the **Reports** tab in the Operations Admin / Coordinator dashboard (`OpAdmin_Dashboard`), the default **KPI Tracking** sub-tab (`KpiDrillDownView`) immediately failed with an HTTP **403 Forbidden** (`0 B` response body) on:

```http
GET /api/kpi/scope?startDate=2026-10-31&endDate=2026-11-30
```

The root cause was an RBAC policy mismatch in `backend/Controllers/KpiController.cs`: the hierarchical KPI evaluation and export endpoints were decorated with `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`, whereas the Reports UI and all sibling reporting controllers (`ReportController`, `DmsIntegrationController`, `FomsExportController`) permit `AuthorizationPolicies.CoordinatorAndAbove` (Manager + Coordinator). Additionally, `CanAccessEmployeeData` in `KpiController` only checked `IsManagerOrAdmin()`, which would block Coordinators from drilling down into or exporting individual employee scorecards.

The fix aligns the KPI reporting/drill-down endpoints and `CanAccessEmployeeData` with `CoordinatorAndAbove` while keeping KPI configuration and formula management endpoints (`GetAllConfigurations`, `CreateConfiguration`, `UpdateConfiguration`, `DeleteConfiguration`, `GetFormulaVariables`, `TestFormula`) restricted to `ManagerOnly`.

---

## 2. Root Cause Analysis

1. **Frontend Behavior (`OpAdmin_Dashboard.tsx` & `KpiDrillDownView.tsx`):**
   - Both `Manager` and `Coordinator` accounts share `OpAdmin_Dashboard.tsx` and have access to the **Reports** tab.
   - Opening the **Reports** tab defaults to the `kpi-tracking` sub-tab, which mounts `KpiDrillDownView` and immediately calls `GET /api/kpi/scope?startDate=...&endDate=...`.
   - Drilling down into a department, team, or employee, or exporting scope/scorecard reports, invokes `/api/kpi/scope`, `/api/kpi/department/{id}`, `/api/kpi/team/{id}`, `/api/kpi/export/scope`, and `/api/kpi/export/scorecard`.

2. **Backend Authorization Mismatch (`backend/Controllers/KpiController.cs`):**
   - In `AuthorizationPolicies.cs`, `ManagerOnly` requires `UserRole.Manager`, while `CoordinatorAndAbove` allows both `UserRole.Manager` and `UserRole.Coordinator`.
   - ASP.NET Core's authorization middleware rejected Coordinator JWTs (`"role": "Coordinator"`) with `403 Forbidden` (empty body) before reaching the controller action because `EvaluateHierarchicalScope`, `ExportHierarchyScope`, `EvaluateDepartmentKpi`, and `EvaluateTeamKpi` were marked `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`.
   - Furthermore, `CanAccessEmployeeData(Guid employeeId)` called `IsManagerOrAdmin()`, which did not include `UserRole.Coordinator`, causing `403 Forbidden` when a Coordinator accessed `/api/kpi/evaluate`, `/api/kpi/employee/{id}`, `/api/kpi/scorecard/{id}`, or `/api/kpi/export/scorecard` for another employee.

---

## 3. Changes Implemented

No frontend changes were required. The fix is localized to two backend files, introducing zero extra runtime overhead or database queries:

| File | Summary of Changes |
| --- | --- |
| `backend/Controllers/KpiController.cs` | - Updated `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` to `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]` on:<br>  • `ExportHierarchyScope` (`GET /api/kpi/export/scope`, `GET /api/kpi/scope/export`)<br>  • `EvaluateHierarchicalScope` (`GET /api/kpi/scope`, `GET /api/kpi/hierarchy`)<br>  • `EvaluateDepartmentKpi` (`GET /api/kpi/department/{departmentId}`)<br>  • `EvaluateTeamKpi` (`GET /api/kpi/team/{teamId}`)<br>- Replaced `IsManagerOrAdmin()` with `IsCoordinatorOrAbove()` (including `UserRole.Coordinator`) in `CanAccessEmployeeData(Guid employeeId)` so Coordinators can evaluate and export employee scorecards while lower-privilege roles remain restricted to their own scorecard.<br>- Kept KPI configuration and formula management endpoints strictly `ManagerOnly`. |
| `backend/Tests/Analytics/KpiControllerTests.cs` | - Updated `ManagerEndpoints_HaveManagerOnlyAuthorizePolicy` to cover the 6 configuration/formula endpoints.<br>- Added `CoordinatorAndAboveEndpoints_HaveCoordinatorAndAboveAuthorizePolicy` covering `EvaluateHierarchicalScope`, `ExportHierarchyScope`, `EvaluateDepartmentKpi`, and `EvaluateTeamKpi`.<br>- Added `EvaluateEmployeeKpi_AsCoordinatorForAnotherEmployee_Returns200Ok` and `EvaluateEmployeeKpi_AsCourierForAnotherEmployee_Returns403Forbidden` to verify `CanAccessEmployeeData` role enforcement. |

---

## 4. Verification & Test Results

All backend and frontend test suites were executed after the final edit on `hotfix/coordinator-reports-kpi-scope-403`:

### Backend Test Suite
```powershell
dotnet test backend/Tests/Backend.Tests.csproj --configuration Release
```
- **Result:** **Passed** (`1171` passed, `0` failed, `0` skipped; duration `10s`).

### Frontend Test Suite
```powershell
npm --prefix frontend test
```
- **Result:** **Passed** (`65/65` test files passed, `618/618` tests passed; duration `91.11s`).

---

## 5. Git & Deployment Summary

- Branched `hotfix/coordinator-reports-kpi-scope-403` from `origin/refactoring/bug-fix`.
- Committed the fix and report cleanly (excluding unrelated local untracked artifacts and whitespace-only working-tree diffs).
- Pushed `hotfix/coordinator-reports-kpi-scope-403` and promoted to `origin/refactoring/bug-fix` to trigger production deployment.
