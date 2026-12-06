# MFA Email OTP Refactoring Report

Branch: `feature/mfa-email-otp-refactor` (STARS and Capstone-Frontend-Integration). Plan: `docs/archived_implementation_plans/MFA_EMAIL_OTP_REFACTORING_PLAN.md`.

## Summary
Multi-session login approval was removed and replaced with NIST SP 800-63B-4 §3.1.3.2 email OTP MFA (6-digit CSPRNG code, 5-minute default lifetime clamped to 600 s, single use, 5 consecutive-failure cap that resend never resets, 15-minute lockout, 60 s resend cooldown, max 3 resends). `UserSessions`, `SessionsTab` and the per-session idle timeout are retained.

## Files
### STARS (46 files vs origin/main, excluding docs)
**Created:** `Models/MfaChallenge.cs`, `Modules/AuthenticationAndCredentials/MfaSettings.cs`, `IMfaChallengeCache.cs`, migration `20261206120100_ReplaceLoginApprovalWithMfaOtp` (+Designer), tests `MfaEmailOtpFlowTests.cs`, `MfaSchemaSettingsAndCacheTests.cs`, `MfaTestHelper.cs`, `MfaPerformanceTests.cs`, `Email/MfaOtpEmailTests.cs`.
**Deleted:** `Models/LoginApprovalRequest.cs`, `ILoginApprovalCache.cs`, `Tests/.../MultiSessionApprovalFlowTests.cs`.
**Modified (backend):** `AuthController`, `AuthService`, `IAuthService`, `UserService`, `AppDbContext`, `DatabaseStartupDdl`, `SessionTimeoutMiddleware`, `Program.cs`, `appsettings.json`, `User.cs`, `ApiResponseDTO`, `AuthResponseDTO`, `SessionDTOs`, `EmailService`/`IEmailService`/`EmailBackgroundQueue`/`EmailBackgroundWorker`, model snapshot, and updated existing auth tests.
**Modified (frontend):** `login.tsx`/`login.css`, `SessionTimeoutWatcher.tsx`, `SessionSupersededModal.css`, `SessionsTab.tsx`/`.css`, `ConcurrentSessionHandling.test.tsx`, `SessionsTab.test.tsx`.
**Modified (tooling):** `scripts/generate-security-audit-pdf.mjs` (SEC-09 check scoped to the public `ResendVerificationAsync`; it previously spilled into the manager-only `AdminResendVerificationAsync` and reported a false positive).

### Capstone-Frontend-Integration (8 files)
Created `src/pages/LoginConfirmationPage.tsx`/`.css`, `src/utils/mfaAuthFlow.ts`. Modified `src/App.tsx`, `src/pages/LoginPage.tsx`/`.css`, `tests/auth-routing-and-proxy.test.mjs`, `tests/tab-isolation-and-sso-handoff.test.mjs`.

## Regression results
| Suite | Result |
| :-- | :-- |
| `dotnet build` Release | 0 errors |
| `dotnet test` (backend) | 1468 / 1468 passed (1466 + 2 new performance tests) |
| STARS frontend `npm test` | 75 files, 705 / 705 passed |
| STARS frontend `npm run build` | succeeded |
| Portal `node --test` (auth-routing, tab-isolation) | 77 / 77 passed |
| Portal `npm run build` | succeeded |

## Edge cases
EC-1..EC-9 and EC-11 are covered by `MfaEmailOtpFlowTests` (36 tests). EC-10 and EC-12 are covered by the portal tests (companion auth only after verify; no challenge redirects to `/login`). EC-13 is covered by `SessionsTab`/`ConcurrentSessionHandling` tests (0 calls to the removed approval endpoints).

## Security audit
`node scripts/generate-security-audit-pdf.mjs`: **21 / 21 COMPLIANT / VERIFIED**, 0 actionable findings (SEC-06, 08, 09, 17, 18, 20 included). Remnant scan of `LoginApprovalRequest`, `ILoginApprovalCache`, `login-approval`, `pending-login-approvals`, `LoginApprovalModal`, `ApprovalPollRateLimit`: the only hits are the idempotent `DROP TABLE IF EXISTS "LoginApprovalRequests"` in the DDL/migration, historical migration designers, and tests asserting the endpoints are no longer called.

## Performance
- `POST /api/Auth/login`: OTP email is queued via `IEmailBackgroundQueue`. With an injected email service that takes 3 s, login completes in under 1.5 s and the service is never called (`MfaPerformanceTests.Login_QueuesOtpEmailWithoutCallingSmtpDirectly`).
- Expired and bad-token `POST /api/Auth/mfa/verify` are rejected from `IMfaChallengeCache` against a disposed `DbContext` (any query would throw), proving 0 DB queries; p50 over 500 runs is asserted under 1 ms.
- Idle approval polling removed: `SessionTimeoutWatcher` and `SessionsTab` make 0 requests to `/pending-login-approvals`.
- `scripts/perf-test-runner.mjs` was **not** run: it targets the production Azure host and overwrites tracked results, and the plan marks it "if applicable against local backend".
