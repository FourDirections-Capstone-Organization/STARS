# Unified Login System Discovery & Employee ID Overhaul Report

**Date:** 2026-12-11
**Branches:** STARS `feature/unified-login-discovery-and-id-overhaul`; Capstone-Frontend-Integration `feature/unified-login-system-discovery`
**Plan:** `docs/archived_implementation_plans/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_PLAN.md`
**Pull requests:** STARS: https://github.com/FourDirections-Capstone-Organization/STARS/pull/131 | Capstone-Frontend-Integration: https://github.com/Hermione-Benitez/Capstone-Frontend-Integration/pull/17

---

## 1. Summary

The Unified Login page used to guess which system owned an account by sending the submitted password to STARS, then DMS, then FOMS. When the same `EMP-001` existed in DMS and FOMS, the first system that accepted the password won, so a user could be signed into the wrong system. A STARS-only `EMP-001` also blocked a legacy DMS/FOMS `EMP-001` through the STARS short-circuit. Every legacy FOMS login cost up to three round-trips.

Login is now identifier-first. After the user types an Employee ID, STARS reports which systems know it, the user picks one (or it is auto-selected when there is only one), and credentials go **only** to that system. STARS also now issues Employee IDs as `AAA-NNN` (editable 3-letter prefix plus a per-prefix auto-number), matching the format DMS and FOMS already use.

No DMS or FOMS code changed. No new NuGet or npm packages and no database migrations.

## 2. Root Causes Resolved

| ID | Area | Resolution |
| :-- | :-- | :-- |
| RC-1 | Portal login | The STARS → DMS → FOMS password fallback is removed. `handleSubmit` sends credentials only to the selected system; a STARS rejection is final. |
| RC-2 | Portal login | A new `POST /api/Auth/discover-systems` endpoint returns `{ key, fullName, authProvider }` tuples with no PII. The portal shows only matching systems by full name. |
| RC-3 | Portal session | `normalizeEmployeeId()` no longer strips `EMP-`, so `EMP-001`, `001` and `MGR-001` stay separate accounts in per-tab isolation. |
| RC-4 | STARS backend | `GenerateEmployeeNumberAsync(prefix)` reads only rows for that prefix (`AsNoTracking`), returns `MAX + 1` (minimum `001`, never `000`) and counts archived and deactivated users so IDs are never reused. |
| RC-5 | STARS backend | `RegisterAsync` uppercases the ID, requires `^[A-Z]{3}-[0-9]{3,}$` with a sequence of at least 1, checks duplicates case-insensitively and reports a concurrent unique-index conflict cleanly. |
| RC-6 | STARS frontend | The Add Employee modal has an editable, always-uppercase 3-letter prefix, quick-pick chips and a read-only auto-number preview. The 4-digit padding is gone. |

## 3. Files Changed

### STARS (17 files, +1,573 / −101)

**Backend**
- `Controllers/AuthController.cs`: `POST /api/Auth/discover-systems` (anonymous, `SystemDiscoveryRateLimit`, `Cache-Control: no-store`).
- `Controllers/UserController.cs`, `Modules/UserAccountManagement/IUserService.cs`: `GET /api/User/next-employee-number?prefix=XXX` (400 on an invalid prefix).
- `Modules/UserAccountManagement/EmployeeNumberHelper.cs` (new): prefix and ID normalization and validation.
- `Modules/UserAccountManagement/UserService.cs`: prefix-filtered ID generation, register-time normalization and validation, cache invalidation on register, update, deactivate, activate and archive.
- `Modules/AuthenticationAndCredentials/AuthService.cs`, `IAuthService.cs`: `DiscoverSystemsAsync` with parallel STARS/DMS/FOMS probes and a 3.5 s per-probe cap.
- `Modules/AuthenticationAndCredentials/ISystemDiscoveryCache.cs` (new): 30 s `IMemoryCache`-backed cache.
- `Models/DTOs/SystemDiscoveryDTO.cs` (new): request, response and system DTOs.
- `Program.cs`: cache registration and the `SystemDiscoveryRateLimit` policy.

**Frontend**
- `Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`: prefix and auto-number control, submit gating, `AddEmployeeModal` exported for tests.
- `Pages/login_page/login.tsx`, `forgotpassword_page.tsx`, `email_verification_page.tsx`: uppercase Employee ID input and `EMP-001` placeholders.

**Tests**
- `backend/Tests/.../EmployeeNumberGenerationTests.cs` (rewritten: the old tests checked a private copy of the retired generator), `SystemDiscoveryServiceTests.cs` (new), `frontend/src/test/EmployeeIdPrefixGeneration.test.tsx` (new).

### Capstone-Frontend-Integration (8 files, +1,053 / −435)

- `src/pages/LoginPage.tsx`, `LoginPage.css`: debounced discovery, system dropdown, strict per-system routing.
- `src/utils/systemDiscovery.ts` (new): discovery client with 30 s cache, abort, failover and degraded fallback.
- `src/utils/auth.ts`: `normalizeEmployeeId` fix, `SYSTEM_DISPLAY_NAMES`.
- `src/utils/mfaAuthFlow.ts`, `src/pages/LoginConfirmationPage.tsx`: `targetSystem` carried through MFA and post-login routing.
- `tests/auth-routing-and-proxy.test.mjs`, `tests/tab-isolation-and-sso-handoff.test.mjs`.

## 4. Standards Applied

| Standard | Applied as |
| :-- | :-- |
| Identifier-first / home realm discovery (Entra ID, Auth0, Okta) | The system is resolved from the ID before credentials are evaluated. |
| OWASP Authentication Cheat Sheet | `POST` body (no ID in URLs), per-IP rate limit, `no-store`, no PII in the response, generic credential errors. |
| RFC 8265 / NIST SP 800-63B | IDs are canonicalized (trim, uppercase) on client and server; passwords are never touched. |
| W3C / MDN constraint validation | `autoCapitalize`, CSS `text-transform`, `pattern` and synchronous JS uppercasing. |
| Structured, immutable HRIS identifiers | `AAA-NNN`, 1-based sequence, retired IDs never reused. |

## 5. Deviations From the Plan

- **Rate limit:** discovery uses a dedicated `SystemDiscoveryRateLimit` (per-IP sliding window, 60/min) instead of `AuthRateLimit`. `AuthRateLimit` is shared with `/login` and MFA, so debounced lookups would use up the permits a user needs to sign in. On a 429 the portal lists all three systems.
- **Probe timeout:** the existing DMS/FOMS existence checks take no `CancellationToken`, so each probe is bounded with `Task.WhenAny` against a delay instead.
- **Prefix input:** `maxLength={3}` is omitted on purpose, because the browser would truncate a paste before `onChange` runs. `sanitizeEmployeeIdPrefix()` enforces the limit instead.
- **Degraded fallback:** the portal keeps the systems discovery did return and adds the missing ones, rather than replacing the list with all three.
- **Onboarding and privacy:** these still come first, so after a first-login onboarding or privacy acceptance a multi-system user lands on `/portal`.

## 6. Test Results

| Suite | Result |
| :-- | :-- |
| STARS backend `dotnet test` | 2,268 passed, 0 failed (re-run 2026-12-11 for this report) |
| STARS frontend `vitest run` | 93 files / 1,026 tests passed, 0 failed |
| STARS `npx tsc --noEmit` | 222 errors, identical to the pre-change baseline; none in the touched files |
| STARS `npm run build` | succeeds |
| Portal `npm test` | 120 passed, 0 failed (re-run 2026-12-11) |
| Portal `npx tsc --noEmit` / `npm run build` | clean / succeeds |

New tests: 69 backend (45 ID generation cases, 24 discovery cases; 5 obsolete tests retired), 10 STARS frontend, 25 portal (19 discovery and routing, 6 tab isolation).

### Edge-case coverage (plan section 7)

- **EC-1 / EC-2 / EC-3:** discovery returns exactly the matching systems with the right `authProvider`; the portal tests record every URL and confirm a selected DMS or FOMS account never reaches STARS or the other system, even with a wrong password. A single match is auto-selected.
- **EC-4 / EC-5:** IDs without `@` are uppercased as typed; emails are left alone and discovery lowercases them. An unknown email skips the DMS probe.
- **EC-6:** a multi-system STARS account authenticates through STARS and then fetches only the chosen system's companion token; `allowedSystems` is kept, so `/portal` still lists every system.
- **EC-7:** superadmin `0000` and legacy 4-digit IDs still work; legacy IDs coexist with `AAA-NNN`.
- **EC-8:** a slow or failing DMS/FOMS gives `degraded: true` within the 3.5 s cap, is not cached, and the portal never blocks sign-in.
- **EC-9 / EC-10:** first `MGR` gives `MGR-001`; with `CRD-001` archived the next is `CRD-002`.
- **EC-11:** `register` normalizes `mgr-001` to `MGR-001` and rejects `EMP-000`, `0002`, `EMP002`, `EMP-01`, `EM-001` and `EMP-00A`.
- **EC-12:** stale lookups are aborted (portal and Add Employee modal); rapid `MGR` to `CRD` typing never fetches `MGR`.
- **EC-13:** tabs signed in as `EMP-001`/`001` and `EMP-001`/`MGR-001` keep separate sessions and tokens.

### Performance

| Area | Before | After |
| :-- | :-- | :-- |
| Legacy FOMS login | up to 3 sequential login calls | 1 login call, plus one cached discovery call |
| Discovery on a cache hit | n/a | under 2 ms in the test (the STARS row is deleted between calls to prove the database is skipped) |
| Email discovery | n/a | DMS is skipped unless STARS resolves an Employee ID |
| Next Employee ID | full-table load plus gap loop | prefix-filtered `AsNoTracking` query; with 2,000 users over 5 prefixes a warm call is under 50 ms |

The benchmark runs against the in-memory test provider, so it checks the code path, not PostgreSQL index use.

## 7. Notes

- Frontend runs leave untracked `STARS_Delivery_Summary_Report_*.pdf` files in `frontend/`; they are not part of this change.
- `KpiReportsIntegrationTests.Perf_SafeFormulaParser_*` and `OrgStructureQueryBenchmarkTests` are timing tests that can fail under full-suite load and pass alone. Neither failed in the final run.
