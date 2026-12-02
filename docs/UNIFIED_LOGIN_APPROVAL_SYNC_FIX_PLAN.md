# Implementation Plan: Unified Login Device Approval Waiting Flow, Automatic Post-Approval Routing, Cross-Device Expiry/Cancellation Sync, Per-Session 15-Minute Idle Timeout & Sessions Log

**Status:** IN PROGRESS (Steps 1–4 Complete; Updated with Per-Session 15-Minute Idle Timeout Isolation & Fullstack Sessions Log)  
**Problem Reference:** Follow-up defect remediation for [multi-session-login-approval.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/multi-session-login-approval.md) & [MULTI_SESSION_LOGIN_APPROVAL_REPORT.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/reports/MULTI_SESSION_LOGIN_APPROVAL_REPORT.md)  
**Target Architecture:** Fullstack Unified Login Approval State Machine (`Capstone-Frontend-Integration` + `STARS` Backend & Frontend) with `IMemoryCache`-backed 0-DB-Idle Polling, Explicit Cancellation Sync (`POST /api/Auth/login-approval/cancel`), Server-Synchronized Expiry, Automatic Post-Approval Dashboard/Portal Routing, True Per-Session 15-Minute Idle Timeout Isolation, and Fullstack Sessions Activity Log (`AuditLogs`-backed, 0 new tables)  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`) and **Capstone-Frontend-Integration** (`src/pages/LoginPage.tsx`, `src/pages/LoginPage.css`, `tests/**`)

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature / Fix Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-unified-login-approval-fix` | `fix/unified-login-approval-sync` | `step-1-*` .. `step-6-*` |
| **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-unified-login-approval-fix` | `fix/unified-login-approval-sync` | `step-3-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Await explicit user approval of this plan before creating branches or modifying any source code.
- **Strictly True to Existing Frontend Design Systems:**
  - **Unified Login (`Capstone-Frontend-Integration` — `https://speedex-system.vercel.app/login`):** Strictly preserve the existing 2-column Starkfest-inspired `.login-unified-card` layout (left column `.login-card-form`, right column `.login-card-visual` with `#ROADTO30` illustration and crescent SVG), using its exact palette (`#0B1437` deep navy, `#00776D` / `#00A99D` Speedex teal, `#F8FAFC` / `#EEF2F6` surfaces, `#CBD5E1` borders, `#0F172A` / `#64748b` text, `Montserrat` headings, `Inter` body, `.alert-banner` states, and `lucide-react` icons).
  - **STARS Frontend (`https://stars-two-chi.vercel.app/`):** Strictly preserve Speedex OneUI tokens from `frontend/src/global.css` (`--teal`, `--navy`, `--s0`–`--s3`, `--tp`/`--ts`, `--warn-bg`/`--warn`, `--err`, `--fm`, `--r-sm`/`--r-md`) and existing components (`LoginPage`, `SessionTimeoutWatcher`, `SessionsTab`).
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or NPM packages.**
  - **Zero WebSocket / SignalR infrastructure bloat:** Continue leveraging STARS's stateless `IMemoryCache`-backed `ILoginApprovalCache` (`0` PostgreSQL queries during idle polling and `Pending` polling) which works seamlessly on Azure App Service (`ARR Affinity = false`).
  - Keep changes surgical, minimal, and free of complex dependencies.
- **Strictly Optional & Non-Breaking for DMS and FOMS (Zero Mandatory Enforcement):**
  - **Response-Driven Opt-In Only:** In `Capstone-Frontend-Integration` (`LoginPage.tsx`), the Waiting-for-Confirmation flow is **never mandatory or client-enforced**. It activates **strictly and only** when an auth response explicitly returns `requiresApproval === true` alongside `approvalRequestId` and `approvalToken`.
  - **DMS & FOMS Login Paths 100% Untouched:**
    - DMS fallback login (Path #2) and FOMS fallback login (Path #3) in `LoginPage.tsx` remain completely unchanged and continue logging in immediately with zero approval prompt.
    - Companion DMS/FOMS authentication and SSO exchange continue working identically without requiring DMS or FOMS backends to implement any approval endpoints.
    - On the **STARS backend (`AuthService.LoginAsync`)**, device login approval is scoped strictly to accounts whose `AllowedSystems` includes `"STARS"`. Any centrally provisioned DMS-only (`AllowedSystems = "DMS"`) or FOMS-only (`AllowedSystems = "FOMS"`) account bypasses the STARS approval gate automatically so it is never stranded waiting for a STARS modal it cannot access.
  - **Future-Ready Without Coupling:** By parameterizing the waiting-view status/cancel base URL from the responding candidate (`approvalBaseUrl`), DMS or FOMS can optionally adopt the exact same `{ requiresApproval, approvalRequestId, approvalToken, approvalExpiresAt }` contract in the future with zero frontend rework, while remaining 100% unaffected if they do not.
- **Preserve All 21 Security Audit Controls (`SEC-01` – `SEC-21`):**
  - `SEC-06`: Constant-time SHA-256 hash verification (`CryptographicOperations.FixedTimeEquals`) on `approvalToken` for both `/login-approval/status` and the new `/login-approval/cancel` endpoint — an attacker cannot cancel another user's pending login request without the 256-bit `approvalToken`.
  - `SEC-08`, `SEC-09`, `SEC-17`, `SEC-20`: Zero changes to password verification ordering, anti-enumeration, or full session/approval revocation on password change/reset/onboarding/deactivation.
  - Rate limiting: Keep `AuthRateLimit` (30 req/min) intact on `/login` and `/email-verification/*`; add a dedicated lightweight `ApprovalPollRateLimit` policy (90 req/min per IP) for `/login-approval/status` and `/login-approval/cancel` so legitimate polling behind shared office NAT IPs never hits HTTP 429 while still blocking abuse.
- **Git Branching Discipline:**
  - Branch cleanly from `origin/refactoring/bug-fix` (STARS) and `origin/main` (Capstone-Frontend-Integration).
  - Create and push backup branches before any code edits.
  - One isolated step branch (`step-N-<short-name>`) per step; run relevant tests before every commit; merge step branches into the feature branch only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix` or `origin/main`** until all phases pass verification and receive explicit user approval.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, keep the current diff intact, write a concise failure report with error logs and root cause, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** After all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/unified-login-approval-sync-fix.md`.
  2. Create a comprehensive report at `docs/reports/UNIFIED_LOGIN_APPROVAL_SYNC_FIX_REPORT.md` documenting all created/modified files across both repos, regression test results, security audit results (21/21 domains), and before-vs-after performance benchmarks.
  3. Upon explicit user approval, merge and push to `origin/refactoring/bug-fix` (STARS) and `origin/main` (Capstone-Frontend-Integration) with verified backup points.

---

## 2. Root Cause Investigation Summary

Full-stack codebase analysis across both **STARS** and **Capstone-Frontend-Integration** (`https://speedex-system.vercel.app/login`) identified **5 exact, interconnected root causes** that explain every symptom reported:

| # | Root Cause | Exact File & Lines | Observed Symptom |
| :-: | :--- | :--- | :--- |
| **RC-1** | **Unified Login ignores `requiresApproval` and redirects immediately with an empty token** | `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L203–205, L420–429, L687–697) | When STARS `POST /api/Auth/login` returns `200 OK` with `isSuccess: true, requiresApproval: true, accessToken: ""`, `LoginPage.tsx` treats it as an already-authenticated login (`authSuccess = true`), builds `sessionPayload` with `authToken: ''`, fires premature companion DMS/FOMS auth calls, and calls `redirectToSubsystem('stars', sessionPayload)`. Device 2 lands on `https://stars-two-chi.vercel.app/?role=...` with **no `token` and no `approvalRequestId`**, so STARS `bootstrapIncomingAuth()` returns `{ authenticated: false }` and Device 2 gets stuck on the STARS login page with no waiting screen and no polling loop. When Device 1 clicks **Approve Login**, nobody polls `/api/Auth/login-approval/status`, so Device 2 never receives tokens and never routes to its dashboard. |
| **RC-2** | **No backend cancellation endpoint — Device 2 "Back / Cancel" never syncs to Device 1** | `STARS/backend/Controllers/AuthController.cs`, `AuthService.cs`, `STARS/frontend/src/Pages/login_page/login.tsx` (L506–517) | Clicking **Cancel & Back to Login** on Device 2 only clears local React state (`setApprovalState(null)`). It never notifies the backend, so the `LoginApprovalRequest` stays `"Pending"` in PostgreSQL and `ILoginApprovalCache` until the full 120s TTL expires. Device 1's `LoginApprovalModal` (and `SessionsTab`) remains stuck open even after Device 2 cancels or closes the tab. |
| **RC-3** | **Device 1 approval modal poll interval is slow (5s) and does not sync clock drift** | `STARS/frontend/src/components/Auth/SessionTimeoutWatcher.tsx` (L38, L128–156), `STARS/backend/Models/DTOs/SessionDTOs.cs` | Device 1 polls `GET /api/Auth/pending-login-approvals` every 5s even while an approval modal is actively open, causing up to a 5s delay before dismissing a cancelled/expired request. Also, computing countdown purely from `new Date(expiresAt) - Date.now()` without server-derived `remainingSeconds` (or `serverTime`) can drift across devices with skewed system clocks. |
| **RC-4** | **Approval status polling shares strict `AuthRateLimit` (30 req/min)** | `STARS/backend/Controllers/AuthController.cs` (L253), `STARS/backend/Program.cs` (L285–297) | At 2–2.5s polling (24–30 req/min per device), a single retry or two employees behind the same office NAT IP can trip `AuthRateLimit` (HTTP 429) on `/api/Auth/login-approval/status`. Because frontend polling silently swallows errors in `catch {}`, Device 2 can silently miss the `"Approved"` response. |
| **RC-5** | **Stale pending requests from repeated login attempts & missing `pagehide` cleanup** | `STARS/backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L117–195), `STARS/frontend/src/Pages/login_page/login.tsx` | If Device 2 refreshes/retries login while an older `Pending` request exists from the same user/device, multiple overlapping pending modals can queue on Device 1. Also, closing the waiting tab does not fire a `keepalive` cancel beacon to expire the request on Device 1. |
| **RC-6** | **Per-session 15-minute idle timeout is defeated by passive background polls & unconditional 5-minute token refresh** | `STARS/backend/Middleware/SessionTimeoutMiddleware.cs` (L179–196), `AuthService.cs` (`RefreshTokenAsync` L613, `LogoutAsync` L531), `STARS/frontend/src/components/Auth/useSessionTimeout.ts` (L34, L117), `SessionTimeoutWatcher.tsx` | Although `SessionTimeoutMiddleware` tracks `LastActivityAt` per `UserSession` (`sid`) and only revokes the idle session, **3 bugs prevent true per-session 15-min idle logout**: (1) Passive background polls (`GET /api/Auth/pending-login-approvals` every 5s, `GET /api/Auth/sessions?sinceVersion=...` every 3s) hit `SessionTimeoutMiddleware` and overwrite `session.LastActivityAt = now` every 1 minute even when the user is completely AFK; (2) `useSessionTimeout.ts` calls `POST /api/Auth/refresh-token` every 5 minutes unconditionally, and `AuthService.RefreshTokenAsync` overwrites `session.LastActivityAt = now` without checking if that session has already been idle > 15 minutes; (3) Client-triggered inactivity logout calls `POST /api/Auth/logout` without passing `reason=inactivity`, so `SessionsTab` shows `"Signed Out"` instead of `"Expired"`. |
| **RC-7** | **Multi-session presence, revocation UX & sibling-tab sync gaps** | `AuthService.cs` (L534, L1079), `SessionTimeoutMiddleware.cs` (L151), `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L97–115), `useCentralSessionTimeout.ts` (L12–15), `STARS/frontend/src/components/Auth/useAuthSync.ts` (L8–12) | Four small alignment gaps: (1) `remainingActive` / `hasOtherActive` checks ignore `LastActivityAt >= inactivityCutoff`, allowing already-idle sessions to keep `User.LastActivityAt` marked `"Online"`; (2) `LoginPage.tsx` displays a green `"securely signed out"` banner when redirected with `reason=session_revoked` instead of a warning; (3) `useCentralSessionTimeout` on `/portal` clears `localStorage` on 15-min idle without notifying STARS `/api/Auth/logout?reason=inactivity` (when a STARS token exists); (4) `useAuthSync.ts` only checks `e.key === 'authToken'` and misses `e.key === null` fired by `localStorage.clear()` across sibling browser tabs. |

---

## 3. Target Performance-Optimal Architecture

### 3.1 Fixed End-to-End Unified Login Approval & Auto-Sync Sequence

```mermaid
sequenceDiagram
    participant D1 as Device 1 (STARS Dashboard)
    participant D2 as Device 2 (Unified Login: speedex-system.vercel.app/login)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (ILoginApprovalCache)
    participant DB as PostgreSQL

    D2->>API: POST /api/Auth/login (credentials + User-Agent)
    API->>DB: Verify credentials + detect >= 1 active UserSession
    API->>DB: Auto-expire any superseded Pending requests for same device + INSERT new LoginApprovalRequest (TTL=120s)
    API->>Cache: Set pending list for UserId & request snapshot (Status=Pending)
    API-->>D2: 200 OK { requiresApproval: true, approvalRequestId, approvalToken, approvalExpiresAt, serverTime }

    Note over D2: Stays on speedex-system.vercel.app/login!<br/>Left column transitions to "Waiting for Confirmation" view<br/>(Live synced countdown + "Cancel & Back to Login" button)<br/>NO premature companion auth, NO broken redirect to stars-two-chi!
    Note over D2: Polls POST /api/Auth/login-approval/status every 2.0s<br/>(0 DB queries while Pending -> < 0.5 ms from IMemoryCache)

    D1->>API: GET /api/Auth/pending-login-approvals (adaptive: 5s idle -> 2s while modal open)
    API->>Cache: Cache hit (0 DB queries)
    API-->>D1: 200 OK [ { requestId, deviceName, location, ipAddress, expiresAt, remainingSeconds } ]
    Note over D1: LoginApprovalModal pops up with synced countdown

    alt Device 1 clicks Approve Login
        D1->>API: POST /api/Auth/login-approval/{id}/approve
        API->>DB: Update Status = Approved
        API->>Cache: RemovePendingForUser + SetRequestStatus(Approved)
        API-->>D1: 200 OK (Modal closes, SessionsTab refreshes)
        D2->>API: POST /api/Auth/login-approval/status { requestId, approvalToken }
        API->>DB: Atomically mark Redeemed + INSERT UserSession (sid_2)
        API->>Cache: AddOrUpdateSession(sid_2) + BumpSessionsVersion
        API-->>D2: 200 OK { status: "Approved", auth: AuthResponseDTO(JWT_sid2, RT_2) }
        Note over D2: Completes companion DMS/FOMS auth (if multi-system), saves session,<br/>and AUTOMATICALLY routes to STARS Dashboard (or /portal if multi-system)!
    else Device 2 clicks "Cancel & Back to Login" (or closes tab)
        D2->>API: POST /api/Auth/login-approval/cancel { requestId, approvalToken } (keepalive: true)
        API->>DB: Update Status = Cancelled
        API->>Cache: RemovePendingForUser + SetRequestStatus(Cancelled)
        API-->>D2: 200 OK (Returns cleanly to login form)
        D1->>API: GET /api/Auth/pending-login-approvals (2s active poll, 0 DB queries)
        API->>Cache: Cache hit -> []
        API-->>D1: 200 OK []
        Note over D1: LoginApprovalModal AUTOMATICALLY dismisses & syncs SessionsTab!
    else 120s TTL Expires
        Note over D1,D2: Both countdowns reach 0 in sync (server-aligned remainingSeconds)<br/>Cache filters ExpiresAt <= UtcNow automatically (0 DB queries)<br/>D1 modal auto-closes; D2 returns to login form with expiry alert
    end
```

### 3.2 Performance & Security Optimizations Included
1. **Zero Premature Companion Auth Calls (`LoginPage.tsx`):** When `requiresApproval === true`, Unified Login no longer fires parallel DMS/FOMS login calls until AFTER Device 1 approves — saving up to 4 seconds of wasted network overhead and preventing unapproved companion sessions.
2. **Zero-DB-Idle & Zero-DB-Pending Polling (`ILoginApprovalCache`):**
   - `GET /api/Auth/pending-login-approvals`: 0 DB queries on idle (5s) and while modal is open (2s adaptive poll).
   - `POST /api/Auth/login-approval/status`: 0 DB queries while `Pending`, `Denied`, `Expired`, or `Cancelled`.
   - `POST /api/Auth/login-approval/cancel`: Single atomic DB update + immediate `IMemoryCache` eviction (`RemovePendingForUser` + `SetRequestStatus("Cancelled")`).
3. **Dedicated `ApprovalPollRateLimit` Policy (90 req/min per IP):** Prevents false HTTP 429 failures on legitimate 2-second approval status polling while keeping `AuthRateLimit` (30 req/min) strict on `/login` and `/email-verification/*`.
4. **Clock-Drift-Resilient Countdown Sync:** Include `remainingSeconds` (computed from server `DateTime.UtcNow`) on `PendingLoginApprovalDTO` and `LoginApprovalStatusResponseDTO` (plus `approvalExpiresAt` on `AuthResponseDTO`) so Device 1 and Device 2 always display synchronized remaining seconds regardless of client clock skew.
5. **Defensive Direct-STARS Handoff Support:** Even if a user logs in directly at `https://stars-two-chi.vercel.app/`, `login.tsx` also calls `POST /api/Auth/login-approval/cancel` on "Cancel & Back to Login" and `pagehide`, polls at 2.0s, and auto-routes straight to the user's dashboard upon approval.
6. **True Per-Session 15-Minute Idle Timeout Isolation (0 Extra DB Queries):**
   - Passive background polls (`X-Passive-Poll: true`, `/api/auth/pending-login-approvals`, `/api/auth/sessions?sinceVersion=...`) **validate** the caller's `sid` against the 15-minute idle threshold (from `IMemoryCache`, 0 DB queries while valid) **without** bumping `session.LastActivityAt`!
   - Only real user API calls and `GET /api/Auth/ping` (triggered by actual UI interaction in `useSessionTimeout.ts`) refresh that specific session's `LastActivityAt`.
   - `AuthService.RefreshTokenAsync` enforces the per-session 15-minute inactivity check before rotating a refresh token, and `useSessionTimeout.ts` stops firing heartbeat refreshes once the local user is idle.
   - When Device 2 idles for 15 minutes, **ONLY Device 2's `UserSession` is revoked (`RevokedReason = "InactivityTimeout"`)** and logged out; **Device 1 stays 100% logged in and unaffected**, and Device 1's `SessionsTab` immediately syncs Device 2's status to `Logged Out · Expired`.
7. **Zero-Table-Bloat, Server-Paginated Fullstack Sessions Log (`GET /api/Auth/sessions/logs`):**
   - Reuses existing `AuditLogs` (`Module == "Authentication"`, scoped strictly to JWT `userId` — zero BOLA/IDOR risk) with **true server-side pagination** (`?page=1&pageSize=10&search=&sinceVersion=`, `pageSize` clamped `1..50`), lightweight `.AsNoTracking()` column projection (skipping `OldValue`/`NewValue` blobs), and an idempotent composite index `IX_AuditLogs_UserId_Module_Timestamp ("UserId", "Module", "Timestamp" DESC)` so queries stay O(log N) as logs grow.
   - `SessionsVersion` cache short-circuiting (`?sinceVersion=`) guarantees **0 DB queries** when unchanged during polling.
   - Stages lightweight `AuditLog` entries on single-session logout and 15-minute inactivity expiry inside the existing `SaveChangesAsync()` transaction (**0 extra DB round-trips**).
   - Lazy-loaded in `SessionsTab.tsx` under a new **`Session Logs`** tab inside the existing Speedex OneUI `DataTable` with built-in pagination (`currentPage`, `totalPages`, `totalRecords`, `pageSize`, `pageSizeOptions: [10, 20, 50]`, `onPageChange`, `onPageSizeChange`) enabled for **both** the Sessions list and Session Logs, so initial load of the Sessions tab incurs **0 extra requests**.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Feature Branches & Baseline Capture
- [x] **Step 1: Create Backup Branches, Feature Branches & Record Pre-Fix Baselines**
  - **Actions:**
    1. In **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`):
       - Verify clean base on `origin/refactoring/bug-fix`.
       - Create & push backup branch `backup/refactoring-bug-fix-before-unified-login-approval-fix` from `origin/refactoring/bug-fix`.
       - Create & checkout feature branch `fix/unified-login-approval-sync` from `origin/refactoring/bug-fix`.
    2. In **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`):
       - Verify clean base on `origin/main`.
       - Create & push backup branch `backup/main-before-unified-login-approval-fix` from `origin/main`.
       - Create & checkout feature branch `fix/unified-login-approval-sync` from `origin/main`.
    3. Record baseline test counts across both repos:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test`

---

### Phase 2: STARS Backend — Cancellation Sync Endpoint, Auto-Expiry & Dedicated Polling Rate Limit
- [x] **Step 2: Add `POST /api/Auth/login-approval/cancel`, Clock-Synced `RemainingSeconds`, Stale-Pending Cleanup & `ApprovalPollRateLimit`**
  - **Repo & Branch:** STARS → `step-1-backend-approval-cancel-and-sync` (from `fix/unified-login-approval-sync`)
  - **Target Files:**
    - `[MODIFY] backend/Models/DTOs/SessionDTOs.cs`:
      - Add `public int RemainingSeconds { get; set; }` to `PendingLoginApprovalDTO`.
      - Add `public int? RemainingSeconds { get; set; }` to `LoginApprovalStatusResponseDTO`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs`:
      - Add `Task<ApiResponseDTO<bool>> CancelLoginApprovalAsync(Guid requestId, string approvalToken);`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/ILoginApprovalCache.cs`:
      - In `GetPendingForUser`, refresh each returned item's `RemainingSeconds` dynamically from `DateTime.UtcNow` so cached entries always report exact live remaining seconds with 0 DB queries.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - In `LoginAsync` (Device 2+ branch):
        - Gate the device-approval requirement on `allowedSystems.Contains("STARS")` so DMS-only (`AllowedSystems = "DMS"`) and FOMS-only (`AllowedSystems = "FOMS"`) accounts authenticating via STARS central identity are **never** required to pass a STARS approval modal they cannot access.
        - Before inserting a new `LoginApprovalRequest`, auto-expire any prior `Pending` requests for the same `(user.Id, deviceInfo.DeviceName)` and remove them from `_loginApprovalCache` so repeated login attempts never stack duplicate modals on Device 1.
      - Implement `CancelLoginApprovalAsync(Guid requestId, string approvalToken)`:
        - Verify `approvalToken` via SHA-256 + `ConstantTimeEquals` (`SEC-06`).
        - If request is `"Pending"`, mark `Status = "Cancelled"`, `RespondedAt = now`, stage `AuditLog`, `SaveChangesAsync()`, immediately call `_loginApprovalCache?.RemovePendingForUser(request.UserId, request.Id)` and `_loginApprovalCache?.SetRequestStatus(..., "Cancelled", ...)`.
        - Idempotent if already `"Cancelled"`, `"Expired"`, or `"Denied"`.
      - In `CheckLoginApprovalStatusAsync`: handle `"Cancelled"` in both cache fast-path and DB path (returning `{ Status = "Cancelled", Message = "Login request was cancelled." }`), and populate `RemainingSeconds` while `"Pending"`.
      - In `GetPendingLoginApprovalsAsync`: populate `RemainingSeconds` from `(int)Math.Max(0, Math.Ceiling((r.ExpiresAt - now).TotalSeconds))`.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Add `[AllowAnonymous] [HttpPost("login-approval/cancel")] [EnableRateLimiting("ApprovalPollRateLimit")]`.
      - Update `[HttpPost("login-approval/status")]` to `[EnableRateLimiting("ApprovalPollRateLimit")]`.
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`:
      - Exempt `/api/auth/login-approval/cancel` alongside `/api/auth/login-approval/status`.
    - `[MODIFY] backend/Program.cs`:
      - Register `ApprovalPollRateLimit` sliding-window rate limiter policy (90 requests/minute per IP, `SegmentsPerWindow = 6`, `QueueLimit = 10`).
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/MultiSessionApprovalFlowTests.cs`:
      - Add unit tests verifying:
        - `CancelLoginApprovalAsync` with valid token transitions `"Pending"` → `"Cancelled"`, immediately evicts from `GetPendingLoginApprovalsAsync` (cache hit, 0 stale modals), and causes `CheckLoginApprovalStatusAsync` to return `"Cancelled"`.
        - `CancelLoginApprovalAsync` with invalid token fails securely (constant-time hash check, `SEC-06`) and leaves pending request untouched.
        - Re-submitting login from the same device auto-expires prior pending request so Device 1 only sees 1 active modal.
        - DMS-only (`AllowedSystems = "DMS"`) and FOMS-only (`AllowedSystems = "FOMS"`) accounts bypass the STARS device-approval gate and log in immediately without requiring STARS approval.
        - `RemainingSeconds` is accurately computed and decrements dynamically from cache.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures).
    - Commit and merge `step-1-backend-approval-cancel-and-sync` into `fix/unified-login-approval-sync`.

- [x] **Step 3: Fix Per-Session 15-Minute Inactivity Timeout Isolation & Add Backend Sessions Log Endpoint (`GET /api/Auth/sessions/logs`)**
  - **Repo & Branch:** STARS → `step-2-backend-per-session-idle-timeout` (from `fix/unified-login-approval-sync`)
  - **Target Files:**
    - `[MODIFY] backend/Models/DTOs/SessionDTOs.cs`:
      - Add `SessionLogItemDTO` (`Id`, `EventType`, `Description`, `IpAddress`, `Timestamp`) and `SessionLogsResponseDTO` (`Version`, `Unchanged`, `Page`, `PageSize`, `TotalCount`, `TotalPages`, `Logs`).
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` & `[MODIFY] backend/Data/AppDbContext.cs`:
      - Add idempotent composite index `IX_AuditLogs_UserId_Module_Timestamp` on `AuditLogs ("UserId", "Module", "Timestamp" DESC)` for fast O(log N) paginated session-log queries.
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`:
      - Identify passive background polling requests via `X-Passive-Poll: true` header OR path `/api/auth/pending-login-approvals` OR `/api/auth/sessions` with `sinceVersion` query parameter.
      - Passive polls STILL validate `sid` presence and `(now - sessionLastActivityAt).TotalMinutes > InactivityTimeoutInMinutes` (revoking **only** that idle `UserSession`, staging an `AuditLog` entry `"Session expired due to inactivity on {DeviceName}"` in the same `SaveChangesAsync()`, evicting only `tokenSid` from `ISessionStateCache`, bumping `SessionsVersion`, and returning `401 SESSION_TIMEOUT`), but **skip** the `LastActivityAt = now` activity write so an idle tab can never keep itself alive indefinitely.
      - When checking `hasOtherActive` during timeout revocation, also require `s.LastActivityAt >= now.AddMinutes(-_sessionSettings.InactivityTimeoutInMinutes)` so already-idle sibling sessions don't keep `User.LastActivityAt` falsely `"Online"`.
      - Keep non-passive requests (normal API calls + `GET /api/Auth/ping` triggered by real user interaction) updating `sessionEntity.LastActivityAt` and `user.LastActivityAt` (throttled at 1 minute) identically to today.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs` & `AuthService.cs`:
      - Add `Task<ApiResponseDTO<SessionLogsResponseDTO>> GetSessionLogsAsync(Guid userId, int page = 1, int pageSize = 10, string? search = null, long? sinceVersion = null);`:
        - Short-circuits via `_sessionStateCache?.GetSessionsVersion(userId)` when `sinceVersion == currentVersion` (**0 DB queries**).
        - Clamps `page = Math.Max(1, page)` and `pageSize = Math.Clamp(pageSize, 1, 50)`.
        - Queries `AuditLogs.AsNoTracking()` strictly scoped to `l.UserId == userId && l.Module == "Authentication"` (with optional case-insensitive `search` over `Description`/`IpAddress`), computes `totalCount` + `totalPages`, and fetches only the requested page via `.OrderByDescending(l => l.Timestamp).Skip((page - 1) * pageSize).Take(pageSize)` projecting only the needed columns (never loading `OldValue`/`NewValue` blobs), mapping each entry to a clean `EventType` (`Login`, `Approval Requested`, `Approved`, `Denied`, `Cancelled`, `Revoked`, `Signed Out`, `Expired`, `Security`).
      - In `RefreshTokenAsync`: before rotating a `UserSession`'s refresh token, check `(now - session.LastActivityAt).TotalMinutes > InactivityTimeoutInMinutes`. If that specific session is idle > 15 minutes:
        - Revoke **only** that `UserSession` (`RevokedAt = now`, `RevokedReason = "InactivityTimeout"`), stage an `AuditLog` entry (`"Session expired due to inactivity on {DeviceName}"`), remove only `session.Id` from `ISessionStateCache`, bump `SessionsVersion`, and clear `User.RefreshToken`/`LastActivityAt`/`ActiveSessionId` **only** if no other active (non-idle) sessions remain (`SEC-08`).
        - Return failure (`"Session expired due to inactivity. Please log in again."`) so the idle device cannot silently resurrect its session via background token refresh while other active devices continue uninterrupted.
      - In `LogoutAsync(Guid userId, Guid? sessionId = null, string? reason = null)` (backward-compatible default `null`):
        - When `sessionId.HasValue`, set `session.RevokedReason = string.Equals(reason, "inactivity", StringComparison.OrdinalIgnoreCase) ? "InactivityTimeout" : "SignedOut"`, stage an `AuditLog` entry (`"Session expired due to inactivity on {DeviceName}"` or `"Signed out from {DeviceName}"`) in the same `SaveChangesAsync()`, revoking **only** that session while keeping all other devices logged in.
        - In both `LogoutAsync` and `RevokeSessionAsync`: filter `remainingActive` with `s.LastActivityAt >= now.AddMinutes(-InactivityTimeoutInMinutes)` and sync `user.LastActivityAt = remainingActive[0].LastActivityAt` when remaining active sessions exist (or clear `user.LastActivityAt = null` per `SEC-08` when none remain).
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Add `[Authorize] [HttpGet("sessions/logs")]` accepting `[FromQuery] int page = 1, [FromQuery] int pageSize = 10, [FromQuery] string? search = null, [FromQuery] long? sinceVersion = null` and calling `_authService.GetSessionLogsAsync(userId.Value, page, pageSize, search, sinceVersion)` (strictly scoped to JWT `userId` — zero BOLA risk).
      - In `Logout([FromQuery] string? reason = null)`: forward `reason` to `_authService.LogoutAsync(userId.Value, sessionId, reason)`.
      - In `RefreshToken`: when failure message indicates inactivity timeout, return `401 Unauthorized` with `{ message = result.Message, code = "SESSION_TIMEOUT" }` so frontend handlers recognize it cleanly.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/MultiSessionApprovalFlowTests.cs`:
      - Add unit tests verifying:
        - Passive poll (`X-Passive-Poll: true` / `/api/Auth/pending-login-approvals`) does **NOT** refresh `session.LastActivityAt`, and returns `401 SESSION_TIMEOUT` once `sid_2` exceeds 15 minutes while `sid_1` (active) continues returning `200 OK`.
        - `RefreshTokenAsync` rejects an idle `sid_2` (> 15 mins), revokes **only** `sid_2` (`RevokedReason = "InactivityTimeout"`), and leaves `sid_1` active and refreshable.
        - `LogoutAsync(userId, sid_2, "inactivity")` revokes **only** `sid_2` with `RevokedReason = "InactivityTimeout"` while `sid_1` remains logged in.
        - `GetSessionLogsAsync` returns only the authenticated user's session/auth audit events in reverse chronological order, enforces `page`/`pageSize` pagination (`TotalCount`, `TotalPages`, clamped bounds), filters by `search`, maps event types cleanly, and short-circuits with `Unchanged = true` (0 DB queries) when `sinceVersion` matches.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures).
    - Commit and merge `step-2-backend-per-session-idle-timeout` into `fix/unified-login-approval-sync`.

---

### Phase 3: Unified Login (`Capstone-Frontend-Integration`) — Waiting-for-Confirmation View, Cancel Sync & Automatic Post-Approval Routing
- [x] **Step 4: Implement Device Approval Waiting Screen, Cancel/Expiry Sync & Automatic Routing in `Capstone-Frontend-Integration`**
  - **Repo & Branch:** Capstone-Frontend-Integration → `step-3-unified-login-approval-waiting-and-routing` (from `fix/unified-login-approval-sync`)
  - **Target Files:**
    - `[MODIFY] Capstone-Frontend-Integration/src/pages/LoginPage.tsx`:
      - **Extract reusable post-auth completion helper** (`completeStarsLogin(data, starsCandidate, cleanId, password, abortController)`):
        - Runs bounded parallel companion DMS/FOMS authentication ONLY after a real `accessToken` is present (never before approval!).
        - Saves session (`saveAuthSession`), handles onboarding (`isPasswordChanged === false`), privacy notice (`hasAcceptedTerms === false`), single-system automatic redirect (`redirectToSubsystem(singleSubsystem, sessionPayload)` → routes directly into STARS Dashboard via `bootstrapIncomingAuth()`), or multi-system `/portal` navigation.
      - **Detect `data.requiresApproval === true` in `handleSubmit` (Strictly Optional / Response-Driven):**
        - Trigger the waiting view **ONLY** when `data.requiresApproval === true && data.approvalRequestId && data.approvalToken` is explicitly returned by the backend. Standard token responses (STARS first-device login, DMS-only, FOMS-only, or any system not returning `requiresApproval: true`) follow the exact existing immediate login & routing path untouched.
        - Leave DMS fallback login (Path #2) and FOMS fallback login (Path #3) in `LoginPage.tsx` **completely unchanged** so DMS and FOMS logins are never required or forced to use device approval (they remain free to optionally adopt the same response contract later if desired).
        - When `requiresApproval === true` IS returned: do **NOT** set `authSuccess = true`, do **NOT** call companion systems, and do **NOT** redirect to `stars-two-chi.vercel.app`.
        - Save `pendingApproval` state: `{ requestId, approvalToken, expiresAt, remainingSeconds, approvalBaseUrl: candidate, cleanId }` (storing `password` only in a transient in-memory ref cleared immediately on completion/cancel/unmount so companion DMS/FOMS auth works after approval for multi-system accounts, never persisted to storage!).
        - Render the **Waiting for Confirmation** view cleanly inside `.login-card-form` (preserving the exact 2-column `.login-unified-card` layout and right-column illustration):
          - Speedex badge (`DEVICE VERIFICATION`), title `"Waiting for Confirmation"`, clear instruction `"Check your active signed-in device and approve this login request."`
          - Animated Speedex teal waiting indicator (`Loader2` + `ShieldCheck`)
          - Live server-synchronized countdown pill (`Request expires in XXs`)
          - **"Cancel & Back to Login"** button (`ArrowLeft`) that calls `POST ${approvalBaseUrl}/api/Auth/login-approval/cancel` with `{ requestId, approvalToken }` (`keepalive: true`), clears transient state, and returns cleanly to the login form (with optional `"Back to Home"` still in the header).
        - **Poll `POST ${approvalBaseUrl}/api/Auth/login-approval/status` every `2000ms`:**
          - On `status === 'Approved'` with `payload.auth`: stop polling, clear `pendingApproval`, and invoke `completeStarsLogin(payload.auth, ...)` so Device 2 **automatically routes directly to its STARS Dashboard (or `/portal` for multi-system accounts)** with zero user clicks!
          - On `status === 'Denied'`, `'Expired'`, or `'Cancelled'`: stop polling, clear `pendingApproval`, return to the login form, and display a clear `.alert-banner` message.
        - **Automatic `pagehide` / unmount cancellation:** Fire `fetch(..., { method: 'POST', keepalive: true })` to `/api/Auth/login-approval/cancel` if the user closes the tab or navigates away while waiting, so Device 1's approval modal automatically expires/dismisses in sync.
      - **Handle `reason === 'session_revoked'` & `reason === 'session_terminated'` in SLO banner:** Show an accurate warning `.alert-banner` (`"This session was revoked from another device. Please sign in again."` / `"Your session was ended. Please sign in again."`) instead of falling through to the green `"securely signed out"` message.
    - `[MODIFY] Capstone-Frontend-Integration/src/hooks/useCentralSessionTimeout.ts`:
      - On 15-minute `/portal` idle timeout, if a STARS token is present (`session?.systemTokens?.stars?.token`), fire a best-effort `keepalive: true` `POST ${starsApi}/api/Auth/logout?reason=inactivity` before clearing `localStorage` so only that device's STARS session is cleanly marked `Expired` (strictly skipped for DMS-only and FOMS-only sessions).
    - `[MODIFY] Capstone-Frontend-Integration/src/pages/LoginPage.css`:
      - Add clean, responsive styles for `.approval-waiting-view`, `.approval-badge`, `.approval-spinner-box`, `.approval-spinner-ring`, `.approval-timer-bar`, and `.approval-cancel-btn` strictly matching `LoginPage.css` tokens (`#0B1437`, `#00776D`, `#00A99D`, `#F8FAFC`, `#CBD5E1`, `Montserrat`, `Inter`).
    - `[MODIFY] Capstone-Frontend-Integration/tests/auth-routing-and-proxy.test.mjs`:
      - Add unit tests verifying:
        - `requiresApproval: true` response does NOT trigger premature `redirectToSubsystem` or empty-token session save.
        - Standard DMS-only, FOMS-only, and non-approval STARS responses (without `requiresApproval: true`) bypass the waiting view and route immediately with zero behavioral regression.
        - Approval status transitions (`Pending` → `Approved` triggers post-approval routing; `Denied` / `Expired` / `Cancelled` returns to login form with error).
        - Cancel flow invokes `/api/Auth/login-approval/cancel` payload contract.
  - **Verification:**
    - `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (100% pass).
    - `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 TypeScript/Vite errors).
    - Commit and merge `step-3-unified-login-approval-waiting-and-routing` into `fix/unified-login-approval-sync`.

---

### Phase 4: STARS Frontend — Cancel Sync, Adaptive Modal Sync, Passive-Poll Headers & Per-Session Idle Timeout Hardening
- [x] **Step 5: Sync Device 1 `SessionTimeoutWatcher` / `SessionsTab`, Harden `useSessionTimeout` & Upgrade Device 2 `login.tsx`**
  - **Repo & Branch:** STARS → `step-4-stars-frontend-approval-and-idle-sync` (from `fix/unified-login-approval-sync`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx`:
      - Wire **"Cancel & Back to Login"** button to call `POST /api/Auth/login-approval/cancel` (with `{ requestId, approvalToken }`) before resetting `approvalState`, so Device 1's modal immediately dismisses.
      - Add `pagehide` listener while `approvalState` is active to send `keepalive: true` cancel request if the user closes/navigates away from the waiting screen.
      - Tighten `APPROVAL_STATUS_POLL_MS` from `2500ms` to `2000ms` (0 DB queries via `IMemoryCache`) and handle `status === 'Cancelled'` cleanly.
      - Sync countdown from server `remainingSeconds` (when returned) + `expiresAt` to eliminate client clock skew.
      - Add incoming URL hash/query guard: if `approvalRequestId` and `approvalToken` are ever passed in the URL, automatically enter `approvalState` instead of stranding the user on the login form.
    - `[MODIFY] frontend/src/components/Auth/SessionTimeoutWatcher.tsx`:
      - Send `X-Passive-Poll: true` (alongside `X-Heartbeat: true`) on `GET /api/Auth/pending-login-approvals` so background approval polling never resets `LastActivityAt` on an idle device.
      - Handle `401 SESSION_REVOKED` / `SESSION_TIMEOUT` from `pending-login-approvals` via `notifySessionSuperseded` (strictly gated on `isDeviceLoggedIn()`).
      - Use adaptive polling: `5000ms` when idle (`pendingApprovals.length === 0`) and `2000ms` while an approval modal is actively displayed (`pendingApprovals.length > 0`) — both hit `IMemoryCache` with **0 DB queries** — so cancellation or expiry from Device 2 auto-dismisses Device 1's modal within ~2 seconds.
      - Compute countdown using server-synced `remainingSeconds` baseline (anchored at response timestamp) so Device 1 and Device 2 timers expire in exact lockstep.
      - When a previously active approval disappears from the server response (cancelled/expired by Device 2), dispatch `stars:session-approval-responded` so `SessionsTab` also syncs instantaneously.
    - `[MODIFY] frontend/src/components/Auth/useSessionTimeout.ts`, `[MODIFY] frontend/src/components/Auth/authRedirect.ts` & `[MODIFY] frontend/src/components/Auth/useAuthSync.ts`:
      - Gate `pingBackend`, `refreshToken`, and inactivity `logout` on `isDeviceLoggedIn()` so logged-out/public routes never run idle timers or pings.
      - Track `lastActivityTimestamp` on real UI events; skip the 5-minute `refreshToken` heartbeat if `Date.now() - lastActivityTimestamp >= INACTIVITY_TIMEOUT` so an idle device never silently refreshes its own token.
      - In `performLogout`, pass `?reason=inactivity` to `POST /api/Auth/logout` when `options?.reason === 'inactivity'` so Device 1's `SessionsTab` records `"Expired"` (and only the idle device's session is logged out).
      - In `useAuthSync.ts`, also handle `e.key === null && !localStorage.getItem('authToken')` (fired by `localStorage.clear()`) so sibling tabs in the same browser log out cleanly together.
    - `[MODIFY] frontend/src/components/SessionsTab/SessionsTab.tsx` & `[MODIFY] frontend/src/components/SessionsTab/SessionsTab.css`:
      - Send `X-Passive-Poll: true` on silent background `GET /api/Auth/sessions?sinceVersion=...`, `GET /api/Auth/sessions/logs?sinceVersion=...`, and `GET /api/Auth/pending-login-approvals` polls so viewing the Sessions tab while AFK does not prevent the 15-minute idle timeout.
      - Anchor pending approval countdown to server-synced `remainingSeconds` so the Pending Approvals section expires in exact sync with the modal and Device 2.
      - **Add "Session Logs" Tab & Always-On Pagination inside `SessionsTab` (Strict Speedex OneUI Fidelity):**
        - Extend `SessionFilterTab` with `'logs'` (`All` | `Logged In` | `Logged Out` | **`Session Logs`**) directly in the existing Speedex OneUI `DataTable` tab bar (keeping all existing KPI cards, toolbar refresh button, search bar, and responsive styling).
        - Wire Speedex OneUI `DataTable` pagination props (`currentPage`, `totalPages`, `totalRecords`, `pageSize`, `pageSizeOptions={[10, 20, 50]}`, `onPageChange`, `onPageSizeChange`) for **both** the Sessions list (client-side slice over bounded sessions) and **Session Logs** (true server-side pagination with `page`/`pageSize` + 300ms debounced `search` query), resetting `currentPage` to `1` on tab/search/pageSize change.
        - Lazy-load `GET /api/Auth/sessions/logs?page=...&pageSize=...&search=...` when the user switches to `Session Logs` (and sync incrementally via `?sinceVersion=` while on the tab — 0 DB queries when unchanged, 0 extra requests on initial default load).
        - Render `DataTable<SessionLogItem>` with columns: **Event** (color-coded `<StatusBadge />`: `Login`, `Approved`, `Denied`, `Cancelled`, `Revoked`, `Signed Out`, `Expired`, `Approval Requested`), **Details** (human-readable description), **IP Address** (monospace `--fm` or `—`), and **Timestamp** (`formatDateTime`).
    - `[MODIFY] frontend/src/test/SessionsTab.test.tsx`:
      - Add Vitest tests verifying switching to the **Session Logs** tab fetches paginated `GET /api/Auth/sessions/logs?page=1&pageSize=10`, renders event badges, descriptions, IP addresses, timestamps, and pagination controls (`onPageChange` / `onPageSizeChange`), paginates the Sessions list cleanly, and sends `X-Passive-Poll: true` on silent polls.
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx`:
      - Add Vitest tests verifying:
        - Clicking **Cancel & Back to Login** in `login.tsx` calls `POST /api/Auth/login-approval/cancel` with `{ requestId, approvalToken }`.
        - Device 2 `login.tsx` automatically routes to dashboard upon `"Approved"` and returns to login form on `"Cancelled"`.
        - Device 1 `SessionTimeoutWatcher` sends `X-Passive-Poll: true`, automatically dismisses `LoginApprovalModal` when subsequent poll returns `[]` (Device 2 cancelled or expired), and triggers `"Session Expired"` modal on `401 SESSION_TIMEOUT` when logged in.
        - `useSessionTimeout` skips `refreshToken` when idle past `INACTIVITY_TIMEOUT` and does not fire timers when logged out.
  - **Verification:**
    - `npm --prefix frontend test` (100% pass).
    - `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    - Commit and merge `step-4-stars-frontend-approval-and-idle-sync` into `fix/unified-login-approval-sync`.

---

### Phase 5: Full Regression, Security Audit & Performance Verification
- [ ] **Step 6: Run Full Regression Suites, Security Audit (`scripts/generate-security-audit-pdf.mjs`) & Performance Benchmarks (`scripts/perf-test-runner.mjs`)**
  - **Repo & Branch:** STARS → `step-5-regression-security-and-perf-verification` (from `fix/unified-login-approval-sync`)
  - **Actions:**
    1. **STARS Backend Regression & Release Build:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures).
    2. **STARS Frontend Regression & Production Build:**
       - `npm --prefix frontend test` (100% pass, 0 failures).
       - `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    3. **Capstone-Frontend-Integration Regression & Production Build:**
       - `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (100% pass, 0 failures).
       - `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 TypeScript/Vite errors).
    4. **Security Audit Verification:**
       - Run `node scripts/generate-security-audit-pdf.mjs` and confirm **21/21 security domains** pass (`SEC-06`, `SEC-08`, `SEC-09`, `SEC-17`, `SEC-20` all verified compliant, 0 vulnerabilities).
       - Verify `POST /api/Auth/login-approval/cancel` requires constant-time SHA-256 verification of the 256-bit `approvalToken` (`SEC-06`) and is rate-limited (`ApprovalPollRateLimit`).
    5. **Performance Verification:**
       - Run `node scripts/perf-test-runner.mjs` and compare against baselines in `docs/STARS_Performance_Test_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Benchmark_Report.pdf`.
       - Verify 0 DB queries on idle `pending-login-approvals` and `Pending` `login-approval/status` polling, `< 1 ms` cache eviction on cancel, and elimination of premature DMS/FOMS companion auth latency during approval-required unified logins.
    6. **End-to-End Verification Checklist:**
       - Device 2 logs in via Unified Login (`speedex-system.vercel.app/login`) while Device 1 is active → Device 2 stays on Unified Login and shows **Waiting for Confirmation** screen (does NOT jump to `stars-two-chi.vercel.app/`).
       - Device 1 approves → Device 2 receives tokens within ~2s and **automatically routes** straight to the STARS Dashboard (or `/portal` for multi-system accounts).
       - Device 2 clicks **Cancel & Back to Login** (or closes tab) → returns to login form AND Device 1's approval modal **automatically dismisses/expires** within ~2s.
       - 120s timer expires without action → both Device 1 modal and Device 2 waiting view expire in sync.
       - DMS-only and FOMS-only accounts logging in via Unified Login (`speedex-system.vercel.app/login`) authenticate and route straight to DMS / FOMS with zero approval interruption (optional/non-mandatory).
       - Per-session 15-minute idle isolation: Device 2 idles for 15 minutes while Device 1 remains active → **only Device 2** is logged out (`SESSION_TIMEOUT` / `InactivityTimeout`), **Device 1 stays logged in**, and Device 1's `SessionsTab` automatically updates Device 2's status to `Logged Out · Expired`.
       - Sessions Log: Switching to the **Session Logs** tab on the Sessions page displays the user's chronological authentication & session activity (`Login`, `Approval Requested`, `Approved`, `Denied`, `Cancelled`, `Revoked`, `Signed Out`, `Expired`) with device details, IP address, and timestamps, scoped strictly to the logged-in user.
    7. Commit and merge `step-5-regression-security-and-perf-verification` into `fix/unified-login-approval-sync`.

---

### Phase 6: Plan Archival, Comprehensive Report & Gated Promotion to Production
- [ ] **Step 7: Archive Plan, Generate Comprehensive Report & Promote to Production Branches (Upon User Approval)**
  - **Repo & Branch:** STARS → `step-6-archive-and-report` (from `fix/unified-login-approval-sync`)
  - **Actions:**
    1. Mark all steps `[x]` in this plan and archive it to `docs/archive/plans/unified-login-approval-sync-fix.md`.
    2. Create comprehensive report at `docs/reports/UNIFIED_LOGIN_APPROVAL_SYNC_FIX_REPORT.md` including:
       - Root cause breakdown & before-vs-after flow comparison
       - Complete inventory of created/modified files across **STARS** and **Capstone-Frontend-Integration**
       - Regression test results (STARS Backend, STARS Frontend, Capstone-Frontend-Integration)
       - Security audit results (21/21 domains)
       - Performance benchmark results & latency improvements
    3. Commit and merge `step-6-archive-and-report` into `fix/unified-login-approval-sync`.
    4. **Gated Promotion (only after explicit user approval):**
       - Merge `fix/unified-login-approval-sync` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix` (STARS, with verified backup `backup/refactoring-bug-fix-before-unified-login-approval-fix`).
       - Merge `fix/unified-login-approval-sync` into `main` and push to `origin/main` (Capstone-Frontend-Integration, with verified backup `backup/main-before-unified-login-approval-fix`).
