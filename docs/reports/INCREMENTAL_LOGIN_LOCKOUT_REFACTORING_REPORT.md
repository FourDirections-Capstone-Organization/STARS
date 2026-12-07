# Incremental Login Lockout Refactoring — Completion Report

**Date:** 2026-12-07
**Branch:** `feature/incremental-login-lockout` → `main` (both repositories)
**Backup Branch (rollback point):** `backup/main-before-incremental-login-lockout` (STARS and Capstone-Frontend-Integration)
**Plan:** `docs/archived_implementation_plans/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_PLAN.md`

---

## 1. Executive Summary

The permanent deactivation after 3 failed password attempts was replaced with a standards-based progressive, time-bounded lockout: **5 attempts per tier → 15 min → 30 min → 60 min (ceiling)**. A locked account is rejected from an in-memory cache with no database query and no PBKDF2 work, the user is alerted by a non-blocking email, the lockout is written to the audit log, and both frontends show a zero-polling `MM:SS` countdown. Accounts are never deactivated by failed logins, so the lockout cannot be used as a permanent denial of service. A temporary lockout no longer calls DMS/FOMS, which removes both the up-to-3,000 ms blocking wait and cross-system state drift.

Owner decisions applied during implementation:
- **F-01:** the STARS Manager exemption was removed. Managers get the same temporary lockout (never deactivated, sessions kept, another Manager can unlock early).
- The tier number is not shown in either UI; the banner shows the cooldown length and countdown only.

---

## 2. Standards Used

| Parameter | Value | Source |
| :--- | :--- | :--- |
| Attempts per tier | 5 (clamped 3..10) | OWASP Authentication Cheat Sheet; OWASP Blocking Brute Force Attacks; PCI DSS v4.0 Req 8.3.4 |
| Tier 1 / 2 / 3+ durations | 15 / 30 / 60 min, 2× backoff, hard cap 60 min | CIS Benchmarks; NIST SP 800-53 Rev. 5 AC-7; PCI DSS v4.0 Req 8.3.4; NIST SP 800-63B-4 §3.2.2 |
| No permanent deactivation on failed logins | `IsDeactivated` stays `false` | NIST SP 800-63B-4 §3.2.2; OWASP Authentication Cheat Sheet |
| Tier decay window | 24 h clean | NIST SP 800-53 Rev. 5 AC-7 |
| Unlock paths | Auto-expiry, password reset, Manager early unlock | OWASP ASVS §2.2.1; Microsoft Entra Smart Lockout; PCI DSS v4.0 Req 8.3.4 |
| HTTP semantics | `429` + `Retry-After` + `AUTH_LOCKED_OUT` | RFC 6585 §4; RFC 9110 §10.2.3 |
| Logging | `authn_login_lock`, throttled `authn_login_persistent_retry`, no secrets | OWASP Logging Cheat Sheet; NIST SP 800-53 AU-2 / SI-4; OWASP ASVS V7 |
| Out-of-band alert email | once per tier trigger | OWASP Authentication Cheat Sheet; NIST SP 800-53 AC-7 / SI-4 |

---

## 3. Files Created & Modified

### 3.1 STARS (33 files, +6,402 / −589)

**Created**
- `backend/Modules/AuthenticationAndCredentials/LockoutSettings.cs`
- `backend/Modules/AuthenticationAndCredentials/ILoginLockoutCache.cs`
- `backend/Migrations/20261207090000_AddIncrementalLoginLockoutFields.cs` (+ `.Designer.cs`)
- `backend/Tests/AuthenticationAndCredentials/LockoutSettingsAndCacheTests.cs`
- `backend/Tests/AuthenticationAndCredentials/LockoutPerformanceTests.cs`
- `frontend/src/utils/loginLockout.ts`
- `frontend/src/test/IncrementalLoginLockout.test.tsx`
- `docs/reports/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_REPORT.md`, `docs/archived_implementation_plans/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_PLAN.md`

**Modified**
- Backend: `Models/User.cs`, `Models/ApiResponseDTO.cs`, `Models/DTOs/UserResponseDTO.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Modules/AuthenticationAndCredentials/AuthService.cs`, `Modules/Email/{EmailBackgroundQueue,EmailBackgroundWorker,EmailService,IEmailService}.cs`, `Modules/UserAccountManagement/{IUserService,UserService}.cs`, `Controllers/{AuthController,UserController}.cs`, `Program.cs`, `appsettings.json`
- Backend tests: `Tests/AuthenticationAndCredentials/AccountLockoutTests.cs` (rewritten for the 5-attempt tiered spec), `Tests/DatabaseStartupDdlTests.cs`
- Frontend: `Pages/login_page/login.tsx` (+ `login.css`), `Pages/account_locked/account_locked.tsx` (+ `account_locked.css`), `Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`, `components/ui/ActionsDropdown.tsx`, `components/ui/DataTable.tsx`

### 3.2 Capstone-Frontend-Integration (7 files, +684 / −57)

- Created: `src/hooks/useLockoutCountdown.ts`
- Modified: `src/utils/rateLimiter.ts`, `src/pages/LoginPage.tsx` (+ `.css`), `src/pages/LockedAccountPage.tsx` (+ `.css`), `tests/auth-routing-and-proxy.test.mjs`

---

## 4. Contract Changes

- `POST /api/Auth/login`: locked account → `429` + `Retry-After`, body `code: "AUTH_LOCKED_OUT"`, `retryAfterSeconds`, `lockoutEndUtc`, `lockoutTier`. Failed attempts 1–4 → `STARS_INVALID_CREDENTIALS` with `remainingAttempts`.
- `UserResponseDTO`: `lockoutEndUtc`, `lockoutTier`, `isTemporarilyLocked`.
- New `PATCH /api/User/{id}/unlock` (Manager only).
- `Users` table: `LockoutEndUtc`, `LockoutTier`, `LastFailedLoginAt` (EF migration plus idempotent startup DDL). All additions are nullable/defaulted and backward compatible.

---

## 5. Regression Results

| Suite | Baseline (`origin/main`) | Final |
| :--- | :---: | :---: |
| STARS backend (`dotnet test`, Release) | 1608 | **1675 / 1675 passed** (+67 new/rewritten) |
| STARS frontend (`vitest`) | 718 | **740 / 740 passed** (77 files) |
| Unified Portal (`npm test`) | 80 | **89 / 89 passed** |
| `dotnet ef migrations has-pending-model-changes` | — | no pending changes |
| STARS frontend build / Portal build | — | both succeed (existing chunk-size warning only) |

Results were recorded at the end of Step 6; the branch head has not changed since.

## 6. Edge-Case Matrix

| ID | Edge case | Result | Covered by |
| :--- | :--- | :---: | :--- |
| EC-01 | Attempts 1–4 → `STARS_INVALID_CREDENTIALS`, 4..1 remaining | Pass | `EdgeCaseLifecycle_Ec01ToEc08…`, `AccountLockoutTests` |
| EC-02 | 5th failure → 429, 900 s, tier 1, not deactivated | Pass | same |
| EC-03 | Attempt during lockout (even correct password) rejected from cache, no escalation | Pass | same |
| EC-04 | Tier 2 = 30 min | Pass | same |
| EC-05 | Tier 3 = 60 min | Pass | same |
| EC-06 | Tier 4+ capped at 60 min | Pass | same |
| EC-07 | Correct password after expiry resets state and cache | Pass | same |
| EC-08 | 24 h clean window decays tier | Pass | same |
| EC-09 | Password reset clears lockout | Pass | `AccountLockoutTests` |
| EC-10 | Manager early unlock clears login + MFA lockout, audit log | Pass | `AccountLockoutTests` |
| EC-11 | Cache consistent across Employee ID / Email / Username | Pass | `AccountLockoutTests`, cache tests |
| EC-12 | Manager temporary lockout (F-01); legacy row self-heal | Pass | `AccountLockoutTests` |
| EC-13 | Manual deactivation unchanged (DMS/FOMS sync, blocks login) | Pass | `Ec13_ManualManagerDeactivation…` |
| EC-14 | Portal never falls back to DMS/FOMS on `AUTH_LOCKED_OUT` | Pass | `tests/auth-routing-and-proxy.test.mjs` |
| EC-15 | Exactly 1 alert email per tier trigger, none for attempts 1–4 or blocked retries | Pass | `AccountLockoutTests` |
| EC-16 | `authn_login_lock` audit entry in the same atomic save | Pass | `AccountLockoutTests` |
| EC-17 | One `authn_login_persistent_retry` entry per window | Pass | `AccountLockoutTests` |

Observation (no change made): `DeactivateAsync` does not invalidate `ILoginLockoutCache`, so a user manually deactivated while temporarily locked sees the countdown until it expires (at most 60 min) and then the deactivated message. They cannot log in either way.

## 7. Performance (Release, in-memory DB, local machine, indicative)

| Path | Before | After |
| :--- | :--- | :--- |
| Blocked attempt on a locked account | DB read + tracked entity per attempt | **~2.4–2.9 µs** from cache (1,000 attempts in 2.4 ms); 0 DB queries, 0 PBKDF2 (proved by running on a disposed `DbContext`) |
| Same rejection via DB lookup | — | ~237 µs |
| Wrong-password attempt | — | ~102 ms (DB read + PBKDF2 + save) |
| Lockout trigger for a `STARS,DMS,FOMS` user | blocked up to **3,000 ms** on companion sync | **~109 ms**, 0 DMS/FOMS calls, even with companion mocks delayed 3 s |

CI asserts only a `< 1 ms` mean for the cached path and that the cache is faster than DB/PBKDF2 paths.

## 8. Rollback

Restore from `backup/main-before-incremental-login-lockout` in either repository. The migration only adds nullable/defaulted columns, so the schema change is safe to leave in place after a code rollback.
