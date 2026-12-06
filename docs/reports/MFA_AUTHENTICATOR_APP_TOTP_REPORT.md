# MFA Authenticator App (RFC 6238 TOTP) & Deferred Email OTP Chooser — Implementation Report

**Status:** COMPLETED — all 9 plan steps checked.
**Plan:** `docs/archived_implementation_plans/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md`
**Repositories:** STARS and Capstone-Frontend-Integration, branch `feature/mfa-authenticator-app-totp` (backup branches `backup/main-before-mfa-authenticator-app` on origin in both).

## 1. Summary
- `POST /api/Auth/login` no longer sends an email. It creates a lightweight `MfaChallenge` (`EmailOtpSentAt = null`) and returns `availableMfaMethods` and `emailCodeSent: false`.
- The user chooses a method on `/login` (STARS) or `/login/confirm` (portal): Authenticator App (TOTP) or email code. The email code is dispatched on demand via `POST /api/Auth/mfa/send-email`.
- `POST /api/Auth/mfa/verify` accepts `method: "totp" | "email"`. Failed attempts share the same 5-failure / 15-minute lockout counter across both methods.
- Self-service enrollment (`status`, `setup`, `confirm`, `disable`) is available to all roles via the shared `AuthenticatorSetupCard`. A Manager can reset a user's TOTP via `POST /api/User/{id}/reset-totp`.
- TOTP secrets are encrypted at rest with AES-256-GCM (HKDF-SHA-256 key, UserId AAD). Replay is blocked by a monotonic `TotpLastUsedTimeStep`. QR codes are rendered locally in the browser.

## 2. Files Created / Modified

### STARS (37 files, +9,812 / −1,869 vs origin/main)
**Backend**
- New: `Modules/AuthenticationAndCredentials/TotpHelper.cs`, `TotpSecretProtector.cs`; migration `20261206143413_AddTotpAuthenticatorMfa` (+ Designer).
- Modified: `AuthService.cs`, `IAuthService.cs`, `IMfaChallengeCache.cs`, `MfaSettings.cs`, `UserService.cs`, `Controllers/AuthController.cs`, `Controllers/UserController.cs`, `Data/AppDbContext.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Models/User.cs`, `Models/MfaChallenge.cs`, `Models/DTOs/AuthResponseDTO.cs`, `Models/DTOs/SessionDTOs.cs`, `Program.cs`, `appsettings.json`.

**Backend tests**
- New: `TotpCryptoAndProtectorTests.cs`, `MfaTotpFlowTests.cs`, `TotpEnrollmentTests.cs`.
- Modified: `MfaTestHelper.cs`, `MfaEmailOtpFlowTests.cs`, `MfaPerformanceTests.cs`.

**Frontend**
- New: `components/AuthenticatorSetupCard/AuthenticatorSetupCard.tsx` + `.css`; `test/AuthenticatorSetupCard.test.tsx`.
- Modified: `Pages/login_page/login.tsx` + `login.css`, `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx`, `test/ConcurrentSessionHandling.test.tsx`, `package.json` / `package-lock.json` (`qrcode`, `@types/qrcode`).

### Capstone-Frontend-Integration (5 files, +309 / −21)
- `src/utils/mfaAuthFlow.ts`, `src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx` + `.css`, `tests/auth-routing-and-proxy.test.mjs`.
- Legacy DMS-only and FOMS-only login paths are untouched. Companion logins still run only after MFA verification succeeds.

## 3. Regression Results (re-run at report time)
| Suite | Result |
| :-- | :-- |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | **1608 passed, 0 failed** |
| `npm --prefix frontend test` (Vitest) | **76 files / 718 tests passed, 0 failed** |
| Portal `node --test` (auth-routing-and-proxy + tab-isolation-and-sso-handoff) | **80 passed, 0 failed** |
| Builds (backend Release, frontend, portal) | Passed in Step 8 verification |

## 4. Edge-Case Matrix (EC-1 … EC-13)
Covered by `MfaTotpFlowTests`, `TotpEnrollmentTests`, `TotpCryptoAndProtectorTests`, `MfaPerformanceTests`, and the existing MFA / session suites. All passing in the 1608-test run above:
- EC-1/4/5: deferred dispatch and cache-first rejection of un-sent email and non-enrolled TOTP.
- EC-2/3: ±1 step skew and replay rejection.
- EC-6/7: shared lockout across methods and mid-challenge method switching.
- EC-8/10: abandoned enrollment and manager reset.
- EC-9: AES-GCM tamper and cross-user AAD rejection.
- EC-11: revocation on password change or deactivation.
- EC-12/13: portal DMS/FOMS isolation and existing email OTP / multi-session behaviour.

## 5. Security Audit
- SEC-06: secrets are stored only as AES-256-GCM ciphertext.
- SEC-09: `availableMfaMethods` is returned only after password verification.
- SEC-17/20: pending challenges and pending TOTP secrets are cleared on revocation.
- SEC-18: no secrets, `otpauth://` URIs or codes are logged.
- Verified through code review and the test suites. The PDF audit generator was not re-run for this report.

## 6. Performance
Measured by `MfaPerformanceTests` (Step 8):
- `/login` queues 0 emails.
- TOTP verification plus secret decryption is sub-millisecond.
- Cache-first rejections run with 0 DB queries.
The tests assert these thresholds and pass. Exact timings vary per run, so none are recorded here.
