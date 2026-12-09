# Backend Changes Report

**Date:** 2026-12-10  
**Branch:** `fix/frontend-ui-defects-dec10` (branched from `main`)  
**Scope:** Backend changes made to unblock Coordinator Org Structure and FOMS Integration defects.

---

## 1. Coordinator Org Structure — Employee Details Access

**Commit:** `3c70ef2` (`fix(org-structure): allow Coordinators to view assigned employee details`)

### Problem
- `GET /api/Hierarchy/employee/{id}/dashboard` was restricted by `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`, returning `403 Forbidden` when a Coordinator clicked an employee in their Org Structure view.

### Changes
- **[HierarchyController.cs](file:///c:/Users/CLienT/STARS-1/backend/Controllers/HierarchyController.cs)**
  - Changed `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` on `GetEmployeeDashboard(Guid id)` to `[Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]`.
  - Wrapped `_hierarchyService.GetEmployeeDashboardAsync` in a `try/catch (UnauthorizedAccessException)` returning HTTP `403` with `ApiResponseDTO<object>.Failure(ex.Message)`.
- **[HierarchyService.cs](file:///c:/Users/CLienT/STARS-1/backend/Modules/OrganizationalStructure/HierarchyService.cs)**
  - In `GetEmployeeDashboardAsync(Guid employeeId, Guid requestUserId, UserRole requestUserRole)`, when `requestUserRole == UserRole.Coordinator` and `employeeId != requestUserId`, enforced scoping so the employee must either:
    - Belong to an active `Team` where `Team.TeamLeaderId == requestUserId`, or
    - Share the Coordinator's `DepartmentId` (and not have `UserRole.Manager`).
  - Throws `UnauthorizedAccessException` if the employee is outside the Coordinator's scope.
- **[HierarchyDashboardTests.cs](file:///c:/Users/CLienT/STARS-1/backend/Tests/OrganizationalStructure/HierarchyDashboardTests.cs)**
  - Added `HierarchyController_GetEmployeeDashboard_CoordinatorTeamMember_ReturnsOk` and `HierarchyController_GetEmployeeDashboard_CoordinatorOutOfScope_Returns403`.

### Verification
- `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~HierarchyDashboardTests" --no-restore` → **12/12 passed** (`Failed: 0, Passed: 12, Skipped: 0`).

---

## 2. FOMS Client Accounts — Live Sync & Count Accuracy

**Commit:** `63ebb41` (`fix(foms-clients): sync client accounts from FOMS and fix count accuracy`)

### Problem
- `GET /api/foms-integration/clients` (`GetClientAccountsAsync`) only queried the local `_db.FomsClientAccounts` table and never pulled client records from FOMS, causing inaccurate counts and stale data when clicking **Sync Refresh**.

### Changes
- **[IFomsIntegrationService.cs](file:///c:/Users/CLienT/STARS-1/backend/Modules/FomsIntegration/IFomsIntegrationService.cs)**
  - Updated `GetClientAccountsAsync` signature to accept `bool forceSync = false`.
- **[FomsIntegrationController.cs](file:///c:/Users/CLienT/STARS-1/backend/Controllers/FomsIntegrationController.cs)**
  - Updated `GetClientAccounts` (`GET /api/foms-integration/clients`) to accept `[FromQuery] bool forceSync = false` and forward it to `_fomsService.GetClientAccountsAsync`.
- **[FomsIntegrationService.cs](file:///c:/Users/CLienT/STARS-1/backend/Modules/FomsIntegration/FomsIntegrationService.cs)**
  - Added `FomsClientsSyncCooldownKey` (`"foms_clients_sync_cooldown"`).
  - In `GetClientAccountsAsync`, when FOMS integration is configured and either `forceSync` is `true` or the cooldown cache has expired, pulls `GET {BaseUrl}/api/integration/stars/clients` (8s timeout, `X-Api-Key` header) and upserts returned client records into `_db.FomsClientAccounts` (matching on normalized `ClientAccountId` and resolving `AccountHandlerUserId` by `EmployeeNumber`). Falls back gracefully to the local cache on error.

### Verification
- `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~ClientSync" --no-restore` → **exited with code 0**.

---

## 3. FOMS Intercepted Overdue Accounts — Manual Review & Task Linking

**Commit:** `2dbf721` (`fix(foms-collections): add manual review Create Task flow for overdue alerts`)

### Problem
- `GET /api/foms-integration/collection-alerts` (`GetAllCollectionAlerts`) only returned already-created `TaskFomsCollectionDetail` records, with no way to surface unlinked overdue invoices for manual review and **Create Task** prefilling.

### Changes
- **[FomsIntegrationController.cs](file:///c:/Users/CLienT/STARS-1/backend/Controllers/FomsIntegrationController.cs)**
  - Updated `GetAllCollectionAlerts` to also query `_db.FomsClientFinancialStatuses` for overdue invoices (`OutstandingBalance > 0` and `CurrentStatus == "Overdue"` or `NextDueDate < nowUtc`) that do not yet have a `TaskFomsCollectionDetail`, enriching them with contact/address metadata from `_db.FomsClientAccounts` and returning them with `starsTaskId = null`, `taskStatus = "Awaiting Task"`, and `routingStatus = "Awaiting Manual Review"`.
  - Added `LinkCollectionTaskDTO` and `POST /api/foms-integration/tasks/link-collection` (`LinkTaskToCollection`) to persist a `TaskFomsCollectionDetail` record when a STARS task is created from manual review.
  - Note: Existing `ProcessOverdueAlertWebhookAsync` behavior was preserved so existing webhook integration tests remain intact.

### Verification
- `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~OverdueAlert|FullyQualifiedName~Collection" --no-restore` → **exited with code 0**.

---

## Summary of Modified Backend Files

| File | Purpose |
| :--- | :--- |
| `backend/Controllers/HierarchyController.cs` | Allow `CoordinatorAndAbove` on `GetEmployeeDashboard`; return 403 on `UnauthorizedAccessException` |
| `backend/Modules/OrganizationalStructure/HierarchyService.cs` | Enforce Coordinator team/department scoping in `GetEmployeeDashboardAsync` |
| `backend/Tests/OrganizationalStructure/HierarchyDashboardTests.cs` | Unit tests for Coordinator allowed & out-of-scope employee dashboard access |
| `backend/Modules/FomsIntegration/IFomsIntegrationService.cs` | Add `forceSync` parameter to `GetClientAccountsAsync` |
| `backend/Modules/FomsIntegration/FomsIntegrationService.cs` | Pull live client accounts from FOMS `/api/integration/stars/clients` with cooldown caching |
| `backend/Controllers/FomsIntegrationController.cs` | Add `forceSync` query param, awaiting-review overdue alerts in `GetAllCollectionAlerts`, and `POST /api/foms-integration/tasks/link-collection` |
