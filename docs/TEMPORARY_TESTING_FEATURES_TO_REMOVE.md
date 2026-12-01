# Temporary Testing Features to Remove Before Production

All items listed below are marked with:
`// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]`
and wrapped in `#region TEMPORARY_TESTING_EMAIL_CHANGE` (backend C#) where applicable.

---

## 1. Backend Temporary Artifacts

| Artifact | Location | Symbol / Region | Action Required Before Production |
| :--- | :--- | :--- | :--- |
| **DTO** | `backend/Models/DTOs/TempChangeEmailDTO.cs` | `TempChangeEmailDTO` | Delete file |
| **Service Interface** | `backend/Modules/UserAccountManagement/IUserService.cs` | `TempChangeVerifiedAccountEmailAsync` | Remove method signature |
| **Service Implementation** | `backend/Modules/UserAccountManagement/UserService.cs` | `#region TEMPORARY_TESTING_EMAIL_CHANGE` (`TempChangeVerifiedAccountEmailAsync`) | Remove `#region` block |
| **Controller Endpoint** | `backend/Controllers/UserController.cs` | `#region TEMPORARY_TESTING_EMAIL_CHANGE` (`PATCH /api/User/{id:guid}/temp-change-email`) | Remove `#region` block |
| **Unit Tests** | `backend/Tests/UserAccountManagement/TempChangeEmailTests.cs` | `TempChangeEmailTests` | Delete file |

---

## 2. Frontend Temporary Artifacts

*(To be populated in Step 7)*

---

## 3. Verification Command Before Production

Run the following search to confirm zero temporary markers remain:
```powershell
Select-String -Path backend/**, frontend/src/** -Pattern "TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION" -Recurse
```
