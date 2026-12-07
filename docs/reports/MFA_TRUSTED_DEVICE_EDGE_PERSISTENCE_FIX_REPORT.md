# MFA Trusted Device Edge Persistence Fix — Implementation Report

**Status:** COMPLETED — all 7 plan steps checked.
**Plan:** `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_PLAN.md`
**Repositories:** STARS and Capstone-Frontend-Integration, branch `feature/mfa-trusted-device-edge-fix` (rollback: `backup/main-before-mfa-trusted-device-edge-fix` on origin in both repos).

## 1. Root Cause Summary (RC-1 .. RC-6)
| ID | Defect | Fix |
| :-- | :-- | :-- |
| RC-1 | Zero-grace validator rotation: a dropped `Set-Cookie`, double submit or two-tab race presented the old validator and caused a permanent `TokenMismatch` revocation. | `PreviousValidatorHash` + `PreviousValidatorExpiresAt`; the immediately preceding validator is accepted for `RotationGraceWindowSeconds` (default 60, clamped 0..300) when browser and OS binding match. Forged or post-window replays still revoke. |
| RC-2 | Portal silently failed over from the same-origin `/api/stars` proxy to the cross-origin Azure URL, dropping the first-party cookie. | `fetchWithSameOriginRetry` retries `/api/stars` once (400 ms) on 502/503/504 or a network error; cross-origin challenges try the same-origin proxy first when trusting a device and show a helper note. |
| RC-3 | `Login`, `VerifyMfa` and trusted-device endpoints returned cookies without cache opt-out headers. | `Cache-Control: no-store, private`, `Pragma: no-cache`, `Vary: Cookie` on those endpoints. |
| RC-4 | Device binding relied on the legacy `User-Agent` only, so Edge UA reduction caused false `DeviceMismatch` revocations. | `DeviceInfoParser.Parse(userAgent, secChUa, secChUaPlatform)` prefers `Sec-CH-UA` / `Sec-CH-UA-Platform`, falls back to the UA (incl. legacy `Edge/`). Cross-OS / cross-engine revocation is unchanged. |
| RC-5 | Re-trusting the same browser inserted a duplicate row and evicted other devices at the 5-device cap; origin split gave no explanation for the missing "This device" pill. | Same-browser renewal refreshes the existing row in place when the presented cookie validates for an active device of the same user; `TrustedDevicesCard` shows an origin-scope note. |
| RC-6 | Dev proxies mismatched HTTPS/cookie handling; no diagnostics on MFA fallback. | `xfwd: true` (STARS Vite), `cookieDomainRewrite: ''` (Portal Vite); structured reason-coded logs with no tokens or hashes. |

## 2. Files Created / Modified

### STARS (24 files vs origin/main, including the plan document)
**Backend**
- New: `Migrations/20261207180000_AddTrustedDeviceRotationGrace.cs` (+ Designer).
- Modified: `Controllers/AuthController.cs`, `Data/AppDbContext.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Models/TrustedDevice.cs`, `Modules/AuthenticationAndCredentials/AuthService.cs`, `DeviceInfoParser.cs`, `IAuthService.cs`, `ITrustedDeviceCache.cs`, `TrustedDeviceSettings.cs`, `appsettings.json`.

**Backend tests**
- Modified: `TrustedDeviceAuthTests.cs`, `TrustedDevicePerformanceTests.cs`, `TrustedDeviceSettingsAndCacheTests.cs`, `DatabaseStartupDdlTests.cs`, and `AccountLockoutTests.cs`, `MfaEmailOtpFlowTests.cs`, `MfaTotpFlowTests.cs` (new optional arguments in Moq setups).

**Frontend**
- Modified: `frontend/vite.config.ts`, `components/TrustedDevicesCard/TrustedDevicesCard.tsx`, `test/TrustedDevicesCard.test.tsx`.

**Docs**
- New: this report and the archived plan.

### Capstone-Frontend-Integration (5 source files)
- `src/utils/mfaAuthFlow.ts` (retry helper, `sameOriginProxy`), `src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx`, `vite.config.ts`, `tests/auth-routing-and-proxy.test.mjs`.

## 3. API / Schema / Header / Config Changes
- Additive columns on `TrustedDevices`: `PreviousValidatorHash` (varchar 128, null) and `PreviousValidatorExpiresAt` (timestamptz, null); idempotent migration and startup DDL.
- `IAuthService.LoginAsync(..., secChUa, secChUaPlatform)` and `VerifyMfaOtpAsync(..., existingTrustedDeviceToken)`: optional trailing parameters, backward compatible.
- Response headers on login, MFA verify and trusted-device endpoints: `Cache-Control: no-store, private`, `Pragma: no-cache`, `Vary: Cookie`.
- Config: `TrustedDeviceSettings.RotationGraceWindowSeconds` (default 60, clamped 0..300).
- No new NuGet or npm packages.

## 4. Regression Results
| Suite | Baseline | Final |
| :-- | :-- | :-- |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | 1,799 | **1,863 / 1,863 passed** (+64) |
| `npm --prefix frontend test` | 748 | **749 / 749 passed** (78 files) |
| `npm --prefix frontend run build` | clean | clean |
| Portal `npm test` | 92 | **99 / 99 passed** |
| Portal `npm run build` | clean | clean |
| `dotnet ef migrations has-pending-model-changes` | — | No pending changes |

## 5. Edge-Case Matrix
- EC-E01..E09 and E14: backend `ECE*` tests (grace hit, two-tab race, post-window replay revokes, forged validator revokes, cross-OS replay within grace revokes, Edge `Sec-CH-UA` and legacy `Edge/` parsing, no-store headers, same-browser row reuse, no token/hash leakage).
- EC-E10/E11: Portal `auth-routing-and-proxy` tests (same-origin retry, cross-origin fallback guidance).
- EC-E12: `TrustedDevicesCard` origin-note test.
- EC-E13: unchanged EC-01..EC-18 suites, all green. `EC03` and `WorksWithoutCache_UsingTheDatabaseOnly` now run with `RotationGraceWindowSeconds = 0`; post-grace replay is covered by `ECE03`.

## 6. Performance (1,000 iterations, `TrustedDevicePerformanceTests`)
| Measurement | Result | Budget |
| :-- | :-- | :-- |
| Token crypto | p50 4.9 µs | < 0.5 ms |
| Cache-first rejection, 0 DB queries | p50 2.6–2.7 µs | < 0.5 ms |
| Client-Hints parse | p50 0.40 µs | < 0.05 ms |
| Grace-window double validator check | p50 2.8 µs | < 0.5 ms |

## 7. Security Notes
- SEC-06 (hashed storage), SEC-09 (no pre-auth leakage), SEC-17/20 (revocation on credential/account changes) and SEC-18 (no raw tokens/hashes in logs) are preserved.
- `SameSite=Lax`, `HttpOnly`, `Secure`, the `__Host-` prefix and cross-OS / cross-engine theft revocation (EC-06) are unchanged.
- The grace window only accepts the single preceding validator, only before `PreviousValidatorExpiresAt`, and only when the browser and OS binding still match.

## 8. Deployment Notes
- Rollback: `backup/main-before-mfa-trusted-device-edge-fix` in both repos. The migration only adds two nullable columns.
- Ship the backend and Portal changes together so the retry and cookie guard line up with the grace-window server behaviour.
- Cross-origin fallback still cannot persist a trusted-device cookie; the Portal now tells the user and prefers the same-origin proxy.
