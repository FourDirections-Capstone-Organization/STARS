# MFA Multi-Account Trusted Device Persistence — Implementation Report

**Status:** COMPLETED — all 4 plan steps checked.
**Plan:** `docs/archived_implementation_plans/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_PLAN.md`
**Repository:** STARS, branch `feature/mfa-multi-account-trusted-device` (rollback: `backup/main-before-mfa-multi-account-trusted-device` on origin, cut from `origin/main` at `1b25dcf`).

## 1. Root Cause Summary (RC-1 .. RC-4)
| ID | Defect | Fix |
| :-- | :-- | :-- |
| RC-1 | The browser held a single `{selector}.{validator}` token in `__Host-stars_mfa_device`. Remembering Account B overwrote Account A's token, so A was sent back to the MFA method chooser even though A's `TrustedDevices` row was still active. | The cookie is now a bounded, MRU-ordered jar of `~`-delimited tokens (default 10, clamped 1..20). Remembering or rotating one account upserts its token and leaves every other account's token in place. |
| RC-2 | A rejection (revoked, expired, unknown, mismatch) or "Revoke all" deleted the whole cookie, wiping other accounts' trust. | Only the affected selector(s) are pruned and the remaining tokens are re-emitted. The cookie is deleted only when no token is left. |
| RC-3 | Same-browser renewal and the "This device" badge parsed one token only. | Both parse the whole jar. Renewal refreshes the signed-in user's row in place; the badge shows on every account's own row. |
| RC-4 | Evaluating `k` tokens naively would cost `k` DB round-trips on a cold cache. | Pass 1 reads `ITrustedDeviceCache` for every selector (0 DB queries). Pass 2 is at most one batched `WHERE "Selector" = ANY(@p)` query on `IX_TrustedDevices_Selector`, warming the cache. |

## 2. Files Created / Modified (vs `origin/main`)
**Backend**
- Modified: `Controllers/AuthController.cs`, `Models/DTOs/AuthResponseDTO.cs`, `Modules/AuthenticationAndCredentials/AuthService.cs`, `IAuthService.cs`, `TrustedDeviceSettings.cs`, `TrustedDeviceTokenHelper.cs`, `appsettings.json`.

**Backend tests**
- Modified: `Tests/AuthenticationAndCredentials/TrustedDeviceAuthTests.cs`, `TrustedDevicePerformanceTests.cs`, `TrustedDeviceSettingsAndCacheTests.cs`.

**Frontend**
- Modified: `frontend/src/test/TrustedDevicesCard.test.tsx`. `TrustedDevicesCard.tsx`, `login.tsx` and `authCookieConfig.ts` needed no change because every trusted-device call already sends `authCookieConfig`.

**Docs**
- New: this report and the archived plan.

## 3. Config & API / Cookie Contract Changes
- New setting `TrustedDeviceSettings.MaxTokensPerBrowser` (default 10, `EffectiveMaxTokensPerBrowser` clamped 1..20).
- Cookie value format: `{S1}.{V1}~{S2}.{V2}~...`. A legacy single token is a valid one-entry jar, so existing cookies keep working. `~` is a valid RFC 6265 `cookie-octet` outside the Base64Url alphabet. At 10 tokens the cookie is 692 bytes, against the 4,096-byte limit.
- `IAuthService.RevokeTrustedDeviceAsync` / `RevokeAllTrustedDevicesAsync`: new optional trailing parameters `currentDeviceToken` and `cookieMutation`. `TrustedDeviceCookieMutation` is never serialized to JSON.
- `AuthResponseDTO.IssuedTrustedDeviceCookieExpiresAt` is `[JsonIgnore]`. The jar cookie's `Max-Age` can cover the newest account's horizon while `TrustedDeviceExpiresAt` in the JSON stays the signed-in user's absolute device expiry. Server-side `ExpiresAt` is never extended (EC-04).
- **Zero database migrations and zero new NuGet or npm packages.** The Unified Portal forwards the opaque cookie unchanged, so no Portal change is needed.

## 4. Regression Results
| Suite | Baseline | Final |
| :-- | :-- | :-- |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | 2,011 | **2,073 / 2,073 passed** (+62) |
| `npm --prefix frontend test` | 904 (85 files) | **908 / 908 passed** (85 files, +4) |
| `npm --prefix frontend run build` | succeeded | succeeded |
| `dotnet build backend/Backend.csproj -c Release` | — | succeeded, 0 errors |

## 5. Edge-Case Matrix
- **EC-MA01 .. EC-MA12:** each covered by passing `ECMA*` backend tests; EC-MA08 also by the `TrustedDevicesCard` "multi-account cookie jar" frontend tests. Covered scenarios: A-B-A and B-A re-login keep both accounts remembered, 3..10 accounts, 11th account evicts the oldest, legacy single-token cookie, revoked device prunes only its own selector, Remove / Revoke all strip only the caller's selectors, in-place renewal, two-tab grace window, malformed segments (all-malformed jar: 0 cache lookups and 0 DB queries), and an expired account does not extend its absolute expiry.
- **EC-01 .. EC-18 and EC-E01 .. EC-E14:** the existing suites are unchanged and green in the full run.

## 6. Performance (1,000 iterations, `TrustedDevicePerformanceTests`)
| Measurement | Result | Budget |
| :-- | :-- | :-- |
| `ParseCookieJar` + `UpsertToken`, 10 accounts (jar 669 chars + 23-byte name = 692 B) | p50 23.7 µs | < 50 µs |
| Multi-account cache-first rejection, revoked (10-token jar, 0 DB queries) | p50 20.2 µs | < 500 µs |
| Same, expired | p50 19.6 µs | < 500 µs |
| Same, cross-user | p50 17.5 µs | < 500 µs |
| Existing: token crypto / Client Hints / grace window / single-token cache-first / no-cookie | 5.8 µs / 0.4 µs / 3.6 µs / 5.4–7.8 µs / 3.8 µs | unchanged budgets |

`ParseCookieJar` reuses each valid segment's string as `RawToken`, which dropped the parse + upsert p50 from 30.0 µs to 23.7 µs.

## 7. Security Notes
- SEC-06 (hashed storage, no raw tokens in JSON), SEC-09, SEC-17/20 (full revocation on credential changes), SEC-18 (no tokens or hashes in logs), EC-06 (browser + OS binding) and the 60 s rotation grace window are preserved.
- A token only ever skips MFA for the account it was issued to. Other users' tokens are never pruned during evaluation, even dead ones; they leave the jar when their owner signs in.
- The cookie keeps `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/` and the `__Host-` prefix on HTTPS.

## 8. Deployment Notes
- Rollback: `backup/main-before-mfa-multi-account-trusted-device`. No schema change, so a rollback needs no database action. A jar with several tokens read by the old code fails the single-token length check and the browser is asked for MFA once, then reissued a single token.
- `MaxTokensPerBrowser` defaults to 10 when the key is absent from configuration.
