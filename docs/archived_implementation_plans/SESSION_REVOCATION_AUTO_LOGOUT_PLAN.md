# Implementation Plan: Session Revocation Automatic Logout & Countdown Optimization

**Status:** COMPLETED (Phases 1–5 complete)  
**Problem Statement:** In STARS' **Sessions** tab (`SessionsTab.tsx`), clicking **Revoke** (or **Revoke All Other Sessions**) on another signed-in device revokes the session record on the backend, **but the revoked device is not automatically logged out**. Instead, the revoked device remains on its current screen indefinitely until the user triggers an API request, moves the mouse after the 60-second activity-ping throttle, or waits up to 5 minutes for the token-refresh heartbeat — and in several paths (e.g., `POST /api/Auth/refresh-token` or last-session revocation), the countdown warning modal (`SessionTimeoutWatcher.tsx`) is bypassed entirely.  
**Target Architecture:** Cache-First Zero-DB Passive Session Liveness Check (`GET /api/Auth/ping` + `X-Passive-Poll: true`, `204 No Content`, `Cache-Control: no-store, private`) + Per-User/Session Rate-Limit Partition + Consistent `SESSION_REVOKED` Error Contract Across Middleware & Refresh Endpoint + Visibility/Focus-Aware Adaptive Frontend Liveness Watcher + Aligned Countdown Modal & `SessionsTab` UX  
**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). Zero new NuGet or npm packages.

---

### Repository & Branch Mapping

> [!NOTE]
> At plan authoring time, the local working copy is on `refactor/sessions-tab-simplification` (1 commit ahead of `origin/main`: `16a438a`). Per repository branching rules, **all backup, feature, and step branches for this work will branch directly from `origin/main`**.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-session-revocation-auto-logout` | `feature/session-revocation-auto-logout` | `step-1-backend-session-revocation-liveness-and-ratelimit`, `step-2-frontend-passive-liveness-and-revocation-countdown`, `step-3-regression-edge-case-and-perf-verification` |

---

## 1. Root Cause Analysis (Fullstack Audit)

A fullstack trace from **Device A** (`SessionsTab.tsx` → `AuthController` → `AuthService` → `ISessionStateCache`) to **Device B** (`SessionTimeoutMiddleware` → `AuthController` → `main.tsx` / `useSessionTimeout.ts` → `sessionSuperseded.ts` → `SessionTimeoutWatcher.tsx`) identified **5 concrete, interacting defects**:

### RC-1 (CRITICAL — Frontend): No Passive Session-Revocation Liveness Check (`useSessionTimeout.ts`)
- **Where:** `frontend/src/components/Auth/useSessionTimeout.ts` (L33–38, L87–141)
- **What Happens:**
  - `pingBackend()` (`GET /api/Auth/ping`) is **only** called inside `resetTimer()` on DOM activity events, throttled to **60 seconds** (`ACTIVITY_PING_THROTTLE = 60_000`).
  - `refreshToken()` (`POST /api/Auth/refresh-token`) runs only every **5 minutes** (`HEARTBEAT_INTERVAL = 5 * 60 * 1000`).
  - There is **no** passive background liveness check and **no** immediate liveness check when a tab becomes visible (`visibilitychange`) or regains focus (`focus`).
- **Impact:** When Device A revokes Device B, Device B stays logged in with zero notification and no countdown timer until the user happens to trigger a network request or waits up to 5 minutes.

### RC-2 (HIGH — Backend + Frontend): `POST /api/Auth/refresh-token` Omits `code: "SESSION_REVOKED"` and `main.tsx` Bypasses the Countdown Modal
- **Where:** `backend/Controllers/AuthController.cs` (`RefreshToken`, L242–262), `frontend/src/main.tsx` (L118–122), `frontend/src/components/Auth/useSessionTimeout.ts` (L6–30)
- **What Happens:**
  - `AuthService.RefreshTokenAsync` returns `Failure("Session has been revoked")`, but `AuthController.RefreshToken` only emits `code: "SESSION_TIMEOUT"` for inactivity and returns an untyped `401` (no `code`) for revoked sessions.
  - Both `handleHeartbeat401` (`useSessionTimeout.ts` L13–29) and the `refreshError` catch block (`main.tsx` L118–122) fail to recognize the revoked session and hard-redirect with `reason=session_expired`, completely skipping the countdown modal.

### RC-3 (HIGH — Backend): `SessionTimeoutMiddleware` Returns `SESSION_TERMINATED` Instead of `SESSION_REVOKED` When Last Session Is Revoked + Stale `ActiveSessionId` in `RevokeOtherSessionsAsync`
- **Where:** `backend/Middleware/SessionTimeoutMiddleware.cs` (L115–143) & `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`RevokeOtherSessionsAsync`, L1539–1595)
- **What Happens:**
  - `SessionTimeoutMiddleware` checks `!sessionState.LastActivityAt.HasValue && !hasActiveSessionsMap` (returning `SESSION_TERMINATED`, which bypasses the countdown modal) **before** checking whether the JWT's `sid` claim is missing from `sessionState.ActiveSessions` (which returns `SESSION_REVOKED`).
  - In `RevokeOtherSessionsAsync`, when `currentSessionId.HasValue`, `user.ActiveSessionId` is not updated if it pointed to one of the revoked sessions.

### RC-4 (HIGH — Backend Performance & Rate-Limiting): Passive Liveness Must Preserve `SEC-08` Inactivity Timeout, Prevent HTTP Caching, and Avoid Starving Office NAT Rate Limits
- **Where:** `backend/Program.cs` (L275–293), `backend/Controllers/AuthController.cs` (`Ping`, L264–266), `backend/Middleware/SessionTimeoutMiddleware.cs` (L58–60, L199)
- **What Happens:**
  - `Program.cs`'s `GlobalLimiter` caps all endpoints at `150 req/min per IP`. Behind a shared office NAT IP with 15+ active users, periodic liveness pings would consume the shared IP bucket and trigger `429 Too Many Requests` for normal API traffic.
  - `AuthController.Ping()` does not set `Cache-Control: no-store, private` / `Pragma: no-cache`, risking stale `204` responses from proxies/browsers.
  - `SessionTimeoutMiddleware` **already** supports `X-Passive-Poll: true` (L58–60, L199, L250), which validates the `sid` in **O(1) via `ISessionStateCache` (0 DB queries)** without touching `LastActivityAt` (preserving the 15-minute `SEC-08` inactivity timeout).

### RC-5 (MEDIUM — Frontend UX & Countdown Polish): Polling Continues During Countdown & `SessionsTab` Notice Mismatch
- **Where:** `frontend/src/components/Auth/sessionSuperseded.ts`, `frontend/src/components/Auth/SessionTimeoutWatcher.tsx`, `frontend/src/components/Auth/SessionSupersededModal.css`, `frontend/src/components/SessionsTab/SessionsTab.tsx` (L393, L410)
- **What Happens:**
  - Once the 10-second countdown modal opens, `useSessionTimeout` does not check whether a forced-logout countdown is already active, allowing unnecessary follow-up `401` pings during the countdown.
  - `SessionsTab.tsx` confirmation notice still says *"This device will be signed out immediately on its next request."* instead of reflecting the automatic sign-out with countdown.
  - Adding a lightweight CSS countdown progress bar in `SessionTimeoutWatcher.tsx` makes the remaining time unmistakable with zero added dependencies.

---

## 2. Standards & Credible Source Justification for Every Finding, Parameter & Fix

Every defect diagnosis, polling interval, HTTP status/cache header, rate-limit partition design, inactivity-timeout rule, and countdown behavior in this plan is grounded in authoritative IETF, OWASP, NIST, OpenID Foundation, W3C/MDN, and Microsoft Learn specifications — **zero invented or ad-hoc values**.

| Finding / Parameter | Concrete STARS Fix / Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-1: Active Session Visibility & Selective/Global Revocation** | Clicking **Revoke** or **Revoke All Other Sessions** in `SessionsTab` invalidates the target `UserSession` (`RevokedAt` + `ISessionStateCache.RemoveSession`) and triggers automatic logout on the revoked device. | **OWASP ASVS v4.0.3 §3.3.1 & §3.3.4 (Session Termination)** mandate that users can view all active sessions and selectively or globally terminate them, and that server-side invalidation destroys both session state and refresh tokens while client-side storage (`sessionStorage`/`localStorage`) is cleared on logout. **NIST SP 800-63B** requires prompt session termination upon user-initiated revocation. | [OWASP ASVS v4.0.3 §3.3](https://owasp.org/www-project-application-security-verification-standard/) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [NIST SP 800-63B](https://pages.nist.gov/800-63-3/sp800-63b.html) |
| **RC-1: 5-Second Passive Liveness Interval (`SESSION_LIVENESS_POLL_INTERVAL = 5000`)** | Visible-tab passive session check every **`5,000 ms` (5 seconds)** via `GET /api/Auth/ping`, paused completely when hidden. | **OpenID Connect Session Management 1.0** (§4.1 reference implementation) uses **`setInterval(check_session, 5 * 1000)` (5 seconds)** as its canonical lightweight periodic session-state check interval. **MDN Page Visibility API** guidance likewise uses **`5,000 ms`** for foreground polling while pausing when `document.hidden` / `document.visibilityState !== 'visible'`. | [OpenID Connect Session Management 1.0](https://openid.net/specs/openid-connect-session-1_0.html) · [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) |
| **RC-1: Visibility & Focus-Aware Polling (0 req/min Hidden)** | Pause polling when `document.visibilityState !== 'visible'`; trigger immediate throttled check on `visibilitychange` (visible), `focus`, and `online`. | **W3C Page Visibility Specification & MDN Page Visibility API** recommend halting background polling in hidden tabs and fetching immediately upon returning to `visible` to eliminate wasted bandwidth, CPU, and battery drain while delivering instant state updates on tab focus. | [W3C Page Visibility](https://www.w3.org/TR/page-visibility-2/) · [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) |
| **RC-2 & RC-3: Consistent `401` + `code: "SESSION_REVOKED"` Across Middleware & Refresh Token** | Reorder `SessionTimeoutMiddleware` so multi-session `sid` revocation always returns `401 SESSION_REVOKED` (even for the last active session), and update `AuthController.RefreshToken` + `main.tsx` so revoked refresh attempts also return/handle `SESSION_REVOKED`. | **IETF RFC 9110 §15.5.2 (`401 Unauthorized`)** & **OWASP ASVS §3.3.1** require server-side rejection of both access and refresh tokens once a session is revoked, with deterministic error semantics so the client clears credentials and terminates the UI session without retry loops. | [IETF RFC 9110 §15.5.2](https://datatracker.ietf.org/doc/html/rfc9110#section-15.5.2) · [OWASP ASVS v4.0.3 §3.3.1](https://owasp.org/www-project-application-security-verification-standard/) |
| **RC-4: Zero-Body `204 No Content` + `Cache-Control: no-store, private` on `/api/Auth/ping`** | Keep `GET /api/Auth/ping` returning **`204 No Content`** (0-byte response body) and emit **`Cache-Control: no-store, private`** and **`Pragma: no-cache`** via `SetNoStoreAuthHeaders()`. | **IETF RFC 9110 §15.3.5 (`204 No Content`)** defines `204` for successful requests that need not return a payload (minimal bandwidth/serialization overhead). **IETF RFC 9111 §5.2.2.5 (`no-store`) & §5.2.2.7 (`private`)** and the **OWASP Session Management Cheat Sheet** mandate `Cache-Control: no-store` on session-bound responses so browsers and intermediary proxies never serve a cached `204` after revocation. | [IETF RFC 9110 §15.3.5](https://datatracker.ietf.org/doc/html/rfc9110#section-15.3.5) · [IETF RFC 9111 §5.2.2.5](https://datatracker.ietf.org/doc/html/rfc9111#section-5.2.2.5) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **RC-4: Passive Poll Must Not Extend `LastActivityAt` (`SEC-08`)** | Send `X-Passive-Poll: true` on passive liveness checks; `SessionTimeoutMiddleware` validates `sid` in `O(1)` via `ISessionStateCache` (**0 DB queries**) and skips `LastActivityAt` updates. | **OWASP Session Management Cheat Sheet (Idle Timeout)** & **NIST SP 800-63B** require server-side idle timeouts to measure genuine user interaction; automated background heartbeats/polls must **never** artificially reset the server-side inactivity timer. | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [NIST SP 800-63B](https://pages.nist.gov/800-63-3/sp800-63b.html) |
| **RC-4: Isolated Per-Session Rate-Limit Partition for `/api/auth/ping` (`60 req/min`)** | Partition `/api/auth/ping` in `GlobalLimiter` by hashed Bearer token (`ping:{TokenHasher.HashToken(token)}`, `60 req/min`, `QueueLimit = 0`, IP fallback when anonymous) — noting `UseRateLimiter()` runs *before* `UseAuthentication()` in `Program.cs`. | **Microsoft Learn: Rate Limiting Middleware in ASP.NET Core (`PartitionedRateLimiter`)** recommends isolating per-session/per-user quotas from IP-shared buckets to prevent NAT starvation, and explicitly notes that `HttpContext.User` is unavailable when `UseRateLimiter()` precedes `UseAuthentication()` — making a hashed `Authorization` token partition key both safe and zero-auth-bypass. `60 req/min` gives 5× headroom over the 12 req/min (5s) polling rate for multi-tab/focus bursts while blocking abuse. | [Microsoft Learn: Rate Limiting Middleware in ASP.NET Core](https://learn.microsoft.com/en-us/aspnet/core/performance/rate-limit) |
| **RC-5: Existing 10-Second Countdown Modal (`SESSION_SUPERSEDED_COUNTDOWN_SECONDS = 10`) & Polling Pause** | Reuse STARS' existing `SessionTimeoutWatcher` countdown modal (`10s` countdown + `"Log Out Now"` button) with a CSS progress bar, and pause passive polling immediately via `isSessionSupersededActive()`. | Preserves STARS' established UX contract (already verified by `ConcurrentSessionHandling.test.tsx`) while aligning with **OWASP Session Management** (clear user notification of forced session termination + immediate client storage cleanup) without inventing a new arbitrary duration. | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |

---

## 3. Transport & Performance Architecture Evaluation

| Option | Detection Latency | Server / DB Cost | Deployment & Complexity Fit (`vercel.json` External Rewrites → Azure App Service) | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **WebSockets / SignalR** | `< 200 ms` | Persistent sockets + memory per open tab; requires distributed backplane (e.g., Redis) if scaled out | Adds SignalR NuGet + npm packages, persistent socket management across external proxy rewrites, and reconnect/fallback polling anyway | Rejected (overengineered for single-event revocation) |
| **Server-Sent Events (SSE)** | `< 200 ms` | Holds 1 long-lived HTTP connection per tab on Kestrel/Azure App Service | Proxy/idle-timeout disconnects require client reconnect + fallback polling; adds new streaming endpoint and connection tracking | Rejected (unnecessary connection state & proxy fragility) |
| **Adaptive Visibility-Aware Passive Liveness (`GET /api/Auth/ping` + `X-Passive-Poll: true`)** | **0–5s** when visible; **< 150 ms** on tab focus/visibility or any click | **0 DB queries** (`O(1)` `ISessionStateCache`), **0-byte body (`204 No Content`)**, **0 req/min** when tab hidden | **100% stateless HTTP**, fully compatible with Vercel external rewrites and Azure App Service; reuses existing endpoint, cache, middleware, and modal with **zero new packages** | **Selected (Optimal & Straightforward)** |

### End-to-End Flow

```mermaid
sequenceDiagram
    participant DevA as Device A (SessionsTab)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (ISessionStateCache)
    participant DB as PostgreSQL (UserSessions)
    participant DevB as Device B (useSessionTimeout + SessionTimeoutWatcher)

    DevA->>API: DELETE /api/Auth/sessions/{sidB} (or POST /sessions/revoke-others)
    API->>DB: Set RevokedAt=now, RevokedReason=UserRevoked + AuditLog (1 SaveChangesAsync)
    API->>Cache: RemoveSession(userId, sidB) + BumpSessionsVersion(userId)
    API-->>DevA: 200 OK

    Note over DevB: Visible tab passive liveness check (every 5s, or instant on focus/visibilitychange/API call)
    DevB->>API: GET /api/Auth/ping (Headers: X-Heartbeat: true, X-Passive-Poll: true)
    Note over API,Cache: Per-user/sid rate-limit partition; O(1) cache lookup (< 0.1 ms, 0 DB queries); does NOT refresh LastActivityAt
    API->>Cache: Get(userId) -> ActiveSessions.ContainsKey(sidB) == false
    API-->>DevB: 401 Unauthorized (Cache-Control: no-store) { code: "SESSION_REVOKED", message: "..." }

    DevB->>DevB: Pause passive polling & heartbeats (isSessionSupersededActive = true)
    DevB->>DevB: Show SessionTimeoutWatcher modal ("Session Revoked", 10s countdown + progress bar + "Log Out Now")
    alt Countdown reaches 0s OR user clicks "Log Out Now"
        DevB->>DevB: clearAuthStorage() -> redirect to Central Login (?action=logout&reason=session_revoked&system=stars)
    end
```

### Performance Optimization Summary

| Optimization | Before | After | Measurable Impact |
| :--- | :--- | :--- | :--- |
| **1. Cache-First Passive Liveness** | No passive check (up to 5 min wait) | `GET /api/Auth/ping` with `X-Passive-Poll: true` hits `ISessionStateCache` (`O(1)` lookup, `0` DB queries, `0`-byte `204` body) | `< 0.5 ms` server latency; **0 DB queries** on cache hit; `SEC-08` inactivity timer untouched |
| **2. Visibility-Aware & Focus-Triggered Polling** | N/A | Polls every `5s` **only when `document.visibilityState === 'visible'` & online**; `0` requests when hidden; immediate check on `visibilitychange` / `focus` (2s debounce) | **0 req/min** for background tabs; `< 150 ms` detection on tab switch; `<= 5s` while actively viewing |
| **3. In-Flight & Recent-Verification Deduplication** | Overlapping activity pings possible | Single `pingInFlightRef` guard + skips passive tick if active ping/liveness succeeded within `< 5s` + stops immediately once countdown starts | Eliminates duplicate/overlapping requests and post-revocation 401 spam |
| **4. Isolated Rate-Limit Partition for `/api/auth/ping`** | Shares `150 req/min per IP` global bucket | Partitioned by hashed Bearer token (`ping:{hash}`, `60 req/min`, IP fallback when anonymous; works before `UseAuthentication()`) | Prevents office NAT `429` starvation while preserving pre-auth flood protection |
| **5. Strict `no-store` Headers on `/api/Auth/ping`** | No explicit `Cache-Control` header | `Cache-Control: no-store, private`, `Pragma: no-cache` | Guarantees proxies/browsers never serve stale `204` after revocation |

---

## 4. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or editing files.
- **Fullstack Alignment (Zero Disconnected Layers):** Backend (`Program.cs`, `SessionTimeoutMiddleware.cs`, `AuthController.cs`, `AuthService.cs`) and Frontend (`useSessionTimeout.ts`, `sessionSuperseded.ts`, `SessionTimeoutWatcher.tsx`, `SessionSupersededModal.css`, `main.tsx`, `SessionsTab.tsx`) must remain 100% synchronized.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or npm packages.**
  - Reuse existing `GET /api/Auth/ping`, `X-Passive-Poll: true`, `ISessionStateCache`, and `SessionTimeoutWatcher` countdown modal rather than inventing duplicate endpoints, modals, or WebSocket/SSE infrastructure.
  - Keep all existing security controls intact (`SEC-08` 15-minute inactivity timeout, `SEC-17` password-change revocation, cross-tab per-account isolation).
- **Regression, Performance & Edge-Case Verification:**
  - Run full backend (`dotnet test`) and frontend (`npm --prefix frontend test`) regression suites + release/production builds.
  - Run targeted performance benchmark test confirming passive `SessionTimeoutMiddleware` cache-hit validation executes in `< 0.5 ms` with `0` DB queries under repeated iterations.
  - Verify all edge cases (`EC-01` .. `EC-12`) listed in Phase 4.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report documenting the error logs and root cause, and inform the user before retrying further.
- **Git Branching, Backup Point & PR Discipline:**
  - Always `git fetch origin` and branch directly from `origin/main`.
  - Create and push backup branch `backup/main-before-session-revocation-auto-logout` from `origin/main` **before** making any code edits.
  - Use one step branch (`step-N-...`) per phase; merge into `feature/session-revocation-auto-logout` only after verification passes.
  - Open PR to `origin/main` via `gh pr create` with **strictly zero AI attribution** (no mention of Claude, AI, or assistants in commits, PR title, or PR body).
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/SESSION_REVOCATION_AUTO_LOGOUT_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/SESSION_REVOCATION_AUTO_LOGOUT_REPORT.md` documenting all created/modified files, regression test results, edge-case verification, and performance results.

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Feature Branch & Baselines
- [x] **Step 1: Create Backup Branch, Feature Branch from `origin/main`, and Capture Test Baselines**
  - **Result:** Backup branch pushed from `origin/main` (`c1da4e4`, which already includes the Sessions tab refactor via PR #102). Baselines: backend **1,869/1,869** passed; frontend **81 files / 761/761** passed.
  - **Actions:**
    1. `git fetch origin`
    2. Create and push backup branch `backup/main-before-session-revocation-auto-logout` directly from `origin/main`.
    3. Create and checkout feature branch `feature/session-revocation-auto-logout` directly from `origin/main`.
    4. Capture clean baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`

---

### Phase 2: Backend Revocation Contract, Cache-First Passive Liveness & Rate-Limit Partitioning
- [x] **Step 2: Align Backend `SESSION_REVOKED` Contract, `Ping` Headers, `RevokeOtherSessionsAsync`, and Ping Rate-Limit Partition**
  - **Result:** Release build clean; targeted suite **30/30**; full backend suite **1,889/1,889** (20 new tests). Implementation notes:
    - Ping partitioning lives in `[NEW] backend/Middleware/SessionPingRateLimiter.cs` (so it can be unit-tested; no integration host exists) and is chained into `GlobalLimiter` in `Program.cs`.
    - Added a per-IP ceiling for pings (`ping-ip:{clientIp}`, `600 req/min`, replacing the general bucket for that path only). Without it, random `Bearer` strings would each get a fresh `60 req/min` bucket and bypass pre-auth flood protection. 600/min still covers ~50 visible tabs behind one NAT at 12 req/min each.
    - The legacy `SESSION_TERMINATED` check now runs only on the legacy (no `sid` / no `UserSessions`) path, which also removes a latent `LastActivityAt!.Value` null dereference for that path.
    - Performance test disposes the `DbContext` before the 1,000 timed passive iterations, so any DB access would throw: proves 0 DB queries on the hot path.
  - **Branch:** `step-1-backend-session-revocation-liveness-and-ratelimit` (from `feature/session-revocation-auto-logout`)
  - **Target Files:**
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`:
      - Evaluate the multi-session `sid` claim check **before** the legacy `!LastActivityAt.HasValue && !hasActiveSessionsMap` check whenever `!string.IsNullOrEmpty(sidClaim) && sessionState.ActiveSessions != null`, so revoking even the last active session returns `401` with `code: "SESSION_REVOKED"` (triggering the countdown modal) while keeping legacy `SESSION_TERMINATED` behavior 100% intact for tokens without `sid` or `UserSessions`.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - In `RefreshToken(...)`: when `result.Message` indicates a revoked session (`Contains("revoked", StringComparison.OrdinalIgnoreCase)`), return `401 Unauthorized` with `{ isSuccess = false, message = "This session has been revoked or ended. Please log in again.", code = "SESSION_REVOKED" }`.
      - In `Ping()`: call `SetNoStoreAuthHeaders()` (emitting `Cache-Control: no-store, private` and `Pragma: no-cache`) before returning `NoContent()`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - In `RevokeOtherSessionsAsync(...)`: when `currentSessionId.HasValue`, ensure `user.ActiveSessionId` is updated to `currentSessionId.Value` if it previously pointed to one of the revoked sessions so no stale `ActiveSessionId` remains.
    - `[MODIFY] backend/Program.cs`:
      - In `GlobalLimiter`: because `app.UseRateLimiter()` executes before `app.UseAuthentication()` (per Microsoft Learn middleware ordering guidance), partition `/api/auth/ping` by `ping:{TokenHasher.HashToken(bearerToken)}` when an `Authorization: Bearer ...` header is present (`60 req/min` sliding window, `QueueLimit = 0`), falling back to `ping-anon:{clientIp}` (`30 req/min`) when unauthenticated. This isolates passive liveness checks from the `150 req/min per IP` general API bucket behind shared office NATs without weakening unauthenticated flood protection.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/ConcurrentSessionSecurityTests.cs` (and/or `[NEW]` targeted test methods):
      - Add unit tests for:
        - `SessionTimeoutMiddleware` returning `401 SESSION_REVOKED` on revoked `sid` even when `ActiveSessions` is empty (last session revoked) and preserving `401 SESSION_TERMINATED` for legacy users without `sid`.
        - `SessionTimeoutMiddleware` skipping `LastActivityAt` DB writes when `X-Passive-Poll: true` is sent (preserving `SEC-08` 15-minute inactivity timeout) while still rejecting revoked sessions immediately.
        - `AuthController.RefreshToken` returning `401` with `code: "SESSION_REVOKED"` when the session is revoked.
        - `AuthController.Ping` returning `204 No Content` with `Cache-Control: no-store, private`.
        - `AuthService.RevokeOtherSessionsAsync` keeping `user.ActiveSessionId` aligned to `currentSessionId`.
        - Performance benchmark test: 1,000 passive `SessionTimeoutMiddleware` cache-hit validations complete with `< 0.5 ms` average latency and `0` DB queries.
  - **Verification:**
    - `dotnet build backend/Backend.csproj --configuration Release`
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release --filter "FullyQualifiedName~ConcurrentSessionSecurityTests|FullyQualifiedName~SessionRevocationSecurityTests"`
    - Merge `step-1-backend-session-revocation-liveness-and-ratelimit` into `feature/session-revocation-auto-logout`.

---

### Phase 3: Frontend Adaptive Passive Liveness, Countdown Modal Alignment & `SessionsTab` Sync
- [x] **Step 3: Implement Visibility/Focus-Aware Passive Liveness Polling & Countdown Modal Alignment**
  - **Result:** Frontend suite **81 files / 773/773** passed (12 new tests); production build clean. Implementation notes:
    - Interval ticks skip when a check succeeded within the last 4s (`SESSION_LIVENESS_POLL_INTERVAL - 1000`), so request latency never makes every other tick get skipped.
    - Requests carrying `X-Heartbeat` bypass the Axios interceptor, so a bare `401` (expired access token, no `code`) on the passive poll triggers a token refresh instead of a hard redirect; typed codes open the countdown modal.
    - Heartbeat refresh and the activity ping also stop once the countdown is active.
  - **Branch:** `step-2-frontend-passive-liveness-and-revocation-countdown` (from `feature/session-revocation-auto-logout`)
  - **Target Files:**
    - `[MODIFY] frontend/src/components/Auth/sessionSuperseded.ts`:
      - Export `isSessionSupersededActive(): boolean` (returns `isHandlingSuperseded`) so timers/pollers stop immediately once the countdown modal is active.
    - `[MODIFY] frontend/src/components/Auth/useSessionTimeout.ts`:
      - Add `SESSION_LIVENESS_POLL_INTERVAL = 5000` (5s) and `FOCUS_CHECK_THROTTLE = 2000` (2s).
      - Add `checkSessionLiveness()` calling `GET /api/Auth/ping` with `{ headers: { 'X-Heartbeat': 'true', 'X-Passive-Poll': 'true' } }`:
        - Guards: skip if `!isDeviceLoggedIn()`, `isSessionSupersededActive()`, `document.visibilityState !== 'visible'`, `navigator.onLine === false`, request already in flight (`livenessInFlightRef`), or verified within the last `SESSION_LIVENESS_POLL_INTERVAL`.
        - On `401`: delegate to `handleHeartbeat401(err)` (which calls `notifySessionSuperseded(message, code)` for `SESSION_REVOKED`, `SESSION_SUPERSEDED`, `SESSION_TIMEOUT`, `SESSION_EXPIRED`).
        - On transient network/5xx error: fail silently without disrupting the user; automatically re-check when `online` event fires.
      - Update `pingBackend()` (active user activity ping) to also record `lastVerifiedAt` on success so passive polling skips redundant ticks.
      - Register `visibilitychange` (when `visible`), `focus`, and `online` listeners to trigger an immediate throttled `checkSessionLiveness()`.
      - Clean up all intervals and listeners on unmount.
    - `[MODIFY] frontend/src/main.tsx`:
      - In the Axios `401` interceptor's `refreshError` catch block (L118–122): if `refreshError?.response?.data?.code` is `SESSION_REVOKED`, `SESSION_SUPERSEDED`, `SESSION_TIMEOUT`, or `SESSION_EXPIRED` and `isDeviceLoggedIn()`, call `notifySessionSuperseded(msg, code)` instead of bypassing the countdown modal with an immediate redirect.
    - `[MODIFY] frontend/src/components/Auth/SessionTimeoutWatcher.tsx` & `[MODIFY] frontend/src/components/Auth/SessionSupersededModal.css`:
      - Refine default `SESSION_REVOKED` copy (`"This session was revoked from another device. Please log in again."`) while still honoring any backend-supplied message.
      - Add a lightweight pure-CSS countdown progress bar showing remaining time (`secondsLeft / SESSION_SUPERSEDED_COUNTDOWN_SECONDS`), keeping existing `data-testid="session-superseded-modal"`, `data-testid="session-superseded-countdown"`, and `"Log Out Now"` button intact for full test compatibility.
    - `[MODIFY] frontend/src/components/SessionsTab/SessionsTab.tsx`:
      - Update the single-revoke and revoke-all `ConfirmationModal` notice copy from *"immediately on its next request"* to *"This device will be notified and automatically signed out after a brief countdown."* (and plural for Revoke All).
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx` & `[MODIFY] frontend/src/test/SessionsTab.test.tsx`:
      - Add frontend unit/integration tests covering all edge cases (`EC-01` .. `EC-12`):
        - Passive liveness poll detects `401 SESSION_REVOKED` within 5s on an idle visible tab and displays the countdown modal (`Session Revoked`, `10s` countdown), then clears storage and redirects with `reason=session_revoked` at `0s`.
        - Clicking `"Log Out Now"` during the countdown logs out immediately with `reason=session_revoked`.
        - Passive poll sends `X-Passive-Poll: true` + `X-Heartbeat: true`.
        - Hidden tab (`visibilityState === 'hidden'`) emits **0** passive liveness requests; returning to `visible` or `window.focus` triggers an immediate check.
        - Once countdown modal is open (`isSessionSupersededActive()`), subsequent passive poll ticks are suppressed (0 extra 401 requests during countdown).
        - Offline (`navigator.onLine === false`) skips polling; `online` event resumes immediately.
        - In-flight guard prevents overlapping passive polls on slow responses.
        - Axios `401` refresh-token catch path shows countdown modal on `SESSION_REVOKED` instead of hard-redirecting.
        - Cross-tab per-account isolation remains unaffected.
  - **Verification:**
    - `npm --prefix frontend test -- src/test/ConcurrentSessionHandling.test.tsx src/test/SessionsTab.test.tsx src/test/CrossTabSessionIsolation.test.tsx`
    - `npm --prefix frontend run build`
    - Merge `step-2-frontend-passive-liveness-and-revocation-countdown` into `feature/session-revocation-auto-logout`.

---

### Phase 4: Full Regression, Edge-Case & Performance Verification
- [x] **Step 4: Run Fullstack Regression Suites, Edge-Case Matrix & Performance Verification**
  - **Result:** Release build clean (0 errors); backend **1,889/1,889**; frontend **81 files / 773/773** (Node 22); production build clean. EC-01..EC-12 each map to an automated test (see report). Passive cache-hit benchmark passes the `< 0.5 ms` assertion with the `DbContext` disposed (0 DB queries). No code changes were needed, so the step branch carried no commits.
  - **Branch:** `step-3-regression-edge-case-and-perf-verification` (from `feature/session-revocation-auto-logout`)
  - **Edge-Case Verification Matrix:**
    - `EC-01`: Device A clicks **Revoke** on Device B while Device B is idle on Dashboard → Device B shows `"Session Revoked"` modal with `10s` countdown within `<= 5s` and auto-logs out at `0s`.
    - `EC-02`: Device A clicks **Revoke All Other Sessions** → all other signed-in devices show countdown modal and auto-log out; Device A stays logged in with valid `ActiveSessionId`.
    - `EC-03`: User on Device B clicks **"Log Out Now"** during countdown → immediate logout (`clearAuthStorage` + redirect with `reason=session_revoked`).
    - `EC-04`: Device B tab is hidden/backgrounded when revoked → **0** background requests while hidden; immediately shows countdown modal upon switching back (`visibilitychange` / `focus`).
    - `EC-05`: Device B's access token expired before revocation and next API call triggers `/api/Auth/refresh-token` → returns `401 SESSION_REVOKED` and shows countdown modal (not silent `session_expired` redirect).
    - `EC-06`: Last remaining session for a user is revoked → `SessionTimeoutMiddleware` returns `401 SESSION_REVOKED` (not `SESSION_TERMINATED`), showing countdown modal.
    - `EC-07`: Legacy user without `UserSessions` / `sid` with `LastActivityAt == null` → still returns `401 SESSION_TERMINATED` (`SEC-08` regression preserved).
    - `EC-08`: Passive liveness poll (`X-Passive-Poll: true`) does **not** extend `LastActivityAt` → 15-minute `SEC-08` inactivity timeout still triggers accurately for truly idle users.
    - `EC-09`: During the 10-second countdown, passive polling and heartbeat refresh are paused → **0** extra `401` requests during countdown.
    - `EC-10`: Device B is on a public route (`/`, `/login`, `/account_locked`) or performing voluntary logout → countdown modal never appears.
    - `EC-11`: Offline / transient 5xx network hiccup during passive poll → does not falsely log out user; resumes on `online` event.
    - `EC-12`: Two different accounts open in two tabs of the same browser → revoking Account B never logs out Account A (`CrossTabSessionIsolation`).
  - **Commands:**
    - `dotnet build backend/Backend.csproj --configuration Release`
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
    - `npm --prefix frontend test`
    - `npm --prefix frontend run build`
  - **Performance Verification:**
    - Confirm passive `SessionTimeoutMiddleware` cache-hit benchmark `< 0.5 ms` avg and `0` DB queries.
    - Confirm `GET /api/Auth/ping` returns `204 No Content` (0-byte body) with `Cache-Control: no-store, private`.
    - Confirm 0 requests fired when `document.visibilityState === 'hidden'`.
  - Merge `step-3-regression-edge-case-and-perf-verification` into `feature/session-revocation-auto-logout`.

---

### Phase 5: Plan Archival, Comprehensive Report & Production PR
- [x] **Step 5: Archive Plan, Write Report & Open Clean PR to `origin/main`**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan and update **Status** to `COMPLETED`.
    2. Move/archive this plan to `docs/archived_implementation_plans/SESSION_REVOCATION_AUTO_LOGOUT_PLAN.md`.
    3. Write comprehensive report to `docs/reports/SESSION_REVOCATION_AUTO_LOGOUT_REPORT.md` including:
       - Root cause summary & architectural solution
       - Complete list of created and modified files (backend, frontend, tests, docs)
       - Full regression test results, edge-case matrix (`EC-01`..`EC-12`), and performance benchmark results
       - Backup branch reference & rollback steps
    4. Commit archival + report on `feature/session-revocation-auto-logout` and push to `origin`.
    5. Create PR to `origin/main` using `gh pr create --base main --head feature/session-revocation-auto-logout` with **zero AI attribution** in title, body, or commits.
