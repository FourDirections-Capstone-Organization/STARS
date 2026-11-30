# Implementation Plan: Authentication & Login Performance Optimization (STARS Backend + Unified Login Frontend)

**Status:** PLANNED (Awaiting User Approval — No Source Code Modified Yet)  
**Target Defect:** Slow login experience (3–10+ seconds before entering the portal/dashboard), noticeably worse on older devices and client networks when logging in through the Unified Login Page (`Capstone-Frontend-Integration`)  
**Scope:** Full-Stack Login Optimization across two repositories:
1. **STARS Backend (`E:\Capstone Project\CAPSTONE-2\STARS\backend\**`)** — *STARS `frontend/**` is NOT modified.*
2. **Unified Login Frontend (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\src\**`)** — FE-1 through FE-4 approved for inclusion in this plan.

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-login-optimization` | `feature/login-performance-optimization` | `step-1-*` .. `step-5-*` |
| **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-login-optimization` | `feature/login-performance-optimization` | `step-1-fe-*`, `step-2-fe-*`, `step-3-fe-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any source code in either repository.
- **Strict Scope Boundaries:**
  - In **STARS**: Modify **only** `backend/**` (and docs/reports/tests). Do **not** modify `STARS/frontend/**`.
  - In **Capstone-Frontend-Integration**: Modify **only** the targeted login/pre-warm files (`src/utils/loadBalancer.ts`, `src/pages/LoginPage.tsx`, and `tests/**`).
- **Keep It Simple & Optimal:** Implement only minimal, straightforward, idiomatic improvements. Avoid new NuGet/NPM dependencies, overengineered caching layers, or spaghetti abstractions. Do **not** weaken PBKDF2 password hashing or any existing OWASP security controls (SEC-01 through SEC-21).
- **Backward Compatibility:** Preserve all existing API routes, request/response contracts (strictly additive DTO fields), SSO token handoff formats, deactivated/locked account guards, and service constructor/interface compatibility.
- **Git Branching Discipline (Both Repositories):**
  - **STARS:** Branch cleanly from `origin/refactoring/bug-fix`; create & push `backup/refactoring-bug-fix-before-login-optimization`; work on `feature/login-performance-optimization` with isolated `step-N-<short-name>` branches. **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification and receive explicit user approval.
  - **Capstone-Frontend-Integration:** Branch cleanly from `origin/main`; create & push `backup/main-before-login-optimization`; work on `feature/login-performance-optimization` with isolated `step-N-<short-name>` branches. **NEVER push directly to `origin/main`** until all phases pass verification and receive explicit user approval.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step in either repository, **STOP IMMEDIATELY**, leave the current diff intact, write a failure report detailing the root cause and logs, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** Once all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/login-performance-optimization.md` (in STARS).
  2. Create a comprehensive report in **STARS** at `docs/reports/LOGIN_PERFORMANCE_OPTIMIZATION_REPORT.md` covering both STARS backend and `Capstone-Frontend-Integration` changes, all created/modified files, regression test results, security audit results (21/21 domains), and before vs. after performance benchmark metrics.
  3. Create a dedicated report in **Capstone-Frontend-Integration** at `docs/reports/UNIFIED_LOGIN_OPTIMIZATION_REPORT.md` documenting all frontend files modified/created, FE-1 through FE-4 fixes, test & build verification results, and before vs. after end-to-end login timing improvements.

---

## 2. Root Cause Analysis (End-to-End Login Flow)

Tracing a user login from the Unified Login Page (`Capstone-Frontend-Integration/src/pages/LoginPage.tsx`) through the Vercel rewrite proxy (`vercel.json`) to the STARS ASP.NET Core 9 backend (`AuthController.cs`, `AuthService.cs`, `SessionTimeoutMiddleware.cs`, `Program.cs`), Azure PostgreSQL, and companion backends (DMS Japan East / FOMS East Asia) revealed **nine compounding bottlenecks** (5 backend + 4 frontend).

```mermaid
flowchart TD
    MOUNT["FE-3 & FE-4 (LoginPage.tsx + loadBalancer.ts)<br/>3 simultaneous prewarm fetches on mount;<br/>pings direct Azure /api/health instead of proxy /api/stars/api/health/live"]
    PROXY["Vercel Proxy Rewrite (/api/stars/*)<br/>All clients share proxy RemoteIpAddress"]
    RL["BE-5 (Program.cs)<br/>RateLimiter keys on RemoteIpAddress BEFORE X-Forwarded-For<br/>All proxied users collide in 1 shared 30 req/min bucket (QueueLimit=10)"]
    LOGIN["POST /api/Auth/login (AuthService.LoginAsync)"]
    Q1["BE-2 (AuthService.cs)<br/>2 unused LEFT JOINs (Department, JobPosition)<br/>+ 4-way OR with LOWER() & no functional PG indexes (Seq Scan)"]
    W1["BE-3 (AuthService.cs + AuditLogService.cs)<br/>2–3 sequential SaveChangesAsync() round-trips to Azure PostgreSQL"]
    DTO["BE-1 (AuthResponseDTO.cs) + FE-2 (LoginPage.tsx)<br/>DTO omits FirstName/LastName/ContactNumber -> triggers 1–3 sequential HTTP calls<br/>(/api/Auth/me -> /api/User/employee-number -> /api/Auth/onboarding-status)"]
    MW["BE-4 (SessionTimeoutMiddleware.cs)<br/>Tracked full-entity Users.FindAsync() on every authenticated call"]
    COMP["FE-1 (LoginPage.tsx — CRITICAL for Multi-System Users & 0000)<br/>Sequential blocking DMS login/SSO (Japan East) THEN FOMS login/SSO (East Asia)<br/>with zero per-request timeout (+2–15+ sec)"]
    DONE["User finally enters /portal or dashboard (3–15+ seconds later)"]

    MOUNT --> PROXY --> RL --> LOGIN --> Q1 --> W1 --> DTO --> MW --> COMP --> DONE
```

### 2.1 STARS Backend Bottlenecks (`BE-1` – `BE-5`)

| # | Root Cause | Exact Location | Impact on Login Latency |
| :-: | :--- | :--- | :--- |
| **BE-1** | **Missing profile fields in `AuthResponseDTO` trigger a 1–3 sequential HTTP waterfall** | `backend/Models/DTOs/AuthResponseDTO.cs` & `AuthService.cs` (L108–124) | **Highest Backend Impact (~1–4+ sec saved):** `LoginPage.tsx` checks `if ((!contact \|\| !firstName \|\| !lastName) && authToken)`. Omitting `FirstName`, `MiddleName`, `LastName`, `Suffix`, and `ContactNumber` forces **100% of logins** to run 1–3 extra sequential HTTP calls. |
| **BE-2** | **Unused SQL `LEFT JOIN`s + Non-SARGable `LOWER()` 4-way `OR` scan** | `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L385–387, L714–729) & `DatabaseStartupDdl.cs` | **Medium-High Impact (~100–400 ms):** Unused `.Include(Department)` / `.Include(JobPosition)` joins + sequential scan because `LOWER(...)` cannot use standard case-sensitive B-tree indexes. |
| **BE-3** | **Multiple sequential `SaveChangesAsync()` round-trips during login** | `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L82–106, L738–752) & `AuditLogService.cs` | **Medium Impact (~150–400 ms on Azure PostgreSQL):** Up to 3 separate DB commit round-trips (rehash + refresh token/activity + audit log) instead of 1 atomic transaction. |
| **BE-4** | **Full-entity tracked `Users.FindAsync()` in `SessionTimeoutMiddleware`** | `backend/Middleware/SessionTimeoutMiddleware.cs` (L50–100) | **Low-Medium Impact (~30–100 ms per post-login request):** Loads all columns with change tracking even when `LastActivityAt` was updated < 1 minute ago. |
| **BE-5** | **Rate Limiter resolves `RemoteIpAddress` before `X-Forwarded-For`** | `backend/Program.cs` (L260–288) | **Critical Under Multi-Device Presentations (3–10+ sec stalls / 429s):** All users behind Vercel/Azure reverse proxy collide in one shared 30 req/min bucket (`QueueLimit = 10`). |

### 2.2 Unified Login Frontend Bottlenecks (`Capstone-Frontend-Integration`: `FE-1` – `FE-4`)

| # | Root Cause | Exact Location | Impact on Login Latency |
| :-: | :--- | :--- | :--- |
| **FE-1** | **Sequential blocking companion logins to DMS (Japan East) & FOMS (East Asia) with no timeout** | `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L324–438) | **Highest Frontend Impact (~2–15+ sec saved for multi-system & `0000`):** DMS login (+ fallback SSO) runs first, then FOMS login (+ fallback SSO) runs sequentially with no timeout before navigating to `/portal`. Running DMS & FOMS **in parallel** via `Promise.allSettled` with a bounded timeout (e.g., 4,000 ms) cuts worst-case wait dramatically and prevents a slow companion backend from stalling login. |
| **FE-2** | **Unnecessary 3-step profile fallback waterfall when `contactNumber` is empty** | `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L224–300) | **High Impact (~500 ms–2+ sec saved for users without a phone number):** Even after `BE-1`, users with `null`/empty `contactNumber` still trigger 3 sequential fallback requests even though `contactNumber` is only needed during onboarding (`isPasswordChanged === false`). Gate fallback to `isPasswordChanged === false` only and cap at a single `/api/Auth/me` call. |
| **FE-3** | **Pre-warm targets direct Azure `/api/health` instead of proxy `/api/stars/api/health/live`** | `Capstone-Frontend-Integration/src/utils/loadBalancer.ts` (L32–75) | **Medium Impact (~200–600 ms on older devices):** The pre-warmed direct TLS socket is unused by `/api/stars/api/Auth/login`, and `/api/health` hits the DB-backed readiness check instead of zero-DB `/api/health/live`. |
| **FE-4** | **3 simultaneous cross-origin pre-warm fetches on mount** | `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L78–82) | **Low-Medium Impact on Older Devices:** Competes for limited per-device connection pools during page load. Pre-warm `stars` immediately via `/api/stars/api/health/live`, and defer `dms`/`foms` pre-warm by `1500 ms` (with cleanup on unmount). |

---

## 3. Target End-to-End Architecture (After Optimization)

```mermaid
flowchart LR
    MOUNT["Login Page Mount<br/>Immediate prewarm: /api/stars/api/health/live<br/>Deferred (1.5s): dms & foms"]
    REQ["Single STARS Call<br/>POST /api/stars/api/Auth/login"]
    BE["STARS Backend<br/>Per-Client-IP RateLimit + Indexed Lookup (0 JOINs)<br/>+ Single Atomic SaveChangesAsync()<br/>+ Enriched AuthResponseDTO"]
    DECIDE{"Multi-System User?<br/>(DMS / FOMS)"}
    FAST["Single-System User<br/>0 extra calls -> Immediate Redirect!"]
    PAR["Parallel Companion Auth<br/>Promise.allSettled([DMS, FOMS])<br/>with 4s bounded timeout"]
    PORTAL["Enter /portal or Dashboard<br/>(Sub-second for STARS; 2–4x faster for Multi-System)"]

    MOUNT --> REQ --> BE --> DECIDE
    DECIDE -- "No (STARS only)" --> FAST --> PORTAL
    DECIDE -- "Yes" --> PAR --> PORTAL
```

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Branch Setup & Baseline Capture (Both Repos)
- [x] **Step 1: Create Backup Points, Feature Branches & Record Pre-Optimization Baselines**
  - **Actions (STARS):**
    1. Fetch `origin` and verify clean base on `origin/refactoring/bug-fix`.
    2. Create backup branch `backup/refactoring-bug-fix-before-login-optimization` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/login-performance-optimization` from `origin/refactoring/bug-fix`.
    4. Record baseline metrics: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, `npm --prefix frontend test`, and baseline login latency.
  - **Actions (Capstone-Frontend-Integration):**
    1. Fetch `origin` and verify clean base on `origin/main`.
    2. Create backup branch `backup/main-before-login-optimization` from `origin/main`.
    3. Create and checkout feature branch `feature/login-performance-optimization` from `origin/main`.
    4. Record baseline test & build status: `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` and `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build`.

---

### Phase 2: STARS Backend Optimization Refactoring (One Branch Per Step)
- [x] **Step 2: Enrich `AuthResponseDTO` with Profile Fields to Eliminate Unified Login Waterfall (BE-1)**
  - **Repo / Branch:** STARS / `step-1-auth-dto-profile-fields` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`
    - `[NEW] backend/Tests/AuthenticationAndCredentials/LoginPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Add additive properties to `AuthResponseDTO`: `FirstName`, `MiddleName`, `LastName`, `Suffix`, and `ContactNumber`.
    2. Populate all 5 fields from the already-loaded `User` entity in `AuthService.LoginAsync` and `AuthService.RefreshTokenAsync` (0 extra DB queries).
  - **Verification:**
    - Add unit tests confirming `LoginAsync` and `RefreshTokenAsync` return `FirstName`, `MiddleName`, `LastName`, `Suffix`, and `ContactNumber`.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-1-auth-dto-profile-fields` into `feature/login-performance-optimization`.

- [x] **Step 3: Optimize User Lookup Queries & Add Functional PostgreSQL Auth Indexes (BE-2)**
  - **Repo / Branch:** STARS / `step-2-auth-query-and-indexes` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs`
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/LoginPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Remove unused `.Include(u => u.Department)` and `.Include(u => u.JobPosition)` from `FindUserByIdentifier` and unused `.Include(u => u.Department)` from `RefreshTokenAsync`.
    2. Split `FindUserByIdentifier` cleanly by `normalizedIdentifier.Contains('@')` (email lookup vs. employeeNumber/username lookup).
    3. Add idempotent PostgreSQL expression/partial indexes in `DatabaseStartupDdl.cs`:
       - `IX_Users_Lower_EmployeeNumber` on `LOWER("EmployeeNumber")`
       - `IX_Users_Lower_Email` on `LOWER("Email")`
       - `IX_Users_Lower_Username` on `LOWER("Username") WHERE "Username" IS NOT NULL`
       - `IX_Users_RefreshToken` on `"RefreshToken" WHERE "RefreshToken" IS NOT NULL`
  - **Verification:**
    - Add unit tests verifying case-insensitive login by `EmployeeNumber`, `Email` (with auto-corrected domain), and `Username`, plus `DatabaseStartupDdl.StartupDdlSql` index checks.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-2-auth-query-and-indexes` into `feature/login-performance-optimization`.

- [x] **Step 4: Consolidate Login DB Writes into a Single Atomic `SaveChangesAsync()` (BE-3)**
  - **Repo / Branch:** STARS / `step-3-login-single-save-transaction` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/TaskManagement/IAuditLogService.cs`
    - `[MODIFY] backend/Modules/TaskManagement/AuditLogService.cs`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/LoginPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Add `StageLog(...)` on `IAuditLogService` / `AuditLogService` that builds and adds the sanitized `AuditLog` entity to `_db.AuditLogs` without calling `SaveChangesAsync()` (keeping `LogAsync` 100% unchanged for all other callers).
    2. Add optional `bool deferSave = false` to private `VerifyPasswordAndRehashIfNeeded(...)` so password rehash is persisted in the single login `SaveChangesAsync()`.
    3. In `AuthService.LoginAsync`, call `_auditLogService.StageLog(...)` right before the single `await _db.SaveChangesAsync()`, persisting `RefreshToken`, `RefreshTokenExpiry`, `LastActivityAt`, optional rehash, and login `AuditLog` in **1 atomic DB round-trip**.
  - **Verification:**
    - Add unit tests verifying single-save atomic persistence of refresh token (SHA-256 hashed per SEC-06), `LastActivityAt`, and login `AuditLog`.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-3-login-single-save-transaction` into `feature/login-performance-optimization`.

- [x] **Step 5: Optimize `SessionTimeoutMiddleware` Read Path & Fix Rate Limiter Proxy IP Keying (BE-4 & BE-5)**
  - **Repo / Branch:** STARS / `step-4-session-middleware-and-ratelimit-ip` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`
    - `[MODIFY] backend/Program.cs`
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/LoginPerformanceOptimizationTests.cs`
  - **Implementation Details:**
    1. Replace unconditional tracked `db.Users.FindAsync(userId)` on the hot path in `SessionTimeoutMiddleware` with a lightweight `.AsNoTracking().Select(u => new { u.IsActive, u.IsDeactivated, u.LastActivityAt })` projection; only load/save when `LastActivityAt` is expired or `>= 1 minute` old. Preserve 100% of SEC-08 checks (`SESSION_TERMINATED`, `SESSION_TIMEOUT`, 401 on deactivated/inactive).
    2. Extract `ResolveClientIp(HttpContext)` in `Program.cs` reading the first IP from `X-Forwarded-For` before falling back to `Connection.RemoteIpAddress?.ToString() ?? "anonymous"`, and use it in both `GlobalLimiter` and `AuthRateLimit`.
  - **Verification:**
    - Verify all existing `SessionRevocationSecurityTests` pass unchanged, plus add tests for hot-path active session (0 DB writes) and SEC-08 compliance.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-4-session-middleware-and-ratelimit-ip` into `feature/login-performance-optimization`.

---

### Phase 3: Unified Login Frontend Optimization (`Capstone-Frontend-Integration`, One Branch Per Step)
- [x] **Step 6: Optimize Pre-Warm Routing & Defer Companion Pre-Warm on Mount (FE-3 & FE-4)**
  - **Repo / Branch:** Capstone-Frontend-Integration / `step-1-fe-prewarm-proxy-and-defer` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\src\utils\loadBalancer.ts`
    - `[MODIFY] E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\src\pages\LoginPage.tsx`
    - `[MODIFY] E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\tests\auth-routing-and-proxy.test.mjs`
  - **Implementation Details:**
    1. Update `prewarmBackend('stars')` in `loadBalancer.ts` to target the same-origin proxy zero-DB liveness probe (`/api/stars/api/health/live` in browser, falling back to `${targetUrl}/api/health/live`) so the browser warms the exact route and TLS/HTTP2 socket used by `POST /api/stars/api/Auth/login`. Keep `dms` and `foms` pre-warming via their proxy `/api/{key}/api/health` (or non-blocking fallback) without breaking existing behavior.
    2. In `LoginPage.tsx`, pre-warm `stars` immediately on mount, and defer `prewarmBackend('dms')` and `prewarmBackend('foms')` by `1500 ms` inside a `setTimeout` (with `clearTimeout` cleanup on unmount) to avoid saturating older devices' connection pools on page load.
  - **Verification:**
    - Add unit assertions in `tests/auth-routing-and-proxy.test.mjs` verifying `prewarmBackend` route selection and deferred companion pre-warm.
    - Run `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (0 failures) and `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 errors).
    - Commit and merge `step-1-fe-prewarm-proxy-and-defer` into `feature/login-performance-optimization`.

- [x] **Step 7: Parallel Bounded Companion Auth & Onboarding-Only Profile Fallback (FE-1 & FE-2)**
  - **Repo / Branch:** Capstone-Frontend-Integration / `step-2-fe-parallel-companion-and-profile-probe` (from `feature/login-performance-optimization`)
  - **Target Files:**
    - `[MODIFY] E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\src\pages\LoginPage.tsx`
    - `[MODIFY] E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration\tests\auth-routing-and-proxy.test.mjs`
  - **Implementation Details:**
    1. **FE-2 (Eliminate Redundant Profile Fallback Waterfall):**
       - Only probe `/api/Auth/me` if `isPasswordChanged === false` (onboarding actually requires `contactNumber`/name fields) **AND** `(!contact || !firstName || !lastName)` is still true after `POST /api/Auth/login`.
       - Remove the redundant 2nd (`/api/User/employee-number/{id}`) and 3rd (`/api/Auth/onboarding-status/{id}`) sequential fallback calls on the login hot path.
    2. **FE-1 (Parallel Companion Auth with Bounded Timeout):**
       - Extract two clean, straightforward helper functions (`authenticateCompanionDms` and `authenticateCompanionFoms`), each using a per-request timeout (4,000 ms via linked `AbortController` + `setTimeout`, respecting the parent `abortController.signal` on re-submit/cancel).
       - When `allowedList` includes `DMS` and/or `FOMS`, execute the authorized companion auth calls **concurrently** via `Promise.allSettled(...)` instead of sequentially awaiting DMS then FOMS.
       - Preserve all existing security guards (deactivated/locked STARS terminal account check, fallback DMS/FOMS legacy login when STARS fails for non-terminal reasons, superadmin `0000` handling, single-system immediate redirect vs. multi-system `/portal`).
  - **Verification:**
    - Add tests in `tests/auth-routing-and-proxy.test.mjs` verifying:
      - `LoginPage.tsx` uses `Promise.allSettled` with bounded timeout for DMS/FOMS companion auth.
      - Profile fallback probe is gated to onboarding (`isPasswordChanged === false`) and does not fire redundant `/api/User/employee-number` or `/api/Auth/onboarding-status` calls during standard login.
      - Terminal deactivated/locked STARS guard remains intact.
    - Run `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (0 failures) and `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 errors).
    - Commit and merge `step-2-fe-parallel-companion-and-profile-probe` into `feature/login-performance-optimization`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification (Both Repos)
- [x] **Step 8: Full Regression Test Suites (STARS Backend + STARS Frontend + Unified Login Frontend)**
  - **Repo / Branch:** STARS (`step-5-regression-and-verification`) & Capstone-Frontend-Integration (`step-3-fe-regression-and-verification`)
  - **Actions:**
    1. Run STARS backend suite: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (Target: 100% pass, 0 failures) & `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
    2. Run STARS frontend suite: `npm --prefix frontend test` (Target: 100% pass, 0 failures — confirming zero regressions).
    3. Run `Capstone-Frontend-Integration` suite & production build: `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (100% pass) & `npm --prefix "E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 errors).

- [x] **Step 9: Security Audit Verification (`scripts/generate-security-audit-pdf.mjs`)**
  - **Actions:**
    1. Execute `node scripts/generate-security-audit-pdf.mjs` in STARS.
    2. Verify all **21/21 security domains** remain `COMPLIANT / VERIFIED` with **0 vulnerabilities** (confirming SEC-06 token hashing, SEC-08 session revocation, SEC-09 anti-enumeration, SEC-17 password revocation, and rate limiting remain intact).

- [x] **Step 10: Performance Benchmarks & Before-vs-After Login Speed Verification (`scripts/perf-test-runner.mjs`)**
  - **Actions:**
    1. Execute `node scripts/perf-test-runner.mjs` in STARS and compare against `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Test_Report.pdf`.
    2. Execute a targeted before-vs-after login latency benchmark comparing:
       - Legacy STARS login waterfall (`POST /api/auth/login` + `GET /api/auth/me` + `GET /api/User/employee-number/{id}`) vs. single-request optimized `POST /api/auth/login` (with enriched `AuthResponseDTO`, 0 JOINs, 1 `SaveChangesAsync()`).
       - Sequential vs. parallel bounded companion auth timing for multi-system accounts.
    3. **Verification Success Criterion:** Login latency and total HTTP/DB round-trips are demonstrably faster and more optimal than baseline, with 0 regressions across all benchmarked endpoints and 0 HTTP 500 errors.
  - Merge verification step branches into `feature/login-performance-optimization` in both repositories.

---

### Phase 5: Plan Archival, Comprehensive Reports & Gated Production Pushes (Both Repos)
- [x] **Step 11: Archive Plan & Generate Comprehensive Reports**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan.
    2. Archive this plan to `docs/archive/plans/login-performance-optimization.md` (in STARS).
    3. Create comprehensive STARS report at `docs/reports/LOGIN_PERFORMANCE_OPTIMIZATION_REPORT.md` documenting:
       - Executive summary & full-stack root cause analysis (STARS Backend + `Capstone-Frontend-Integration`).
       - Complete list of all created and modified files across both repositories.
       - Backend, STARS frontend, and Unified Login frontend regression test results.
       - Security audit verification results (21/21 domains).
       - Before vs. after performance benchmark & end-to-end login latency comparison.
    4. Create comprehensive Unified Login report in `Capstone-Frontend-Integration` at `docs/reports/UNIFIED_LOGIN_OPTIMIZATION_REPORT.md` documenting:
       - Executive summary & FE-1 through FE-4 root causes and fixes.
       - Complete list of created/modified files in `Capstone-Frontend-Integration`.
       - Unit test & TypeScript/Vite build verification results.
       - Before vs. after end-to-end login latency and network waterfall comparison.

- [ ] **Step 12: Gated Production Pushes & Backup Verification (Both Repos)**
  - **Actions (ONLY after all verifications succeed and user gives explicit confirmation):**
    1. **STARS (`origin/refactoring/bug-fix`):**
       - Confirm `backup/refactoring-bug-fix-before-login-optimization` exists and is pushed to `origin`.
       - Merge `feature/login-performance-optimization` into `refactoring/bug-fix`.
       - Push `refactoring/bug-fix` to `origin/refactoring/bug-fix` and push `feature/login-performance-optimization` to `origin`.
    2. **Capstone-Frontend-Integration (`origin/main`):**
       - Confirm `backup/main-before-login-optimization` exists and is pushed to `origin`.
       - Merge `feature/login-performance-optimization` into `main`.
       - Push `main` to `origin/main` and push `feature/login-performance-optimization` to `origin`.
