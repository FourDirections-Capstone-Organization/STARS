# Implementation Plan: Multi-Session Support, Device Login Approval Flow & Active Sessions Management

**Status:** IN PROGRESS (Phase 1, Phase 2, Phase 3, Phase 4, Phase 5 & Phase 6 Complete)  
**Target Architecture:** Multi-Session `UserSessions` + Cache-First `ISessionStateCache` Snapshot + Real-Time Cache-Backed Device Login Approval Flow + Speedex OneUI **Sessions** Tab across all 3 Dashboards  
**Scope:** Fullstack (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`)

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-multi-session-approval` | `feature/multi-session-login-approval` | `step-1-*` .. `step-8-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or modifying any source code.
- **Strictly True to Speedex OneUI Design System:** Every new UI element (Waiting-for-Approval view inside `login.tsx`, `LoginApprovalModal` in `SessionTimeoutWatcher.tsx`, and the new `SessionsTab` page + sidebar tab across all 3 dashboards) MUST reuse existing Speedex OneUI tokens from `frontend/src/global.css` (`--teal`, `--navy`, `--sidebar-bg`, `--s0`–`--s3`, `--tp`/`--ts`/`--tt`/`--tm`, `--ok`/`--warn`/`--err`/`--info`, `--fh`/`--fb`/`--fm`, `--r-sm`/`--r-md`, `--sh1`–`--sh4`) and existing shared components (`Sidebar`, `GlobalHeader`, `StatusCard`, `DataTable`, `StatusBadge`, `ConfirmationModal`, `EmptyState`, `ErrorBanner`, `useToast`).
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or NPM packages** (use built-in `IMemoryCache`, `IHttpClientFactory`, `System.Security.Cryptography`, a lightweight zero-dependency `DeviceInfoParser`, and existing `lucide-react` / `@tabler/icons-webfont`).
  - **No SignalR / WebSocket infrastructure bloat:** STARS currently uses stateless HTTP + `ARR Affinity = false` on Azure App Service. Using `IMemoryCache`-backed lightweight polling (`0` PostgreSQL queries when idle) gives sub-millisecond server cost and works reliably across stateless load-balanced instances without sticky sessions.
- **Preserve All 21 Security Audit Controls (`SEC-01` – `SEC-21`):**
  - `SEC-06`: SHA-256 hash every `UserSession.RefreshTokenHash` and `LoginApprovalRequest.ApprovalTokenHash` at rest; **never** store plaintext JWTs or refresh tokens in the database.
  - `SEC-08`: Keep `SessionTimeoutMiddleware` null-`LastActivityAt` termination intact (when all sessions are revoked or last session logs out, `User.LastActivityAt = null`).
  - `SEC-09`: Never leak whether an account exists or has active sessions before password verification succeeds.
  - `SEC-17` & `SEC-20`: Changing password, resetting password, completing onboarding, or deactivating a user immediately revokes **all** `UserSessions`, denies all pending `LoginApprovalRequests`, clears `User.RefreshToken`/`LastActivityAt`/`ActiveSessionId`, and invalidates `ISessionStateCache`.
- **Git Branching Discipline:**
  - Branch cleanly from `origin/refactoring/bug-fix`.
  - Create and push backup branch `backup/refactoring-bug-fix-before-multi-session-approval` before any code edits.
  - Work on `feature/multi-session-login-approval` using one isolated step branch per step (`step-N-<short-name>`), merging each step back into the feature branch only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification and receive explicit user approval.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, keep the current diff intact, write a concise failure report with error logs and root cause, and present it to the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Archival & Comprehensive Reporting:** Once all phases pass verification and every step is checked off:
  1. Archive this plan to `docs/archive/plans/multi-session-login-approval.md`.
  2. Create a comprehensive report at `docs/reports/MULTI_SESSION_LOGIN_APPROVAL_REPORT.md` including all created/modified files, regression test results, security audit results (21/21 domains), and before-vs-after performance benchmarks.
  3. Push to `origin/refactoring/bug-fix` with verified backup point `backup/refactoring-bug-fix-before-multi-session-approval` upon user approval.

---

## 2. Root Cause & Architectural Feasibility Analysis

### 2.1 Current Single-Session Architecture (Why Multi-Session Is Not Yet Supported)
Scanning the current codebase (`User.cs`, `AuthService.cs`, `SessionTimeoutMiddleware.cs`, `ISessionStateCache.cs`, `SessionTimeoutWatcher.tsx`, `sessionSuperseded.ts`, `main.tsx`, `useSessionTimeout.ts`) reveals:

| # | Current Limitation | Exact Location | Why It Blocks Our Target UX |
| :-: | :--- | :--- | :--- |
| **MS-1** | **Single-Slot Session Columns on `Users`** | `backend/Models/User.cs` (L94–99) | Only 1 `RefreshToken`, 1 `RefreshTokenExpiry`, 1 `ActiveSessionId`, and 1 `LastActivityAt` exist per user. A second login overwrites the first device's session ID and refresh token. |
| **MS-2** | **Unconditional Auto-Kick on Second Login** | `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L91–105), `SessionTimeoutMiddleware.cs` (L98–111), `SessionTimeoutWatcher.tsx` (L15–85) | Logging in on Device 2 immediately rotates `ActiveSessionId`, forcing `401 SESSION_SUPERSEDED` on Device 1 and triggering the 10-second auto-logout countdown modal instead of asking Device 1 to **Approve** or **Deny**. |
| **MS-3** | **No Device Metadata or Approximate Location Tracking** | `backend/Controllers/AuthController.cs` (L25–32), `AuthService.cs` (L54–131) | Only `ipAddress` is passed to `LoginAsync` for `AuditLog`; `User-Agent` (device/OS/browser) and approximate location are never parsed or stored. |
| **MS-4** | **No Per-Session Revocation or Sessions UI** | `backend/Controllers/AuthController.cs`, `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx` | Users have no way to view active devices or selectively revoke a compromised/unattended session while staying logged in on their current device. |

### 2.2 Multi-Session Feasibility Verdict
**Supported cleanly with zero breaking changes.** By introducing two small, indexed tables (`UserSessions` and `LoginApprovalRequests`) while keeping `User.LastActivityAt`, `User.RefreshToken`, and `User.ActiveSessionId` synchronized for backward compatibility:
- Existing `"Online"` / `"Offline"` presence indicators in `UserService.cs` and `AuthService.GetCurrentUserAsync` continue working untouched.
- Existing `SEC-08`, `SEC-17`, and `SEC-20` static checks in `scripts/generate-security-audit-pdf.mjs` and existing unit tests (`SessionRevocationSecurityTests`, `LoginPerformanceOptimizationTests`) continue passing untouched.
- Legacy JWTs without a `sid` claim remain gracefully handled.

---

## 3. Target Performance-Optimal Architecture

### 3.1 End-to-End Multi-Session & Login Approval Flow

```mermaid
sequenceDiagram
    participant D1 as Device 1 (Active Session)
    participant D2 as Device 2 (Logging In)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (Session & Approval Cache)
    participant DB as PostgreSQL (UserSessions + LoginApprovalRequests)

    Note over D1,Cache: Device 1 polls GET /api/Auth/pending-login-approvals every 5s (tab visible)<br/>Hits IMemoryCache ONLY -> 0 DB queries when idle!

    D2->>API: POST /api/Auth/login (credentials + User-Agent)
    API->>DB: Verify credentials + check active UserSessions count (> 0)
    API->>DB: INSERT LoginApprovalRequest (Status=Pending, TTL=120s, SHA256(approvalToken))
    API->>Cache: Set pending approval entry for UserId & RequestId
    API-->>D2: 200 OK { requiresApproval: true, approvalRequestId, approvalToken, approvalExpiresAt }
    Note over D2: Login Card transitions to "Waiting for Approval" screen<br/>Polls POST /api/Auth/login-approval/status every 2.5s (hits Cache while Pending)

    D1->>API: GET /api/Auth/pending-login-approvals
    API->>Cache: Cache hit -> returns pending Device 2 metadata (Device Name, Location, IP, TTL)
    API-->>D1: 200 OK [ { requestId, deviceName, location, ipAddress, expiresAt } ]
    Note over D1: LoginApprovalModal pops up with [Approve Login] and [Deny]

    alt Device 1 clicks Approve
        D1->>API: POST /api/Auth/login-approval/{requestId}/approve
        API->>DB: Update LoginApprovalRequest Status = Approved (atomic)
        API->>Cache: Update request status = Approved, clear pending flag
        API-->>D1: 200 OK (Device 1 stays logged in!)
        D2->>API: POST /api/Auth/login-approval/status { requestId, approvalToken }
        API->>DB: Atomically mark Redeemed + INSERT new UserSession (sid_2) + Stage AuditLog
        API->>Cache: Update UserSessionCacheSnapshot (now contains sid_1 AND sid_2)
        API-->>D2: 200 OK { status: "Approved", auth: AuthResponseDTO(JWT_sid2, RT_2) }
        Note over D1,D2: BOTH Device 1 and Device 2 operate concurrently!
    else Device 1 clicks Deny
        D1->>API: POST /api/Auth/login-approval/{requestId}/deny
        API->>DB: Update LoginApprovalRequest Status = Denied
        API->>Cache: Update request status = Denied, clear pending flag
        API-->>D1: 200 OK
        D2->>API: POST /api/Auth/login-approval/status { requestId, approvalToken }
        API-->>D2: 200 OK { status: "Denied", message: "Login request was denied." }
    end
```

### 3.2 Instant Session Revocation Flow (from Sessions Tab)

```mermaid
flowchart LR
    U["Device 1: Sessions Tab<br/>Clicks 'Revoke' on Device 2"] --> API["DELETE /api/Auth/sessions/{sessionId}"]
    API --> DB["Update UserSessions SET RevokedAt = NOW(), RevokedReason = 'UserRevoked'<br/>+ Stage AuditLog (1 SaveChangesAsync)"]
    DB --> CACHE["Immediately update/evict ISessionStateCache for userId<br/>(removes sid_2 from ActiveSessions map)"]
    CACHE --> D2["Device 2 next API call or /api/Auth/ping"]
    D2 --> MW["SessionTimeoutMiddleware<br/>O(1) Cache lookup: sid_2 NOT in ActiveSessions"]
    MW --> REJECT["Instant HTTP 401 { code: 'SESSION_REVOKED' }<br/>If Device 2 is currently logged in (has authToken):<br/>Shows 10s Countdown Logout Modal -> clears storage & redirects to Login<br/>(Never shown if device is already logged out)"]
```

### 3.3 Performance Optimization Design Highlights
1. **Single-Key Multi-Session Cache Snapshot (`ISessionStateCache`):**
   - Key: `auth:sessions:{userId}` (60s TTL) → immutable `UserSessionCacheSnapshot(bool IsActive, bool IsDeactivated, DateTime? LastActivityAt, Guid? LegacyActiveSessionId, IReadOnlyDictionary<Guid, DateTime> ActiveSessions)`.
   - Hot-path `SessionTimeoutMiddleware` executes **1 `IMemoryCache.TryGetValue` call (`0` PostgreSQL queries)** and performs an **O(1)** dictionary lookup for the JWT's `sid` claim.
   - Instant revocation: revoking a session removes its `sid` from the cached snapshot immediately (or invalidates `userId`), so revocation takes effect in **< 1 ms** without waiting for cache TTL expiration.
2. **Zero-DB-Idle Login Approval Cache (`ILoginApprovalCache`):**
   - Tracks pending approval metadata per `userId` and per `requestId` in `IMemoryCache` (120s TTL matching request expiry).
   - `GET /api/Auth/pending-login-approvals` (polled every 5s only while `document.visibilityState === 'visible'`) returns `200 []` directly from memory in **< 0.5 ms** with **0 DB queries** whenever no second device is attempting to log in.
   - `POST /api/Auth/login-approval/status` (polled every 2.5s by Device 2) also reads `Pending` state from memory with **0 DB queries** until Device 1 approves/denies or TTL expires.
3. **Non-Blocking, Cached Approximate Geolocation (`IIpLocationResolver`):**
   - Fast-path 1: Check reverse-proxy headers (`CF-IPCountry`, `X-Vercel-IP-City`/`X-Vercel-IP-Country`, `X-AppEngine-City`).
   - Fast-path 2: Detect private/loopback IPs (`127.0.0.1`, `::1`, `10.*`, `172.16–31.*`, `192.168.*`) → `"Local Network"` (**0 ms**, **0 network calls**).
   - Fast-path 3: Check `IMemoryCache` (`geo:ip:{ip}`, 24h TTL).
   - Cache miss only: Lightweight `IHttpClientFactory` GET to `http://ip-api.com/json/{ip}?fields=status,city,regionName,country` with a strict **800 ms timeout** and graceful fallback to `"Approximate location unavailable"`, guaranteeing `POST /api/Auth/login` latency never regresses even if external geolocation is unreachable.
4. **Zero-Dependency Device Parser (`DeviceInfoParser`):**
   - Pure C# static parser over the `User-Agent` header producing clean human-readable labels (e.g., `"Chrome on Windows"`, `"Edge on Windows"`, `"Safari on iPhone"`, `"Chrome on Android"`, `"Firefox on macOS"`) plus `DeviceType` (`Desktop` / `Mobile` / `Tablet`).
5. **Single-Atomic-Save Persistence:**
   - First-device login, approval redemption, and session revocation each execute in **1 `SaveChangesAsync()`** with staged `AuditLog` entries.
6. **Instant Sessions Status Sync (`SessionsVersion` Counter in `ISessionStateCache`):**
   - Maintain a lightweight per-user monotonic `SessionsVersion` (`long`) in `ISessionStateCache` that increments immediately on every login, approval redemption, logout, revoke, or inactivity expiry.
   - `GET /api/Auth/sessions?sinceVersion={v}` checks `SessionsVersion` in `IMemoryCache` first: if unchanged, returns `200 { unchanged: true, version: v }` in **< 0.5 ms with 0 DB queries**; the instant another device logs in, logs out, or is revoked, `SessionsVersion` increments and the **Sessions** page automatically syncs the updated `"Logged In"` / `"Logged Out"` statuses within ~2–3 seconds (and instantaneously on local Revoke/Approve actions).

### 3.4 Frontend UI & Speedex OneUI Design Alignment Plan

| UI Surface | Exact Placement | Speedex OneUI Components & Tokens Used |
| :--- | :--- | :--- |
| **Sidebar "Sessions" Tab** | Under the existing **`General`** (`ti ti-settings`) sidebar group in all 3 dashboards: `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, and `OpEmployee_Dashboard.tsx` (URL `?tab=sessions`, header title `"Sessions"`). | Existing `Sidebar` (`navGroups`), `GlobalHeader` (`title`, `breadcrumbs`), `NavTab` union. |
| **Sessions Management Page (`SessionsTab`)** | Shared reusable component `frontend/src/components/SessionsTab/SessionsTab.tsx` + `SessionsTab.css` rendered when `activeTab === 'sessions'`. | `<StatusCard />` KPI row (`Logged In Sessions`, `Logged Out Sessions`, `Pending Approvals`); filter pills (`All`, `Logged In`, `Logged Out`); `<DataTable />` / card rows displaying **Device Name**, **Approximate Location** (`MapPin` + City/Region/Country or `Local Network` + IP), **Status** (`<StatusBadge />` green `"Logged In"` vs. neutral `"Logged Out"` synced instantaneously via `SessionsVersion` + optimistic updates), timestamps, and **Revoke** (`<ConfirmationModal variant="danger" />`) for logged-in non-current devices; `<EmptyState />`, `<ErrorBanner />`, `useToast()`. |
| **Device 1 Login Approval Modal (`LoginApprovalModal`)** | Mounted globally inside `SessionTimeoutWatcher.tsx` for incoming new-device login requests (Device 1 stays logged in — no auto-logout timer). | Styled with `global.css` tokens (`--s0`, `--border`, `--tp`, `--ts`, `--teal`, `--teal-hover`, `--err`, `--warn-bg`, `--fm`, `--r-md`, `--sh4`). Shows Device Name, Browser/OS, Approximate Location, IP Address, live expiration countdown (`expiresAt`), **Approve Login** (teal primary) and **Deny** (danger) buttons. |
| **Countdown Logout Modal (`SessionRevokedModal` — Existing Timer Modal)** | Mounted globally inside `SessionTimeoutWatcher.tsx`. Triggered **ONLY** when the session is explicitly **revoked** (`SESSION_REVOKED`) or **expired** (`SESSION_TIMEOUT` / `SESSION_EXPIRED`), and **ONLY** if the device is currently logged in (`!!localStorage.getItem('authToken')`, not on a public/logged-out route, and not during a voluntary logout). **Never shown when already logged out** or on new-device login requests. | Preserves the existing Speedex OneUI countdown modal (`SessionSupersededModal.css`) with dynamic title/message (`"Session Revoked"` / `"Session Expired"`), 10-second countdown timer (`10s` -> `0s`), and **"Log Out Now"** button that immediately clears `localStorage` and redirects to Login. |
| **Device 2 Waiting-for-Approval Screen** | Rendered cleanly inside the existing `.login-card` in `frontend/src/Pages/login_page/login.tsx` when `login` returns `requiresApproval: true` (keeping the exact Speedex split-screen layout and branding). | Reuses `login.css` `.login-card`, `.header-badge`, `.card-title`, `.status-bar`, teal spinner (`Loader2`), device info summary box, live countdown timer, and **Cancel / Back to Login** button. |

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Feature Branch & Baseline Capture
- [x] **Step 1: Create Backup Branch, Feature Branch & Record Pre-Refactoring Baselines**
  - **Actions:**
    1. Fetch `origin` and verify clean base on `origin/refactoring/bug-fix`.
    2. Create and push backup branch `backup/refactoring-bug-fix-before-multi-session-approval` from `origin/refactoring/bug-fix`.
    3. Create and checkout feature branch `feature/multi-session-login-approval` from `origin/refactoring/bug-fix`.
    4. Record baseline test and performance metrics:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - Record baseline reference numbers from `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, `docs/STARS_Performance_Test_Report.pdf`, and `docs/performance-test-results.json`.

---

### Phase 2: Backend Schema, Multi-Session Cache, Device Parser & Geolocation Helper
- [x] **Step 2: Add `UserSession` & `LoginApprovalRequest` Models, Startup DDL, `DeviceInfoParser` & `IIpLocationResolver`**
  - **Branch:** `step-1-session-schema-and-device-info` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[NEW] backend/Models/UserSession.cs` — Multi-session entity (`Id`, `UserId`, `RefreshTokenHash`, `RefreshTokenExpiry`, `DeviceName`, `DeviceType`, `Browser`, `OperatingSystem`, `IpAddress`, `Location`, `CreatedAt`, `LastActivityAt`, `RevokedAt`, `RevokedReason`).
    - `[NEW] backend/Models/LoginApprovalRequest.cs` — Pending approval entity (`Id`, `UserId`, `ApprovalTokenHash`, `Status`, `DeviceName`, `DeviceType`, `Browser`, `OperatingSystem`, `IpAddress`, `Location`, `CreatedAt`, `ExpiresAt`, `RespondedAt`, `RespondedBySessionId`, `ApprovedSessionId`).
    - `[MODIFY] backend/Data/AppDbContext.cs` — Add `DbSet<UserSession> UserSessions`, `DbSet<LoginApprovalRequest> LoginApprovalRequests`, and Fluent API keys/FKs/indexes (`IX_UserSessions_UserId_RevokedAt`, `IX_UserSessions_RefreshTokenHash`, `IX_LoginApprovalRequests_UserId_Status_ExpiresAt`).
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Add idempotent `CREATE TABLE IF NOT EXISTS "UserSessions"`, `CREATE TABLE IF NOT EXISTS "LoginApprovalRequests"`, and indexes.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/DeviceInfoParser.cs` — Zero-dependency `User-Agent` parser returning `(DeviceName, DeviceType, Browser, OperatingSystem)`.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/IIpLocationResolver.cs` — Cache-first approximate IP location resolver (proxy headers → private IP `"Local Network"` → 24h `IMemoryCache` → 800ms timeout `IHttpClientFactory` fallback).
    - `[NEW] backend/Models/DTOs/SessionDTOs.cs` — DTOs: `SessionItemDTO` (with `DeviceName`, `Location`, `Status` = `"Logged In" | "Logged Out"`, `IsCurrent`, `RevokedAt`, `RevokedReason`), `SessionsListResponseDTO` (with `Version`, `Unchanged`, `Sessions`), `PendingLoginApprovalDTO`, `LoginApprovalStatusRequestDTO`, `LoginApprovalStatusResponseDTO`.
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs` — Add optional backward-compatible fields: `bool RequiresApproval`, `Guid? ApprovalRequestId`, `string? ApprovalToken`, `DateTime? ApprovalExpiresAt`, `Guid? SessionId`.
    - `[MODIFY] backend/Program.cs` — Register `IIpLocationResolver` and named `HttpClient` (`IpLocationResolver`, 800ms timeout).
    - `[NEW] backend/Tests/AuthenticationAndCredentials/MultiSessionModelAndParserTests.cs` — Unit tests for `DeviceInfoParser` (Windows/macOS/Android/iOS/Edge/Chrome/Safari/Firefox/empty UA), `IpLocationResolver` (loopback/private/header/cache), and startup DDL presence.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-1-session-schema-and-device-info` into `feature/multi-session-login-approval`.

- [x] **Step 3: Upgrade `ISessionStateCache` to Multi-Session Snapshot & Add `ILoginApprovalCache`**
  - **Branch:** `step-2-multisession-and-approval-cache` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/ISessionStateCache.cs` — Extend `SessionCacheEntry` with `IReadOnlyDictionary<Guid, DateTime>? ActiveSessions = null` (keeping existing 4-arg constructor overload/default so **0 existing unit tests break**!), plus helper methods `AddOrUpdateSession`, `RemoveSession`, `Invalidate(userId)`, and lightweight per-user monotonic `GetSessionsVersion(userId)` / `BumpSessionsVersion(userId)` for zero-DB-idle instant sync on the Sessions page.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/ILoginApprovalCache.cs` — `MemoryLoginApprovalCache` backed by `IMemoryCache` caching per-user pending approval lists and per-request status snapshots (120s TTL) so idle polling hits **0 DB queries**.
    - `[MODIFY] backend/Program.cs` — Register `builder.Services.AddSingleton<ILoginApprovalCache, MemoryLoginApprovalCache>();`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/MultiSessionModelAndParserTests.cs` — Unit tests for multi-session cache snapshot add/remove/invalidate and `MemoryLoginApprovalCache` hit/miss/evict behavior.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-2-multisession-and-approval-cache` into `feature/multi-session-login-approval`.

---

### Phase 3: Backend Multi-Session Lifecycle, Login Approval Endpoints & Middleware
- [x] **Step 4: Implement Multi-Session Lifecycle & Login Approval Workflow in `AuthService`, `UserService` & `AuthController`**
  - **Branch:** `step-3-auth-multisession-and-approval-flow` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs` — Add optional `userAgent` parameter to `LoginAsync` (default `null` for backward compatibility), optional `sessionId` parameter to `LogoutAsync` (default `null`), and new methods:
      - `GetSessionsAsync(Guid userId, Guid? currentSessionId, long? sinceVersion = null)`
      - `RevokeSessionAsync(Guid userId, Guid targetSessionId, Guid? actorSessionId)`
      - `RevokeOtherSessionsAsync(Guid userId, Guid? currentSessionId)`
      - `GetPendingLoginApprovalsAsync(Guid userId)`
      - `RespondToLoginApprovalAsync(Guid userId, Guid requestId, bool approve, Guid? responderSessionId)`
      - `CheckLoginApprovalStatusAsync(Guid requestId, string approvalToken)`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Inject optional `ILoginApprovalCache?` and `IIpLocationResolver?` (default `null` to keep all existing test constructors 100% compatible).
      - **`LoginAsync`:**
        - Verify credentials & account flags identically to today (`SEC-09` preserved).
        - Query active non-expired `UserSessions` for `user.Id` (`RevokedAt == null && RefreshTokenExpiry > now && LastActivityAt >= now - InactivityTimeout`).
        - **If 0 active sessions:** Create `UserSession`, embed `sid = session.Id` in JWT, hash refresh token (`SEC-06`), update `user.LastActivityAt`/`RefreshToken`/`ActiveSessionId`, stage `AuditLog`, `SaveChangesAsync()`, warm `ISessionStateCache`, return `AuthResponseDTO` (`RequiresApproval = false`).
        - **If ≥ 1 active session:** Do **NOT** revoke existing sessions! Create `LoginApprovalRequest` (`Status = "Pending"`, `ExpiresAt = now + 120s`, `ApprovalTokenHash = SHA256(token)`), stage `AuditLog`, `SaveChangesAsync()`, update `ILoginApprovalCache`, return `AuthResponseDTO` with `RequiresApproval = true`, `ApprovalRequestId`, `ApprovalToken`, `ApprovalExpiresAt` (empty tokens).
      - **`RefreshTokenAsync`:** Look up `UserSessions` by `RefreshTokenHash` first (with legacy fallback to `Users.RefreshToken` for backward compatibility), validate `!RevokedAt.HasValue && RefreshTokenExpiry > now`, rotate session's `RefreshTokenHash`, emit JWT with that session's `sid`, update `LastActivityAt` on both `UserSession` and `User`, refresh `ISessionStateCache`.
      - **`LogoutAsync(userId, sessionId)`:** If `sessionId` is provided, revoke **only** that `UserSession` (other devices stay logged in!) and remove `sessionId` from `ISessionStateCache`; if no other active sessions remain (or `sessionId == null`), also clear `user.RefreshToken`/`LastActivityAt`/`ActiveSessionId` (`SEC-08`).
      - **`ChangePasswordAsync` / `ResetPasswordAsync` / `CompleteOnboardingAsync`:** Revoke **all** active `UserSessions` (`RevokedReason = "PasswordChanged"`), mark pending `LoginApprovalRequests` as `"Denied"`, clear `User.RefreshToken`/`LastActivityAt`/`ActiveSessionId` (`SEC-17`), and invalidate both caches.
      - **Session Management & Approval Methods:** Implement `GetSessionsAsync` (returns both `"Logged In"` active sessions and recent `"Logged Out"` / revoked / expired sessions ordered with `"Logged In"` first, capped at latest 25, with explicit `status: "Logged In" | "Logged Out"`, `revokedAt`, `revokedReason`, `isCurrent`, and cache-backed `sessionsVersion` so `?sinceVersion=` short-circuits with **0 DB queries** when unchanged), `RevokeSessionAsync` (instant DB revoke + instant `ISessionStateCache` eviction + `BumpSessionsVersion` + `AuditLog`), `RevokeOtherSessionsAsync`, `GetPendingLoginApprovalsAsync` (cache-first!), `RespondToLoginApprovalAsync` (atomic approve/deny + cache update + `AuditLog`), and `CheckLoginApprovalStatusAsync` (cache-first while `Pending`, constant-time hash comparison of `approvalToken`, atomic `"Approved"` → `"Redeemed"` transition that creates the new `UserSession`, bumps `SessionsVersion`, and issues fresh JWT + RefreshToken).
    - `[MODIFY] backend/Modules/UserAccountManagement/UserService.cs`:
      - In `DeactivateAsync` and `ArchiveAsync`: also revoke all active `UserSessions` (`RevokedReason = "AccountDeactivated"`) and deny pending `LoginApprovalRequests` while preserving `user.RefreshToken = null` (`SEC-20`) and cache invalidation.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Pass `Request.Headers.UserAgent.ToString()` into `LoginAsync` and extract current `sid` claim via helper `GetSessionIdFromClaims()` for `Logout`.
      - Add endpoints:
        - `[Authorize] [HttpGet("sessions")]` — list user sessions (both `"Logged In"` and recent `"Logged Out"` sessions with `deviceName`, `location`, `status`, `isCurrent`, and `version`; supports optional `?sinceVersion=` for zero-DB-idle instant sync).
        - `[Authorize] [HttpDelete("sessions/{sessionId:guid}")]` — instantly revoke a specific session.
        - `[Authorize] [HttpPost("sessions/revoke-others")]` — instantly revoke all sessions except current.
        - `[Authorize] [HttpGet("pending-login-approvals")]` — cache-first list of pending login requests for the signed-in user.
        - `[Authorize] [HttpPost("login-approval/{requestId:guid}/approve")]` — approve pending device login.
        - `[Authorize] [HttpPost("login-approval/{requestId:guid}/deny")]` — deny pending device login.
        - `[AllowAnonymous] [HttpPost("login-approval/status")]` (`[EnableRateLimiting("AuthRateLimit")]` or dedicated polling limit) — Device 2 status check & atomic token redemption using `(requestId, approvalToken)`.
  - **Verification:**
    - Update `backend/Tests/AuthenticationAndCredentials/ConcurrentSessionSecurityTests.cs` (and add `MultiSessionApprovalFlowTests.cs`) to cover:
      - First login creates active `UserSession`; second login returns `RequiresApproval = true` without kicking Device 1.
      - Approve flow → Device 2 redeems tokens → both Device 1 (`sid_1`) and Device 2 (`sid_2`) have valid active sessions concurrently; replay redemption fails.
      - Deny flow → Device 2 receives `"Denied"` and no `UserSession` is created.
      - Expiry flow (> 120s) → returns `"Expired"`.
      - Single-session logout revokes only that session while other device stays active; revoking a specific session immediately evicts it from cache.
      - Password change / reset / onboarding / deactivation revokes all sessions (`SEC-17`, `SEC-20`).
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-3-auth-multisession-and-approval-flow` into `feature/multi-session-login-approval`.

- [x] **Step 5: Update `SessionTimeoutMiddleware` for Multi-Session `sid` Validation & Instant `SESSION_REVOKED` Eviction**
  - **Branch:** `step-4-middleware-multisession-validation` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs`:
      - Skip `/api/auth/login-approval/status` (anonymous polling endpoint) alongside existing `/api/auth/login`, `/api/auth/refresh`, etc.
      - On cache miss, load `User` status + active `UserSessions` (`Where(s => s.UserId == userId && s.RevokedAt == null)`) via a single lightweight `.AsNoTracking()` projection and cache the `UserSessionCacheSnapshot`.
      - Preserve `SEC-08`: if `!sessionState.LastActivityAt.HasValue` and no active sessions, return `401 SESSION_TERMINATED`.
      - Multi-session `sid` validation:
        - If JWT contains `sid`: check `sessionState.ActiveSessions` dictionary (O(1)).
        - If `sid` is **not** present in `ActiveSessions` (i.e. revoked from Sessions tab or logged out): immediately return `401 Unauthorized` with `{ message = "This session has been revoked or ended. Please log in again.", code = "SESSION_REVOKED" }`.
        - Check per-session inactivity (`(DateTime.UtcNow - sessionLastActivityAt).TotalMinutes > InactivityTimeoutInMinutes`); if timed out, revoke only that `UserSession`, evict it from cache, and return `401 SESSION_TIMEOUT`.
        - Throttled 1-minute activity refresh updates `UserSession.LastActivityAt` + `User.LastActivityAt` and refreshes the cached snapshot.
      - Legacy fallback: if JWT has no `sid` claim (legacy unit tests), fall back cleanly to `sessionState.LastActivityAt` so 100% of legacy middleware tests remain green.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/MultiSessionApprovalFlowTests.cs` — Add middleware tests verifying:
      - Concurrent requests with `sid_1` and `sid_2` both return `200 OK` from cache.
      - Revoking `sid_2` immediately causes `sid_2` to receive `401 SESSION_REVOKED` while `sid_1` continues returning `200 OK`.
      - Per-session inactivity timeout expires only the idle session.
  - **Verification:**
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).
    - Commit and merge `step-4-middleware-multisession-validation` into `feature/multi-session-login-approval`.

---

### Phase 4: Frontend Login Approval Flow & Instant Revocation Handling
- [x] **Step 6: Implement Device 2 Waiting-for-Approval UI (`login.tsx`) & Device 1 Approval / Revocation Modals (`SessionTimeoutWatcher.tsx`, `main.tsx`, `useSessionTimeout.ts`)**
  - **Branch:** `step-5-frontend-login-approval-flow` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[MODIFY] frontend/src/main.tsx` — Short-circuit Axios 401 interceptor on `code === 'SESSION_REVOKED'` and `code === 'SESSION_TIMEOUT'` (explicitly revoked or expired session) without wasting `/api/Auth/refresh-token`, invoking the countdown logout modal handler **only if the device is currently logged in** (`!!localStorage.getItem('authToken')` and not on a public/logged-out route). Do **not** trigger the countdown modal when the device is already logged out.
    - `[MODIFY] frontend/src/components/Auth/useSessionTimeout.ts` — Route `SESSION_REVOKED` and `SESSION_TIMEOUT` in `handleHeartbeat401` to the countdown logout modal handler (strictly gated on active `authToken` / logged-in state); keep `/api/Auth/ping` lightweight and ensure voluntary `performLogout()` suppresses the modal.
    - `[MODIFY] frontend/src/components/Auth/sessionSuperseded.ts` — Repurpose/extend cleanly for **explicitly revoked or expired sessions only** (`SESSION_REVOKED`, `SESSION_TIMEOUT` / `SESSION_EXPIRED`), adding an explicit `isDeviceLoggedIn()` guard (`!!localStorage.getItem('authToken')` + not on public auth routes `/`, `/login`, `/account_locked`, `/reset-password`, `/forgotpassword_page`, `/verify-email` + not in voluntary logout) so the countdown timer modal is **never** triggered when the device is already logged out.
    - `[MODIFY] frontend/src/components/Auth/SessionTimeoutWatcher.tsx` & `[MODIFY] frontend/src/components/Auth/SessionSupersededModal.css`:
      - Add lightweight visibility-aware polling (`5000ms` when `authToken` is present and `document.visibilityState === 'visible'`) to `GET /api/Auth/pending-login-approvals` (using `X-Heartbeat: true` header so it never interferes with refresh queues).
      - When a pending login approval is detected, render the **New Device Login Request** modal styled strictly with Speedex OneUI tokens (`--teal`, `--err`, `--s0`, `--border`, `--tp`, `--ts`, `--fm`, `--r-md`), displaying:
        - Device Name (e.g., `Chrome on Android`), Browser/OS, Approximate Location, IP Address, and live countdown until expiry.
        - **Approve Login** button (`POST /api/Auth/login-approval/{id}/approve`) and **Deny** button (`POST /api/Auth/login-approval/{id}/deny`) with loading state and `useToast()` feedback.
      - Retain the **10-second countdown logout modal** (`SessionTimeoutWatcher` countdown timer + `"Log Out Now"` button) **exclusively** for explicitly revoked (`SESSION_REVOKED`) or expired (`SESSION_TIMEOUT` / `SESSION_EXPIRED`) sessions, and render it **only** when the device is currently logged in (double-guarded in both `sessionSuperseded.ts` and `SessionTimeoutWatcher.tsx` so a logged-out browser tab never sees the countdown modal).
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx` & `[MODIFY] frontend/src/Pages/login_page/login.css`:
      - When `POST /api/Auth/login` returns `d.requiresApproval === true`:
        - Transition the `.login-card` content smoothly into a **Waiting for Confirmation** view (keeping the exact Speedex split-screen layout, header badge `DEVICE VERIFICATION`, animated teal spinner, clear instructions `"Check your active signed-in device and approve this login request"`, live countdown timer from `approvalExpiresAt`, and a `Cancel & Back to Login` button).
        - Poll `POST /api/Auth/login-approval/status` every `2500ms` with `{ requestId, approvalToken }`.
        - On `"Approved"`: reuse the exact post-login storage + `/api/Auth/me` + onboarding/terms/portal/dashboard redirect helper (extracted cleanly inside `login.tsx` to avoid code duplication!).
        - On `"Denied"` or `"Expired"`: stop polling, show clear Speedex OneUI `.status-bar error` message, and return to the login form / offer "Try Again".
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx` — Update & expand Vitest tests for:
      - `SESSION_REVOKED` and `SESSION_TIMEOUT` short-circuiting `/api/Auth/refresh-token` and displaying the 10s countdown logout modal when the device is currently logged in (`authToken` present on a protected route), counting down and logging out cleanly.
      - Countdown logout modal **NOT** rendering when the device is already logged out (no `authToken`, public login route, or voluntary logout).
      - Device 1 `SessionTimeoutWatcher` displaying `LoginApprovalModal` (not the logout countdown modal) when a pending approval is returned, and invoking `/approve` and `/deny`.
      - Device 2 `Login` page showing waiting-for-approval state on `requiresApproval: true` and completing login when status returns `"Approved"` (and showing error when `"Denied"`).
  - **Verification:**
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    - Commit and merge `step-5-frontend-login-approval-flow` into `feature/multi-session-login-approval`.

---

### Phase 5: Frontend "Sessions" Sidebar Tab & Management Page (Strict Speedex OneUI Fidelity)
- [x] **Step 7: Create Reusable `SessionsTab` Component & Wire "Sessions" Sidebar Tab into All 3 Dashboards**
  - **Branch:** `step-6-frontend-sessions-tab-ui` (from `feature/multi-session-login-approval`)
  - **Target Files:**
    - `[NEW] frontend/src/components/SessionsTab/SessionsTab.tsx` & `[NEW] frontend/src/components/SessionsTab/SessionsTab.css`:
      - Strictly adheres to Speedex OneUI design tokens (`global.css`) and existing component patterns (`NotificationsTab`, `AnnouncementsTab`, `DataTable`, `StatusCard`, `StatusBadge`, `ConfirmationModal`, `EmptyState`, `ErrorBanner`):
        - **Summary KPI Row (`StatusCard`):** `Logged In Sessions` (teal), `Logged Out Sessions` (info/neutral), `Pending Approvals` (warning when > 0, neutral when 0).
        - **Pending Login Requests Section** (conditionally shown when pending requests exist): inline Approve / Deny cards matching the modal actions (approving immediately triggers a sessions refresh so the new device appears as `"Logged In"`).
        - **Status Filter Pills (`All` | `Logged In` | `Logged Out`):** Lets the user inspect all recent sessions or filter by status.
        - **Sessions List/Table:** Displays for every session:
          - **Device Name:** Device icon (`Monitor` / `Smartphone` / `Tablet`) + **Device Name** + Browser & OS subtitle + `"Current Device"` teal `<StatusBadge />` if `isCurrent === true`.
          - **Location:** `MapPin` icon + approximate location (City/Region/Country or `Local Network`) + IP Address in monospace (`--fm`).
          - **Status:** `<StatusBadge />` showing green **`Logged In`** for active sessions or neutral **`Logged Out`** for logged-out/revoked/expired sessions (with subtle reason detail e.g. `Revoked`, `Signed Out`, `Expired`).
          - **Timestamps:** Signed In & Last Active (or Logged Out timestamp for `"Logged Out"` rows).
          - **Action:** `"Revoke"` danger button for `"Logged In"` non-current sessions (opens `<ConfirmationModal variant="danger" />` → `DELETE /api/Auth/sessions/{id}` → instantaneously transitions row to `"Logged Out"` + toast), `"Current Session"` indicator for current device, and `"—"` for already `"Logged Out"` rows.
        - **Instant Sync Engine:**
          - Local actions (Revoke, Revoke All Others, Approve Login) update UI state immediately and refetch.
          - Cross-device changes (another device logs in, logs out, or expires) sync automatically via a lightweight 3-second visibility-aware poll to `GET /api/Auth/sessions?sinceVersion={version}` (hits `IMemoryCache` with **0 DB queries** when unchanged; refreshes immediately when `SessionsVersion` bumps).
          - Listens for a lightweight window event dispatched when `LoginApprovalModal` approves a device so the table updates instantaneously even when approved from the global modal.
        - **Toolbar:** Refresh button + `"Revoke All Other Sessions"` button (when > 1 `"Logged In"` session exists, gated by `<ConfirmationModal variant="danger" />` → `POST /api/Auth/sessions/revoke-others`).
        - Responsive mobile layout matching `global.css` breakpoints.
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`:
      - Add `'sessions'` to `NavTab`, URL `?tab=sessions` parsing, `pageTitles` (`sessions: 'Sessions'`), `SIDEBAR_NAV_GROUPS` under `General` (`{ label: 'Sessions', onClick: () => handleNavChange('sessions'), active: activeTab === 'sessions' }`), and render `<SessionsTab />` inside `.dashboard-content`.
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`:
      - Add `'sessions'` to `NavTab`, URL `?tab=sessions` parsing, `pageTitles` (`sessions: 'Sessions'`), `SIDEBAR_NAV_GROUPS` under `General` (`{ label: 'Sessions', onClick: () => handleNavChange('sessions'), active: activeTab === 'sessions' }`), and render `<SessionsTab />`.
    - `[MODIFY] frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`:
      - Add `'sessions'` to `NavTab`, `pageTitles` (`sessions: 'Sessions'`), `SIDEBAR_NAV_GROUPS` under `General` (`{ label: 'Sessions', onClick: () => setActiveTab('sessions'), active: activeTab === 'sessions' }`), and render `<SessionsTab />`.
    - `[NEW] frontend/src/test/SessionsTab.test.tsx`:
      - Vitest + React Testing Library tests verifying:
        - Renders sessions with **Device Name**, **Location**, **Status** (`Logged In` and `Logged Out` badges), current-device badge, and timestamps.
        - Clicking **Revoke** opens `ConfirmationModal`, calls `DELETE /api/Auth/sessions/{id}`, immediately transitions that session's status to `Logged Out`, and displays success toast.
        - Clicking **Revoke All Other Sessions** calls `POST /api/Auth/sessions/revoke-others`.
        - Instant sync updates row status automatically when `GET /api/Auth/sessions?sinceVersion=...` returns a new `version`.
        - Filter pills (`All` / `Logged In` / `Logged Out`), empty state, and error state render cleanly.
  - **Verification:**
    - Run `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    - Commit and merge `step-6-frontend-sessions-tab-ui` into `feature/multi-session-login-approval`.

---

### Phase 6: Full Regression, Security Audit & Performance Verification
- [x] **Step 8: Run Full Regression Suites, Security Audit (`scripts/generate-security-audit-pdf.mjs`) & Performance Benchmarks (`scripts/perf-test-runner.mjs`)**
  - **Branch:** `step-7-regression-security-and-perf-verification` (from `feature/multi-session-login-approval`)
  - **Actions:**
    1. **Backend Regression & Release Build:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures — including all existing auth/security/performance tests + new multi-session & approval tests).
    2. **Frontend Regression & Production Build:**
       - `npm --prefix frontend test` (100% pass, 0 failures).
       - `npm --prefix frontend run build` (0 TypeScript/Vite errors).
    3. **Security Audit Verification:**
       - Run `node scripts/generate-security-audit-pdf.mjs` and verify **21/21 security domains** pass (`SEC-06`, `SEC-08`, `SEC-09`, `SEC-17`, `SEC-20` all `COMPLIANT / VERIFIED`, 0 vulnerabilities).
       - Verify new endpoints enforce strict ownership (`userId` from JWT claims only — zero BOLA/IDOR risk on `DELETE /api/Auth/sessions/{sessionId}` or `POST /api/Auth/login-approval/{requestId}/approve|deny`) and SHA-256 token hashing (`SEC-06`).
    4. **Performance Benchmarks & Before-vs-After Verification:**
       - Run `node scripts/perf-test-runner.mjs` and compare results against `docs/STARS_Performance_Benchmark_Report.pdf`, `docs/STARS_Performance_Comparison_Report.pdf`, and `docs/STARS_Performance_Test_Report.pdf`.
       - Run targeted backend benchmark tests verifying:
         - Multi-session `SessionTimeoutMiddleware` cache-hit hot path performs **0 DB queries** and validates `sid` in sub-millisecond time.
         - Idle `GET /api/Auth/pending-login-approvals` cache-hit performs **0 DB queries**.
         - Revoking a session evicts cache immediately (`401 SESSION_REVOKED` on next request).
         - `POST /api/Auth/login` latency does not regress (cached/non-blocking IP geolocation).
    - Commit verification updates and merge `step-7-regression-security-and-perf-verification` into `feature/multi-session-login-approval`.

---

### Phase 7: Plan Archival, Comprehensive Report & Gated Production Push
- [ ] **Step 9: Archive Plan, Write Comprehensive Report & Gated Push to `origin/refactoring/bug-fix`**
  - **Branch:** `step-8-archive-and-report` (from `feature/multi-session-login-approval`)
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan and archive it to `docs/archive/plans/multi-session-login-approval.md`.
    2. Create comprehensive report at `docs/reports/MULTI_SESSION_LOGIN_APPROVAL_REPORT.md` documenting:
       - Executive summary & architectural transformation (Single-Session Auto-Kick → Multi-Session with Device Login Approval & Instant Revocation).
       - Complete list of all created and modified files (backend + frontend + tests + docs).
       - Full regression test results (Backend Release build + `dotnet test` + Frontend `npm test` + `npm run build`).
       - Security audit verification (`scripts/generate-security-audit-pdf.mjs`, 21/21 domains).
       - Performance test & before-vs-after benchmark comparison (`scripts/perf-test-runner.mjs` + cache-hit microbenchmarks).
       - UI/UX adherence verification against Speedex OneUI design system across all 3 dashboards.
    3. Merge `step-8-archive-and-report` into `feature/multi-session-login-approval`.
    4. **Gated Production Push (ONLY after all verifications succeed and user explicitly approves):**
       - Verify backup branch `backup/refactoring-bug-fix-before-multi-session-approval` exists on `origin`.
       - Merge `feature/multi-session-login-approval` into `refactoring/bug-fix`.
       - Push `refactoring/bug-fix` to `origin/refactoring/bug-fix` and push `feature/multi-session-login-approval` to `origin`.
