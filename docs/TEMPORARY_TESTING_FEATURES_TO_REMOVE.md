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

| Artifact | Location | Symbol / Marker | Action Required Before Production |
| :--- | :--- | :--- | :--- |
| **State & Handlers** | `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx` | `showTempEmailModal`, `tempNewEmail`, `tempEmailError`, `savingTempEmail`, `handleOpenTempEmailModal`, `handleTempChangeEmail` (`// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]` .. `// [/TEMPORARY]`) | Remove state and handler blocks |
| **UI Button** | `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx` | `Change Email (Temp)` button in Personal Information Email row (`{/* [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION] */}` .. `{/* [/TEMPORARY] */}`) | Remove button block |
| **UI Modal** | `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx` | `FormModal` for `"Change Email (Temporary Testing)"` (`{/* [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION] */}` .. `{/* [/TEMPORARY] */}`) | Remove modal block |
| **Unit Tests** | `frontend/src/test/EmployeeEmailAndCredentials.test.tsx` | `Change Email (Temp)` test cases | Remove the two `Change Email (Temp)` tests (keep the permanent `Resend Credentials` test) |

---

## 3. Verification Command Before Production

Run the following search to confirm zero temporary markers remain:
```powershell
Select-String -Path backend/**, frontend/src/** -Pattern "TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION" -Recurse
```
