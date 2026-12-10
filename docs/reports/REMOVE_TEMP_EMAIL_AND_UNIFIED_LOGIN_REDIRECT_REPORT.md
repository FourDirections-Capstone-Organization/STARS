# Report: Remove Change Email (Temp) & Reroute Email Verification Login to Unified Login Portal

> **Status:** COMPLETE and verified  
> **Base:** `origin/main` @ `bf4e72e` | **Feature branch:** `fix/remove-temp-email-and-unified-login-redirect` | **Backup:** `backup/main-before-remove-temp-email-and-unified-login-redirect`  
> **Plan:** `docs/archived_implementation_plans/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_PLAN.md`  
> **New packages:** none (NuGet or npm)

## 1. Summary

1. **Temporary `Change Email (Temp)` feature removed end to end.** The DTO, service method, controller endpoint (`PATCH /api/User/{id}/temp-change-email`), UI state, handlers, button, modal and temp-only tests are gone. The tracking checklist `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` was deleted.
2. **Email verification now hands off to the Unified Login Portal.** On `/verify-email`, both `Continue to Login` (success) and `Back to Login` (error) link to `getCentralLoginUrl()`, which resolves to `https://speedex-system.vercel.app/login` in production. They previously went to STARS's own `/` login page. The Welcome / Credentials email now links to the same portal through the new `AppSettings:CentralLoginUrl` setting. `AppSettings:FrontendUrl` is unchanged and still powers STARS-hosted `/verify-email` links.

## 2. Files

### Deleted
| File | Reason |
| :--- | :--- |
| `backend/Models/DTOs/TempChangeEmailDTO.cs` | Temp-only DTO |
| `backend/Tests/UserAccountManagement/TempChangeEmailTests.cs` | Temp-only tests (200 lines) |
| `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` | All listed temp artifacts removed |

### Modified
| File | Change |
| :--- | :--- |
| `backend/Modules/UserAccountManagement/IUserService.cs` | Removed `TempChangeVerifiedAccountEmailAsync` |
| `backend/Modules/UserAccountManagement/UserService.cs` | Removed `TEMPORARY_TESTING_EMAIL_CHANGE` region |
| `backend/Controllers/UserController.cs` | Removed `temp-change-email` endpoint region |
| `backend/Modules/Email/EmailService.cs` | Added `_centralLoginUrl` (`AppSettings:CentralLoginUrl`, default `https://speedex-system.vercel.app/login`); `BuildWelcomeEmail` uses it (HTML-encoded) |
| `backend/appsettings.json`, `.env.example` | Documented `CentralLoginUrl` / `AppSettings__CentralLoginUrl` and `VITE_CENTRAL_LOGIN_URL` |
| `backend/Tests/Email/EmailServiceTests.cs` | Configured URL, default fallback (null and empty) and HTML-encoding tests |
| `frontend/.../EmployeeDetailPanel.tsx` | Removed 4 state vars, 2 handlers, the `Change Email (Temp)` button and its `FormModal` |
| `frontend/src/components/Auth/authRedirect.ts` | `getCentralLoginUrl()` honors a validated `VITE_CENTRAL_LOGIN_URL` override |
| `frontend/.../email_verification_page.tsx` | Both CTAs are native `<a href={centralLoginUrl}>`; idempotent `preconnect` hint; `useNavigate` removed; `isolateTabFromSharedSession()` untouched |
| `frontend/src/test/EmployeeEmailAndCredentials.test.tsx` | Removed 2 temp tests; added regression check that `Change Email (Temp)` never renders |
| `frontend/src/test/VerifyEmailTabSessionIsolation.test.tsx` | New `Unified Login Portal` suite |

### Added
- `docs/reports/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_REPORT.md` (this report)
- `docs/archived_implementation_plans/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_PLAN.md`

Diff vs `origin/main` for source and tests: 14 files, +207 / -447 (net -240 lines).

## 3. Root causes

- **Temp email change:** a testing-only backdoor (added in `7e2a2de`) that was meant to be removed before production.
- **Wrong login target:** `/verify-email` navigated to STARS's own `/` (`navigate('/')` and `href="/"`), and `BuildWelcomeEmail` linked `FrontendUrl`. Employees are now authenticated through the Unified Login Portal, so both pointed at the wrong place.

## 4. Verification results

| Check | Result |
| :--- | :--- |
| Zero-marker scan (`backend/`, `frontend/src/`, `api-integration-tests/`) for `TEMPORARY - FOR TESTING ONLY…`, `TEMPORARY_TESTING_EMAIL_CHANGE`, `temp-change-email`, `TempChangeEmail`, `TempChangeVerifiedAccountEmail`, `Change Email (Temp` | **0 matches** |
| Backend `dotnet test backend/Tests/Backend.Tests.csproj` | **2129 / 2129 passed**, 0 failed |
| Frontend `npm test` (Node 22.23.5) | **941 / 942 passed** (87 files, 86 passed) |
| Frontend `npm run build` | **Passed** (built in 2.57 s) |

**Frontend failure (pre-existing, unrelated):** `AnnouncementExpiryAndArchive.test.tsx` › "Expiry Date must not precede the Effective Date" uses a hardcoded "future" date `2026-12-10T10:00` that has now passed. It fails regardless of this change and was left unfixed as out of scope.

`tsc --noEmit` has a pre-existing baseline of about 237 errors in STARS. The change took it from 237 to 236, so it added none.

### Edge cases
| ID | Case | Result |
| :--- | :--- | :--- |
| EC-1 | `PATCH /api/User/{id}/temp-change-email` removed | Zero route/symbol matches in the controller or anywhere else in the repo; backend builds and passes |
| EC-2 | Admin UI for verified, unverified and archived accounts | `it.each` regression test: `Change Email (Temp)` never rendered; `Resend Credentials` and `Send Verification` tests still pass |
| EC-3 | Verification success links to the portal (both `credentialsSent` true and false) | Covered by `Unified Login Portal` suite, passing |
| EC-4 | Error and missing-token `Back to Login` links to the portal; resend still works | Covered, passing |
| EC-5 | Cross-tab isolation: `MGR001`'s `localStorage` session untouched, the verification tab has no auth token, exactly one verify call | Covered, passing |
| EC-6 | Untrusted `VITE_CENTRAL_LOGIN_URL` / `redirect_uri` values rejected and fall back to the default | Covered, passing |
| EC-7 | Welcome email links to `CentralLoginUrl`, HTML-encoded, with default fallback | 3 backend tests, passing |

### Performance
- `<link rel="preconnect" href="https://speedex-system.vercel.app">` is injected once on mount and removed on unmount. No duplicates appear on re-render or when a matching hint already exists, and it is skipped when the portal origin equals the page origin. Verified by tests.
- `/verify-email` makes no extra network requests beyond the single `POST /api/email-verification/verify`, plus resend only when the user asks.
- CTAs are native anchors, so there is no SPA router transition or click-handler indirection.
- Dead code removed: 4 `useState` slots in `EmployeeDetailPanel`, 2 handlers, 1 modal tree, and 1 authenticated route plus its DTO.

## 5. Pull request

PR URL: https://github.com/FourDirections-Capstone-Organization/STARS/pull/121 (`fix/remove-temp-email-and-unified-login-redirect` into `origin/main`)
