# MFA "Trust This Device" (Remember Me) — Implementation Report

**Status:** COMPLETED — all 8 plan steps checked.
**Plan:** `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_REMEMBER_ME_PLAN.md`
**Repositories:** STARS and Capstone-Frontend-Integration, branch `feature/mfa-trusted-device` (backup branches `backup/main-before-mfa-trusted-device` on origin in both).

## 1. Summary
- After a verified MFA ceremony, the user can tick **Trust this device for 30 days** (unchecked by default). `POST /api/Auth/mfa/verify` then issues a trusted-device cookie.
- On the next sign-in from that browser, `POST /api/Auth/login` still verifies the password, lockout and account status. If the cookie is valid, MFA is skipped (`requiresMfa: false`, `trustedDeviceUsed: true`). This saves the `MfaChallenge` insert, the SMTP email and the `/mfa/verify` round trip.
- Token: split `{selector}.{validator}` (128-bit + 256-bit CSPRNG, Base64Url). Only `SHA-256(validator)` is stored, compared with `CryptographicOperations.FixedTimeEquals`. The raw token is never serialized into JSON or audit logs.
- Cookie: `__Host-stars_mfa_device` on HTTPS (`stars_mfa_device` on plain-HTTP dev), `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`.
- The validator rotates on every use while the absolute 30-day expiry is kept (non-sliding). A stale validator replay revokes the device (`TokenMismatch`). A changed browser or OS family revokes it (`DeviceMismatch`).
- A user can hold at most 5 trusted devices; the least recently used is evicted (`DeviceLimitEvicted`).
- All of a user's trusted devices are revoked on password change, password reset, onboarding, account deactivation/archiving, TOTP disable, and manager TOTP reset. Normal logout and idle timeout keep the trust.
- Users manage devices in Profile → Security through the new `TrustedDevicesCard` (list, remove one, revoke all).

## 2. Files Created / Modified

### STARS (37 files, +7,223 / −28 vs origin/main, including the plan document)
**Backend**
- New: `Models/TrustedDevice.cs`, `Modules/AuthenticationAndCredentials/TrustedDeviceSettings.cs`, `ITrustedDeviceCache.cs`, `TrustedDeviceTokenHelper.cs`, `TrustedDeviceRevocation.cs`; migration `20261207120000_AddTrustedDevices` (+ Designer).
- Modified: `AuthService.cs`, `IAuthService.cs`, `UserService.cs`, `Controllers/AuthController.cs`, `Data/AppDbContext.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Models/DTOs/AuthResponseDTO.cs`, `Models/DTOs/SessionDTOs.cs`, `Program.cs`, `appsettings.json`.

**Backend tests**
- New: `TrustedDeviceSettingsAndCacheTests.cs`, `TrustedDeviceAuthTests.cs`, `TrustedDevicePerformanceTests.cs`.
- Modified: `AccountLockoutTests.cs`, `MfaEmailOtpFlowTests.cs`, `MfaTotpFlowTests.cs` (new trailing argument in Moq setups), `DatabaseStartupDdlTests.cs`.

**Frontend**
- New: `utils/authCookieConfig.ts`; `components/TrustedDevicesCard/TrustedDevicesCard.tsx` + `.css`; `test/TrustedDevicesCard.test.tsx`.
- Modified: `Pages/login_page/login.tsx` + `login.css`, `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx`, `test/ConcurrentSessionHandling.test.tsx`, `vercel.json` (same-origin `/api/(.*)` rewrite so the cookie is first-party).

### Capstone-Frontend-Integration (4 files, +93 / −4)
- `src/pages/LoginPage.tsx` (`credentials: 'include'`, checkbox relabelled **Remember Employee ID**), `src/pages/LoginConfirmationPage.tsx` + `.css` (trust checkbox, `rememberDevice` payload, `credentials: 'include'`), `tests/auth-routing-and-proxy.test.mjs`.
- `mfaAuthFlow.ts` needed no change. Legacy DMS-only and FOMS-only login paths are untouched (asserted by a test).

## 3. API / Contract Changes
- `MfaVerifyRequestDTO.RememberDevice` (default `false`).
- `AuthResponseDTO.TrustedDeviceUsed`, `AuthResponseDTO.TrustedDeviceExpiresAt`; the cookie value travels in `[JsonIgnore]` fields only.
- New `[Authorize]` endpoints: `GET /api/Auth/trusted-devices`, `DELETE /api/Auth/trusted-devices/{deviceId}`, `POST /api/Auth/trusted-devices/revoke-all`.
- New table `TrustedDevices` (unique `IX_TrustedDevices_Selector`, composite `(UserId, RevokedAt, ExpiresAt)`, cascade delete on `UserId`). Created by both the EF migration and the idempotent startup DDL. Additive only.
- New config section `TrustedDeviceSettings` (`Enabled`, `TrustDurationDays` 1..30, `MaxDevicesPerUser` 1..20, `EnforceDeviceBinding`, `RotateTokenOnUse`).

## 4. Regression Results (Step 7, final code; no production code changed since)
| Suite | Result |
| :-- | :-- |
| `dotnet build backend/Backend.csproj -c Release` | 0 errors |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | **1,799 / 1,799 passed** (baseline 1,675; +124) |
| `npm --prefix frontend test` (Vitest) | **748 / 748 passed** (78 files; baseline 740) |
| `npm --prefix frontend run build` | Clean |
| Portal `npm test` | **92 / 92 passed** (baseline 89) |
| Portal `npm run build` | Clean |
| `dotnet ef migrations has-pending-model-changes` | No pending changes |

## 5. Edge-Case Matrix (EC-01 … EC-18)
Covered by `TrustedDeviceAuthTests`, `TrustedDeviceSettingsAndCacheTests`, `TrustedDevicePerformanceTests`, `TrustedDevicesCard.test.tsx`, `ConcurrentSessionHandling.test.tsx` and the portal `auth-routing-and-proxy` tests. All passing.
- EC-01/02: opt-in default; valid trusted login with validator rotation and preserved absolute expiry.
- EC-03/06: stale-validator replay and browser/OS mismatch revoke the device, clear the cookie, write a security alert and force MFA.
- EC-04: expiry is absolute; the cookie is cleared after `ExpiresAt`.
- EC-05: another user on the same browser ignores the cookie and does not revoke the owner's device.
- EC-07/08: wrong password, login lockout and MFA lockout are never bypassed.
- EC-09: logout and idle timeout keep the trust.
- EC-10/11/12/13: revocation on password change, reset, deactivation/archive, TOTP disable and admin TOTP reset.
- EC-14/15: 5-device LRU cap; revoke one and revoke all, clearing the cookie only for the current device.
- EC-16/17: malformed cookies and cached revoked/expired/cross-user selectors are rejected with zero DB queries.
- EC-18: DMS/FOMS fallback logins unchanged.

## 6. Security Audit
- SEC-06: only `SHA-256(validator)` is stored; raw tokens never appear in JSON bodies.
- SEC-09: no pre-authentication behaviour changes; the cookie is evaluated only after the password check.
- SEC-17/20: all trusted devices are revoked on password and account changes.
- SEC-18: no raw tokens or hashes in audit logs (`RawTokens_AndHashes_NeverReachJsonOrAuditLogs`).
- Cookie flags and the `__Host-` prefix are asserted by controller tests, including the plain-HTTP development cookie.
- Concurrency: `ValidatorHash` is an EF concurrency token, so two simultaneous sign-ins with one cookie cannot both rotate it. The loser gets a retryable error rather than a false theft revocation.
- Verified through the test suites; the PDF audit generator was not re-run.

## 7. Performance (1,000 iterations, `TrustedDevicePerformanceTests`)
| Measurement | Result | Budget |
| :-- | :-- | :-- |
| Token generate + parse + hash + `FixedTimeEquals` | p50 6.7 µs, p99 18.5 µs | < 0.5 ms |
| Cache-first rejection (revoked / expired / cross-user), `DbContext` disposed | p50 2.6 µs, 0 queries | < 0.5 ms |
| Login evaluation with no cookie | mean 1.7 µs, 0 cache lookups, 0 queries | 0 extra work |

A trusted-device login replaces three HTTP calls (`/login`, `/mfa/send-email`, `/mfa/verify`) with one and removes the SMTP wait.

## 8. Deployment Notes
- Rollback: backup branches `backup/main-before-mfa-trusted-device` in both repos. The migration only adds a new table.
- The STARS frontend `vercel.json` rewrite must ship together with the backend so the cookie is first-party on `stars-two-chi.vercel.app`.
- Cookies are always `SameSite=Lax`; a genuinely cross-origin request simply falls back to MFA.
