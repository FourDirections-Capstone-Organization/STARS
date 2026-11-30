# Implementation Plan: Concurrent Multi-Device Session Security & Auth Performance Optimization (Option A — Backend + Aligned Frontend)

**Status:** PLANNED (Awaiting Final User Approval — No Source Code Modified Yet)  
**Selected Architecture:** **Option A — Strict Single-Active-Session Binding ("Latest Login Wins")** with `ActiveSessionId`, JWT `sid` Claim, `IMemoryCache` Session Fast-Path, and Aligned Frontend Interceptor/Heartbeat Optimizations  
**Scope:**
1. **STARS Backend (`backend/**`, `backend/Tests/**`)** — Core Option A security enforcement, `IMemoryCache` session validation fast-path, lightweight `/api/Auth/ping` heartbeat endpoint, and `AsNoTracking` `GetCurrentUserAsync`.
2. **STARS Frontend (`frontend/src/main.tsx`, `frontend/src/components/Auth/useSessionTimeout.ts`, `frontend/src/test/ConcurrentSessionHandling.test.tsx`)** — **ONLY** the 3 recommended optimizations directly aligned with Backend Option A (`FE-OBS-1`, `FE-OBS-2`, `FE-OBS-3`). `FE-OBS-4` (`authRedirect.ts`) is explicitly **deferred** as out of scope.

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-concurrent-session-security` | `feature/concurrent-session-security-optimization` | `step-1-*` .. `step-6-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any source code.
- **Keep It Straightforward & Optimal:** Implement only the necessary, minimal changes required for Option A and its 3 aligned frontend optimizations. Avoid new NuGet/NPM dependencies, overengineered abstractions, or touching unrelated SSO portal navigation (`authRedirect.ts`).
- **Preserve All Existing Security Controls (`SEC-01` – `SEC-21`):** Maintain SHA-256 refresh token hashing (`SEC-06`), logout session non-resuscitation (`SEC-08`), anti-enumeration (`SEC-09`), password change/reset/onboarding revocation (`SEC-17`), and deactivation revocation (`SEC-20`).
- **Backward Compatibility:** Keep all existing API routes, DTO contracts, and unit tests passing (including legacy test tokens without a `sid` claim).
- **Git Branching Discipline:**
  - Always branch cleanly from `origin/refactoring/bug-fix`.
  - Create and push backup branch `backup/refactoring-bug-fix-before-concurrent-session-security` before any code edits.
  - Work on `feature/concurrent-session-security-optimization` using one isolated step branch per step (`step-N-<short-name>`), merging each step back into the feature branch only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification and receive explicit user approval.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, keep the current diff intact, write a concise failure report with error logs and root cause, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** Once all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/concurrent-session-security-optimization.md`.
  2. Create a comprehensive report at `docs/reports/CONCURRENT_SESSION_SECURITY_OPTIMIZATION_REPORT.md` listing all created/modified files (backend + frontend), regression test results, security audit results (21/21 domains), and before-vs-after login & auth middleware performance benchmarks.
  3. Push to `origin/refactoring/bug-fix` with verified backup point `backup/refactoring-bug-fix-before-concurrent-session-security` upon user approval.

---

## 2. Root Cause Investigation: What Currently Happens on PC + Mobile Login?

Tracing the full authentication and authorization pipeline across `AuthController.cs`, `AuthService.cs`, `SessionTimeoutMiddleware.cs`, `User.cs`, `UserService.cs`, and the frontend interceptors (`frontend/src/main.tsx`, `useSessionTimeout.ts`) shows that **concurrent multi-device session handling is not implemented**. All session state lives in three single-slot columns on `Users` (`RefreshToken`, `RefreshTokenExpiry`, `LastActivityAt`), and issued JWT access tokens contain **no session identifier (`sid`)**.

```mermaid
sequenceDiagram
    participant PC as PC Browser
    participant Mob as Mobile Browser
    participant API as STARS Backend (AuthService + SessionTimeoutMiddleware)
    participant DB as PostgreSQL (Users Table)

    PC->>API: POST /api/Auth/login
    API->>DB: RefreshToken = SHA256(RT_PC), LastActivityAt = T0
    API-->>PC: JWT_PC (15m, NO sid claim) + RT_PC

    Mob->>API: POST /api/Auth/login (Same Credentials)
    API->>DB: OVERWRITES RefreshToken = SHA256(RT_Mob), LastActivityAt = T1
    API-->>Mob: JWT_Mob (15m, NO sid claim) + RT_Mob

    Note over PC,API: DEFECT 1: 0–15 min "Zombie" Concurrent Session
    PC->>API: GET /api/tasks (Bearer JWT_PC)
    API->>DB: Checks IsActive, IsDeactivated, LastActivityAt (T1 = fresh!)
    API-->>PC: 200 OK (Backend CANNOT distinguish JWT_PC from JWT_Mob!)

    Note over PC,API: DEFECT 2: Silent Refresh Token Clobbering
    PC->>API: POST /api/Auth/refresh-token (RT_PC) [5-min heartbeat]
    API->>DB: SHA256(RT_PC) != SHA256(RT_Mob)
    API-->>PC: 401 Invalid refresh token (Heartbeat silently ignores)

    Note over PC,API: DEFECT 3: Sudden Kick at Minute 15 (or on Mobile Logout)
    PC->>API: GET /api/tasks (Expired JWT_PC) -> 401 -> retry refresh (RT_PC) -> 401
    API-->>PC: PC localStorage.clear() -> Abrupt kick to Central Login
```

### Summary of Root Causes & Security/Performance Gaps

| # | Defect / Gap | Exact Location | Security & UX Impact |
| :-: | :--- | :--- | :--- |
| **CS-1** | **JWT Access Tokens Lack a Session ID (`sid`) Claim** | `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`GenerateJwtToken`, L491–518) | Backend cannot distinguish *which* login session issued a JWT. After a second device logs in, the old device's JWT remains fully authorized for up to **15 minutes** (zombie session window). |
| **CS-2** | **Single-Slot `Users.RefreshToken` Silent Clobbering** | `backend/Models/User.cs` (L92–96) & `AuthService.cs` (L89–94) | Logging in on Mobile silently destroys PC's `RefreshToken`. PC's 5-minute refresh heartbeat fails silently, and at minute 15 PC is abruptly wiped and kicked out with no indication that another device signed in. |
| **CS-3** | **Shared `LastActivityAt` Cross-Device Contamination** | `backend/Middleware/SessionTimeoutMiddleware.cs` (L50–115) & `AuthService.cs` (`LogoutAsync`, L349–365) | Logging out on Mobile clears `LastActivityAt = null`, unexpectedly killing PC's session; conversely, Mobile activity keeps `LastActivityAt` fresh, preventing backend inactivity timeout on an unattended PC. |
| **CS-4** | **No Concurrent Login Security Audit Trail** | `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L98–105) | `AuditLog` logs a generic `"User X logged in"` without detecting or recording whether an active session was superseded. |
| **CS-5** | **Per-Request PostgreSQL Query in `SessionTimeoutMiddleware` & Heavy 60s `GET /api/Auth/me` Heartbeat** | `backend/Middleware/SessionTimeoutMiddleware.cs` (L50–115), `AuthService.cs` (`GetCurrentUserAsync`, L399–445), & `frontend/src/components/Auth/useSessionTimeout.ts` (L53–57) | **Performance Bottleneck:** Every authenticated API call queries PostgreSQL `Users`, every 1 minute does a tracked `FindAsync` + `SaveChangesAsync`, and the frontend's 60-second heartbeat calls `GET /api/Auth/me` (2 SQL `LEFT JOIN`s + full `UserResponseDTO` payload) solely to refresh `LastActivityAt`. |

---

## 3. Target Architecture: Option A (Strict Single-Active-Session + Aligned Frontend)

```mermaid
flowchart LR
    LOGIN["POST /api/Auth/login (Mobile)"]
    AUTH["AuthService.LoginAsync<br/>1 Indexed Lookup + 1 Atomic SaveChangesAsync()<br/>Rotates ActiveSessionId + Hashed RefreshToken<br/>Stages AuditLog (notes prior session superseded)<br/>Warms IMemoryCache (auth:session:{userId})"]
    JWT["JWT with 'sid' = ActiveSessionId"]
    MW["SessionTimeoutMiddleware<br/>1. Fast IMemoryCache hit (0 DB queries!)<br/>2. Validates IsActive, !IsDeactivated, LastActivityAt<br/>3. Validates JWT 'sid' == ActiveSessionId"]
    OK["Mobile Request -> 200 OK<br/>(Sub-ms cache validation; 60s ping uses /api/Auth/ping)"]
    EVICT["PC Request or 60s Ping (old 'sid') -> Instant 401<br/>code: SESSION_SUPERSEDED"]
    FE["PC Frontend (main.tsx + useSessionTimeout.ts)<br/>Short-circuits 401 (0 wasted /refresh-token calls)<br/>Clears localStorage -> Redirects with reason=session_superseded"]

    LOGIN --> AUTH --> JWT --> MW
    MW -- "sid matches" --> OK
    MW -- "sid mismatch" --> EVICT --> FE
```

### 3.1 Backend Optimizations (Option A)
1. **Single-Active-Session Binding (`ActiveSessionId` + JWT `sid`):**
   - Add 1 nullable `uuid` column `ActiveSessionId` to `Users` (via idempotent `DatabaseStartupDdl.cs`) — **0 new tables, 0 JOINs, 0 extra login queries**.
   - Embed `sid` (`JwtRegisteredClaimNames.Sid`) in `GenerateJwtToken`.
   - On `LoginAsync`: rotate `ActiveSessionId = Guid.NewGuid()`, detect if a prior active session existed and note it in the staged `AuditLog`, persist everything in the **same 1 atomic `SaveChangesAsync()`**, and pre-warm `ISessionStateCache`.
   - On `LogoutAsync`, `ChangePasswordAsync`, `ResetPasswordAsync`, `CompleteOnboardingAsync`, and `UserService.DeactivateAsync`: clear `ActiveSessionId = null` alongside `RefreshToken = null` / `LastActivityAt = null` and invalidate `ISessionStateCache`.
2. **In-Memory Session State Cache (`ISessionStateCache` backed by `IMemoryCache`):**
   - Stores a lightweight immutable record `(bool IsActive, bool IsDeactivated, Guid? ActiveSessionId, DateTime? LastActivityAt)` per `userId` with a 60-second TTL, immediately updated/invalidated on all session lifecycle mutations.
   - Eliminates **~95%+ of per-request PostgreSQL `Users` queries** in `SessionTimeoutMiddleware` while providing **instant `401 SESSION_SUPERSEDED`** eviction.
3. **Zero-DB-Body Heartbeat Endpoint (`GET /api/Auth/ping`) & No-Tracking `GetCurrentUserAsync`:**
   - Add `[Authorize] [HttpGet("ping")]` in `AuthController` returning `204 No Content` (`SessionTimeoutMiddleware` validates `sid` via `IMemoryCache` and throttles `LastActivityAt` updates — zero joins, zero JSON body).
   - Add `.AsNoTracking()` to `AuthService.GetCurrentUserAsync` for any remaining `GET /api/Auth/me` callers.

### 3.2 Aligned Frontend Optimizations (Included vs. Deferred)

| # | Frontend File | Decision | Optimization & Alignment with Option A |
| :-: | :--- | :---: | :--- |
| **FE-OBS-1** | `frontend/src/main.tsx` (L48–73) | **INCLUDE** | Short-circuit Axios 401 interceptor immediately on `code === 'SESSION_SUPERSEDED'` or `code === 'SESSION_TERMINATED'` — eliminates the guaranteed-to-fail `POST /api/Auth/refresh-token` round-trip, clears `localStorage`, and redirects with `reason=session_superseded` (or `session_terminated`). |
| **FE-OBS-2** | `frontend/src/components/Auth/useSessionTimeout.ts` (L53–57) | **INCLUDE** | Switch 60-second `pingBackend()` from heavy `GET /api/Auth/me` (2 SQL joins + full profile JSON) to zero-payload `GET /api/Auth/ping` (`204 No Content`), and trigger immediate logout redirect if `pingBackend()` receives `401` with `SESSION_SUPERSEDED` or `SESSION_TERMINATED`. |
| **FE-OBS-3** | `frontend/src/components/Auth/useSessionTimeout.ts` (L32–48) | **INCLUDE** | In 5-minute heartbeat `refreshToken()`, if `POST /api/Auth/refresh-token` returns `401`, stop swallowing the error silently — clear `localStorage` and redirect to Central Login (`reason=session_superseded` / `session_expired`). |
| **FE-OBS-4** | `frontend/src/components/Auth/authRedirect.ts` (L164–228) | **DEFER (Out of Scope)** | Multi-system `/portal` logout handoff is unrelated to Option A concurrent-session enforcement and interacts with `Capstone-Frontend-Integration` portal flows; deferred to keep this change focused and regression-free. |

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Feature Branch & Baseline Capture
- [x] **Step 1: Create Backup Branch, Feature Branch & Record Pre-Optimization Baselines**
  - **Actions:**
    1. Fetch `origin` and verify clean base on `origin/refactoring/bug-fix`.
    2. Create and push backup branch `backup/refactoring-bug-fix-before-concurrent-session-security` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/concurrent-session-security-optimization` from `origin/refactoring/bug-fix`.
    4. Record baseline metrics:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - Baseline login & authenticated-request latency reference vs. `docs/STARS_Performance_*_Report.pdf`.

---

### Phase 2: Backend Option A Implementation (One Branch Per Step)
- [x] **Step 2: Add `ActiveSessionId` Schema Column, `ISessionStateCache`, and Lightweight `/api/Auth/ping` Endpoint**
  - **Branch:** `step-1-session-id-cache-and-ping` (from `feature/concurrent-session-security-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Models/User.cs` — Add `public Guid? ActiveSessionId { get; set; }`.
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Add idempotent `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "ActiveSessionId" uuid NULL;`.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/ISessionStateCache.cs` — Define `SessionCacheEntry` record, `ISessionStateCache`, and `MemorySessionStateCache` (60s TTL wrapper over `IMemoryCache` with `Get`, `Set`, `Invalidate`).
    - `[MODIFY] backend/Program.cs` — Register `builder.Services.AddSingleton<ISessionStateCache, MemorySessionStateCache>();`.
    - `[MODIFY] backend/Controllers/AuthController.cs` — Add `[Authorize] [HttpGet("ping")] public IActionResult Ping() => NoContent();`.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/ConcurrentSessionSecurityTests.cs` — Unit tests for `ActiveSessionId` DDL presence and `MemorySessionStateCache` set/get/invalidate.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-1-session-id-cache-and-ping` into `feature/concurrent-session-security-optimization`.

- [x] **Step 3: Enforce Single-Active-Session Rotation, Audit Logging & Cache Sync in `AuthService` and `UserService`**
  - **Branch:** `step-2-auth-session-rotation-and-revocation` (from `feature/concurrent-session-security-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      1. Inject optional `ISessionStateCache? sessionStateCache = null` (keeps all existing test constructors 100% backward compatible).
      2. In `GenerateJwtToken(User user)`: include `new Claim(JwtRegisteredClaimNames.Sid, user.ActiveSessionId.Value.ToString())` whenever `user.ActiveSessionId.HasValue`.
      3. In `LoginAsync`: check if `user.ActiveSessionId.HasValue && user.LastActivityAt.HasValue` (prior active session), assign `user.ActiveSessionId = Guid.NewGuid()`, stage `AuditLog` (noting prior session superseded when applicable), persist in the **same 1 atomic `SaveChangesAsync()`**, and pre-warm `_sessionStateCache?.Set(...)`.
      4. In `RefreshTokenAsync`: preserve `ActiveSessionId` (or initialize if null), persist, and update `_sessionStateCache?.Set(...)`.
      5. In `LogoutAsync`, `ChangePasswordAsync`, `ResetPasswordAsync`, and `CompleteOnboardingAsync`: clear `user.ActiveSessionId = null` alongside `RefreshToken = null` / `LastActivityAt = null` (preserving `SEC-17`) and call `_sessionStateCache?.Invalidate(user.Id)`.
      6. In `GetCurrentUserAsync`: add `.AsNoTracking()`.
    - `[MODIFY] backend/Modules/UserAccountManagement/UserService.cs`:
      1. Inject optional `ISessionStateCache? sessionStateCache = null`.
      2. In `DeactivateAsync`: clear `user.ActiveSessionId = null` alongside `RefreshToken = null` / `LastActivityAt = null` (preserving `SEC-20`) and call `_sessionStateCache?.Invalidate(user.Id)`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/ConcurrentSessionSecurityTests.cs`:
      - Verify PC login → Mobile login rotates `ActiveSessionId`, emits distinct `sid` claims in JWTs, invalidates PC's refresh token, and logs session supersession in `AuditLog` in a single save.
      - Verify logout, password change, password reset, onboarding completion, and deactivation clear `ActiveSessionId` and evict cached session state.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-2-auth-session-rotation-and-revocation` into `feature/concurrent-session-security-optimization`.

- [x] **Step 4: Enforce Instant `sid` Validation & Cache-First Fast Path in `SessionTimeoutMiddleware`**
  - **Branch:** `step-3-middleware-sid-and-cache-fastpath` (from `feature/concurrent-session-security-optimization`)
  - **Target Files:**
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`:
      1. Resolve optional `ISessionStateCache?` via `context.RequestServices?.GetService<ISessionStateCache>()` (keeps existing `SessionTimeoutMiddleware(next, settings)` constructor and `InvokeAsync(context, db)` signature 100% compatible with all existing tests!).
      2. **Cache-First Hot Path:** Check `sessionStateCache?.Get(userId)` before querying `db.Users`. On cache miss, execute `.AsNoTracking().Select(u => new { u.IsActive, u.IsDeactivated, u.LastActivityAt, u.ActiveSessionId })` and cache for 60s.
      3. **Instant Concurrent Session Eviction (`SESSION_SUPERSEDED`):** Extract `sid` claim (`JwtRegisteredClaimNames.Sid`). If `sid` is present and `sessionState.ActiveSessionId.HasValue` and `sid != sessionState.ActiveSessionId.Value`, immediately reject with `401 Unauthorized` and `{ message = "Your session has been ended because your account was signed in on another device. Please log in again.", code = "SESSION_SUPERSEDED" }`.
      4. Preserve 100% of `SEC-08` checks (`!sessionState.LastActivityAt.HasValue` → `401 SESSION_TERMINATED`, inactivity > timeout → clear `RefreshToken`/`LastActivityAt`/`ActiveSessionId`, invalidate cache, return `401 SESSION_TIMEOUT`).
      5. On 1-minute activity refresh, update `LastActivityAt` and refresh the cached entry.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/ConcurrentSessionSecurityTests.cs`:
      - Verify PC token (`sid = A`) is immediately rejected with `401 SESSION_SUPERSEDED` after Mobile logs in (`ActiveSessionId = B`).
      - Verify Mobile token (`sid = B`) succeeds with `200 OK` and hits the cache fast-path on subsequent requests.
      - Verify legacy tokens without `sid` preserve `SEC-08` (`SESSION_TERMINATED` / `SESSION_TIMEOUT`).
      - Verify cache invalidation on logout/deactivation/password-change immediately rejects subsequent requests with `401`.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures, including all `SessionRevocationSecurityTests` and `LoginPerformanceOptimizationTests`).
    - Commit and merge `step-3-middleware-sid-and-cache-fastpath` into `feature/concurrent-session-security-optimization`.

---

### Phase 3: Aligned Frontend Optimization (`FE-OBS-1`, `FE-OBS-2`, `FE-OBS-3`)
- [x] **Step 5: Align Frontend 401 Interceptor & Heartbeat with Option A (`SESSION_SUPERSEDED` + `/api/Auth/ping`)**
  - **Branch:** `step-4-frontend-session-alignment` (from `feature/concurrent-session-security-optimization`)
  - **Target Files:**
    - `[MODIFY] frontend/src/main.tsx` (`FE-OBS-1`):
      - In the Axios 401 response interceptor, short-circuit immediately when `code === 'SESSION_SUPERSEDED'` or `code === 'SESSION_TERMINATED'`: clear `localStorage` and redirect to `${getCentralLoginUrl()}?action=logout&reason=${code === 'SESSION_SUPERSEDED' ? 'session_superseded' : 'session_terminated'}&system=stars` without wasting a `POST /api/Auth/refresh-token` round-trip.
    - `[MODIFY] frontend/src/components/Auth/useSessionTimeout.ts` (`FE-OBS-2` & `FE-OBS-3`):
      - Update `pingBackend()` from `GET /api/Auth/me` to zero-payload `GET /api/Auth/ping`.
      - If `pingBackend()` or heartbeat `refreshToken()` receives HTTP `401` (with `SESSION_SUPERSEDED`, `SESSION_TERMINATED`, or invalid refresh token), immediately clear `localStorage` and redirect to Central Login with the appropriate `reason` (`session_superseded` / `session_terminated` / `session_expired`) instead of silently ignoring it.
    - `[NEW] frontend/src/test/ConcurrentSessionHandling.test.tsx`:
      - Vitest tests verifying:
        - `pingBackend()` calls `GET /api/Auth/ping` (not `/api/Auth/me`) and triggers immediate redirect on `401 SESSION_SUPERSEDED` / `SESSION_TERMINATED`.
        - Heartbeat `refreshToken()` triggers immediate redirect on `401` instead of silently swallowing the failure.
        - `SESSION_SUPERSEDED` / `SESSION_TERMINATED` codes short-circuit before calling `/api/Auth/refresh-token`.
  - **Verification:**
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    - Commit and merge `step-4-frontend-session-alignment` into `feature/concurrent-session-security-optimization`.

---

### Phase 4: Full Regression, Security Audit & Performance Verification
- [x] **Step 6: Full Regression Suites, Security Audit & Before-vs-After Performance Benchmarks**
  - **Branch:** `step-5-regression-security-and-perf-verification` (from `feature/concurrent-session-security-optimization`)
  - **Actions:**
    1. **Backend Regression & Release Build:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors)
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures)
    2. **Frontend Regression & Production Build:**
       - `npm --prefix frontend test` (100% pass, 0 failures)
       - `npm --prefix frontend run build` (0 errors)
    3. **Security Audit Verification:**
       - Execute `node scripts/generate-security-audit-pdf.mjs`.
       - Verify **21/21 security domains** remain `COMPLIANT / VERIFIED` with **0 vulnerabilities** (`SEC-06`, `SEC-08`, `SEC-09`, `SEC-17`, `SEC-20` all intact).
    4. **Performance Benchmarks & Before-vs-After Verification:**
       - Execute `node scripts/perf-test-runner.mjs` and compare results against `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Test_Report.pdf`.
       - Run a targeted benchmark measuring:
         - `POST /api/Auth/login` latency (confirming single-save atomic execution + cache pre-warm, faster/more optimal than baseline).
         - Post-login authenticated request middleware latency (cache-hit fast-path vs. baseline per-request DB query) and `GET /api/Auth/ping` (`204 No Content`) vs. legacy 60s `GET /api/Auth/me` heartbeat.
       - **Verification Success Criterion:** Login and post-login session validation are demonstrably faster and more optimal than baseline, concurrent PC + Mobile login immediately evicts the superseded device with `401 SESSION_SUPERSEDED` (0 wasted refresh calls), 0 regression failures across backend and frontend, 21/21 security checks passing, and 0 HTTP 500 errors.
  - Commit verification updates and merge `step-5-regression-security-and-perf-verification` into `feature/concurrent-session-security-optimization`.

---

### Phase 5: Plan Archival, Comprehensive Report & Gated Production Push
- [ ] **Step 7: Archive Plan, Write Comprehensive Report & Gated Push to `origin/refactoring/bug-fix`**
  - **Branch:** `step-6-archive-and-report` (from `feature/concurrent-session-security-optimization`)
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan and archive it to `docs/archive/plans/concurrent-session-security-optimization.md`.
    2. Create comprehensive report at `docs/reports/CONCURRENT_SESSION_SECURITY_OPTIMIZATION_REPORT.md` documenting:
       - Executive summary & root cause analysis of PC + Mobile concurrent login behavior.
       - Complete list of all created and modified files (backend + aligned frontend).
       - Regression test results (Backend Release build + `dotnet test` + Frontend `npm test` + `npm run build`).
       - Security audit results (`scripts/generate-security-audit-pdf.mjs`, 21/21 domains).
       - Performance test & before-vs-after login/auth benchmark results (`scripts/perf-test-runner.mjs`).
       - Note on deferred `FE-OBS-4` (`authRedirect.ts`).
    3. Merge `step-6-archive-and-report` into `feature/concurrent-session-security-optimization`.
    4. **Gated Production Push (ONLY after all verifications succeed and user explicitly approves):**
       - Confirm `backup/refactoring-bug-fix-before-concurrent-session-security` is pushed to `origin`.
       - Merge `feature/concurrent-session-security-optimization` into `refactoring/bug-fix`.
       - Push `refactoring/bug-fix` to `origin/refactoring/bug-fix` and push `feature/concurrent-session-security-optimization` to `origin`.
