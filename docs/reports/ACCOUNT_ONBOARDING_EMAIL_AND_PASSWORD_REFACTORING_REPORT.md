# Verify-First Account Onboarding Email & CSPRNG Temporary Password — Verification Report

**Plan:** `docs/archived_implementation_plans/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_PLAN.md`

| Repo | Feature branch | Target | Backup branch |
| :--- | :--- | :--- | :--- |
| STARS | `feature/account-email-and-password-refactor` | `main` | `backup/main-before-account-email-and-password-refactor` |

Step branches: `step-1-backend-verify-first-credentials-and-csprng`, `step-2-frontend-verify-first-onboarding-ui`, `step-3-regression-edge-case-and-perf-verification`.

## Root Causes Resolved

| ID | Root cause | Fix |
| :--- | :--- | :--- |
| RC-1 | `RegisterAsync` sent a verification email and a credentials email at once, before the mailbox was proven. | Registration sends only the verification email. `VerifyEmailAsync` issues a fresh temporary password and sends the single credentials email after verification. |
| RC-2 | `System.Random` and a LINQ `OrderBy` shuffle generated passwords; the test file tested a copy of the generator. | New `TemporaryPasswordGenerator` (`RandomNumberGenerator.GetInt32` + `Shuffle`, `stackalloc`, buffer cleared). Tests call the production class. |
| RC-3 | Temporary passwords never expired. | New nullable `User.TempPasswordExpiresAtUtc` (24 h), enforced in `LoginAsync` and `CompleteOnboardingAsync`, cleared on change and reset. |
| RC-4 | Credentials could be resent to unverified accounts; email templates did not HTML-encode. | `ResendLoginCredentialsAsync` rejects unverified accounts; templates encode name, employee number and password. |
| RC-5 | Frontend copy still described the old dual-email flow. | Create-account modal, verification page and Manager panel updated; Resend Credentials hidden until verified. |

## Files Changed (vs `origin/main`)

**Backend:** `Data/AppDbContext.cs`, `Models/User.cs`, `Migrations/20261210014854_AddTempPasswordExpiresAtUtc` (+ Designer, snapshot), `Modules/Utilities/TemporaryPasswordGenerator.cs` (new), `Modules/AuthenticationAndCredentials/CompanionPasswordSync.cs` (new), `AuthService.cs`, `EmailVerificationService.cs`, `Modules/Email/EmailService.cs`, `Modules/UserAccountManagement/UserService.cs`.

**Backend tests:** `TempPasswordGenerationTests.cs`, `UserRegistrationEmailTests.cs`, `EmailServiceTests.cs`, `TempPasswordExpiryTests.cs` (new), `EmailQueueItemSecretHygieneTests.cs` (new, Step 3).

**Frontend:** `SystemAdmin_Dashboard.tsx`, `EmployeeDetailPanel.tsx`, `email_verification_page.tsx`, `test/EmployeeEmailAndCredentials.test.tsx`.

**Docs:** archived plan, this report. No new NuGet or npm packages.

Additions beyond the plan: shared `CompanionPasswordSync` (bounded 3 s DMS/FOMS sync used by both verify and resend); `EmailVerificationToken` is an EF concurrency token so two simultaneous redemptions cannot both send credentials; `CompleteOnboardingAsync` also rejects expired temporary passwords; removed the unused duplicate `AuthService.GenerateTempPassword()`.

## Edge-Case Matrix

| ID | Result | Covered by |
| :--- | :---: | :--- |
| EC-01 one verification email, no credentials at registration | Pass | `UserRegistrationEmailTests.RegisterAsync_EnqueuesOnlyVerificationEmail_WithNoCredentials` |
| EC-02 verify issues 24 h fresh password + one credentials email | Pass | `RegisterThenVerify_IssuesFreshTemporaryPasswordOnce_AndReplayFails` |
| EC-03 token replay fails, no duplicate email | Pass | same test, plus `EmailVerificationToken_IsAConcurrencyToken_...` |
| EC-04 onboarded user re-verifying keeps password, no email | Pass | `VerifyEmailAsync_ForOnboardedUser_DoesNotResetPasswordOrSendCredentials` |
| EC-05 generator: 16 chars, valid, unique over 1,000, rejects < 15 | Pass | `TempPasswordGenerationTests` |
| EC-06 HTML encoding of `&`, `<`, `>`, `'` | Pass | `EmailServiceTests` (welcome and verification templates) |
| EC-07 valid login works, expired rejected, wrong password stays generic | Pass | `TempPasswordExpiryTests` |
| EC-08 change/reset clear expiry; null expiry unaffected | Pass | `TempPasswordExpiryTests` |
| EC-09 resend rejects unverified, rotates and revokes sessions for verified | Pass | `ResendLoginCredentialsAsync_*` |
| EC-10 no token or password in `EmailQueueItem.ToString()` or logs | Pass | `EmailQueueItemSecretHygieneTests` (new); logger calls audited: they record only user id, email, employee number |

## Verification Results

| Check | Result |
| :--- | :--- |
| `dotnet build backend/Backend.csproj -c Release` | 0 errors, 0 warnings |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | 2129 / 2129 passed |
| `npm --prefix frontend test -- --run` | 927 / 928 passed |
| `npm --prefix frontend run build` | Success |

The one frontend failure is pre-existing and unrelated: `AnnouncementExpiryAndArchive.test.tsx` › "validates that Expiry Date must not precede the Effective Date" hardcodes `2026-12-10T10:00` as a future date, which passed on the day of this run. It fails identically without these changes.

## Performance

| Measure | Before | After |
| :--- | :--- | :--- |
| Emails enqueued at registration | 2 | 1 (50% fewer) |
| 10,000 temporary passwords | not measured (`System.Random` + LINQ) | 37.9 ms (target < 50 ms) |
| Verification response | flag flip | one `SaveChangesAsync`; email sent through the background queue; companion sync bounded at 3 s |

## PR

[STARS PR #119](https://github.com/FourDirections-Capstone-Organization/STARS/pull/119) into `main`.
