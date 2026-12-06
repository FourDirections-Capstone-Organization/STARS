# STARS CI/CD Failure Investigation & Build Optimization Report

**Date:** December 4, 2026  
**Repository:** `FourDirections-Capstone-Organization/STARS`  
**Branch:** `refactoring/bug-fix`

---

## 1. Root-Cause Findings

### A. Continuous Deployment (`refactoring-bug-fix_stars.yml`) Failure
- **Run:** `47242960516` (`Build and deploy ASP.Net Core app to Azure Web App - STARS`) failed during `Run automated unit tests` (`Backend.Tests.dll`: 2 failed, 1,306 passed).
- **2 Stale Test Assertions** (left over from pre-alignment behavior before Phase 1.2 & Phase 1.3):
  1. `Backend.Tests.AuthenticationAndCredentials.OnboardingDmsScopingTests.CompleteOnboarding_DmsUser_CascadesPasswordToDms` (`OnboardingDmsScopingTests.cs:136`): asserted `role: null` in `ProvisionEmployeeAsync`, whereas `AuthService.CompleteOnboardingAsync` now preserves `user.DmsRole ?? "Encoder"` (`"Encoder"`).
  2. `Backend.Tests.UserAccountManagement.UserUpdateMultiSystemTests.UpdateAsync_ValidTargetSystems_UpdatesAndDispatchesCorrectly` (`UserUpdateMultiSystemTests.cs:156`): asserted `status: "Inactive"` in `ProvisionEmployeeAsync`, whereas `UserService.UpdateAsync` now sends DMS-canonical `"Locked"` when DMS access is removed.

### B. Continuous Deployment Slow Build Root Cause
- `.github/workflows/refactoring-bug-fix_stars.yml` previously:
  1. Had **no NuGet package cache**, downloading all NuGet dependencies from scratch on every push.
  2. Executed **`dotnet restore` + `dotnet build` three separate times** (`dotnet build Backend.csproj`, then `dotnet test Backend.Tests.csproj` without `--no-build`, then `dotnet publish Backend.csproj` without `--no-build`).

### C. Remaining CI Failure Note
- `CI` run `47242960593` (`01:22:42Z`) ran on `deb03be` (pushed concurrently right before our `FomsEndorsementIntegration.test.tsx` fix merge `25640d7`). Meanwhile, CI run `47242921416` (`Merge branch 'refactoring/bug-fix'`) **passed** all 3 jobs (`Backend`, `Frontend`, `Docker Images`) and automatically closed Issue `#64`.
- Open Issue `#63` (`CI Failure: frontend on feature/employee-ui-improvements`) remains on the separate `feature/employee-ui-improvements` branch (same `TaskView.tsx` test mismatch).

---

## 2. Implemented Fixes (Minimal & Performance-Optimal)

1. **`backend/Tests/AuthenticationAndCredentials/OnboardingDmsScopingTests.cs`:** Updated expected `role` argument from `null` to `"Encoder"`.
2. **`backend/Tests/UserAccountManagement/UserUpdateMultiSystemTests.cs`:** Updated expected `status` argument from `"Inactive"` to `"Locked"`.
3. **`.github/workflows/refactoring-bug-fix_stars.yml`:**
   - Added `actions/cache@v4` for `~/.nuget/packages` keyed by `hashFiles('backend/**/*.csproj')`.
   - Consolidated build/test/publish into a single `dotnet restore` → `dotnet build --no-restore` → `dotnet test --no-build` → `dotnet publish --no-build` pipeline, eliminating 2 redundant restores and 2 redundant full builds.

---

## 3. Verification

- **Local CD pipeline check (`dotnet build --no-restore -c Release` → `dotnet test --no-build` → `dotnet publish --no-build`):**
  - `OnboardingDmsScopingTests` & `UserUpdateMultiSystemTests`: **4/4 passed**.
  - `dotnet publish --no-build -c Release`: **Succeeded**.
