# Implementation Plan: Permanent Removal of Multi-Session Login Approval & Refactoring to NIST SP 800-63B-4 Email OTP MFA

**Status:** COMPLETED (all steps verified)  
**Target Architecture:** NIST SP 800-63B-4 (§3.1.3.2) Email OTP MFA + Non-Blocking `IEmailBackgroundQueue` Dispatch + Cache-First `IMfaChallengeCache` + Unified Portal Confirmation Page (`/login/confirm`) + Retainment of Multi-Session Management (`UserSessions` & `SessionsTab`)  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`) and **Capstone-Frontend-Integration** (`src/App.tsx`, `src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx`, `src/pages/LoginConfirmationPage.css`, `tests/**`)

---

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/main` | `backup/main-before-mfa-email-otp-refactor` | `feature/mfa-email-otp-refactor` | `step-1-*` .. `step-8-*` |
| **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-mfa-email-otp-refactor` | `feature/mfa-email-otp-refactor` | `step-5-*`, `step-7-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or modifying any source code.
- **Fullstack Alignment (Zero Disconnected Layers):** Every API contract change (`AuthResponseDTO`, `/api/Auth/mfa/verify`, `/api/Auth/mfa/resend`, `/api/Auth/mfa/cancel`, removal of `/api/Auth/login-approval/*` and `/api/Auth/pending-login-approvals`) must be synchronized across **STARS Backend**, **STARS Frontend** (`login.tsx`, `SessionTimeoutWatcher.tsx`, `SessionsTab.tsx`), and **Capstone-Frontend-Integration** (`LoginPage.tsx`, `LoginConfirmationPage.tsx`, `App.tsx`).
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or NPM packages.** Reuse built-in `System.Security.Cryptography` (`RandomNumberGenerator`, `HMACSHA256`, `CryptographicOperations.FixedTimeEquals`), `IMemoryCache`, `IEmailBackgroundQueue` / `EmailBackgroundWorker` (MailKit pooled SMTP), and existing `lucide-react` icons.
  - Keep code lean, modular, and free of complex dependencies or spaghetti state machines.
- **Strict Design System Fidelity:**
  - **Unified Portal (`Capstone-Frontend-Integration`):** `/login/confirm` (`LoginConfirmationPage.tsx`) MUST wrap inside the existing `<AuthHeroLayout>` and reuse the exact Speedex palette (`#0B1437` navy, `#00776D` / `#00A99D` teal, `#F8FAFC` / `#EEF2F6` surfaces, `#CBD5E1` borders, `Montserrat` headings, `Inter` body, `.alert-banner` states).
  - **STARS Frontend:** Reuse existing Speedex OneUI tokens from `frontend/src/global.css` (`--teal`, `--navy`, `--s0`–`--s3`, `--tp`/`--ts`, `--err`, `--warn-bg`, `--fm`, `--r-md`).
- **Non-Breaking for DMS & FOMS:**
  - In `Capstone-Frontend-Integration`, the `/login/confirm` transition is **strictly response-driven** (`data.requiresMfa === true`). Legacy DMS fallback (Path #2) and FOMS fallback (Path #3) remain 100% untouched.
  - Companion DMS/FOMS logins are **never** fired until AFTER `POST /api/Auth/mfa/verify` succeeds.
- **Preserve Multi-Session Management (`UserSessions`) & All 21 Security Controls (`SEC-01` – `SEC-21`):**
  - **Keep:** `UserSessions` table, `SessionsTab` (active/logged-out devices, per-session revocation, `Revoke All Others`, `Session Logs`), `ISessionStateCache`, and per-session 15-minute idle timeout (`SessionTimeoutMiddleware`).
  - **Permanently Remove:** All Multi-Session **Login Approval** artifacts (`LoginApprovalRequest`, `ILoginApprovalCache`, `LoginApprovalModal`, pending-approval polling, `/login-approval/*` endpoints, `ApprovalPollRateLimit`).
  - Preserve `SEC-06` (hashed tokens/OTPs at rest), `SEC-08` (null-`LastActivityAt` termination), `SEC-09` (no pre-auth enumeration), `SEC-17` & `SEC-20` (password change/reset/onboarding/deactivation immediately revoke all sessions **and** all active MFA challenges), `SEC-18` (never log plaintext OTP codes).
- **Git Branching & PR Discipline:**
  - Fetch `origin` and branch cleanly from `origin/main` in both repositories.
  - Create and push backup branches (`backup/main-before-mfa-email-otp-refactor`) in both repos **before** any code edits.
  - Use one isolated step branch (`step-N-<short-name>`) per implementation step; merge each step into `feature/mfa-email-otp-refactor` only after tests pass.
  - Once verified, open PRs to `origin/main` using `gh pr create` (**strictly zero AI attribution** — never mention Claude, AI, or assistants in commit messages, PR titles, or PR bodies).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report with error logs and root cause, and notify the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/MFA_EMAIL_OTP_REFACTORING_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/MFA_EMAIL_OTP_REFACTORING_REPORT.md` containing all created/modified/deleted files, regression test results, edge-case verification results, security audit results (21/21 domains), and performance benchmarks.

---

## 2. Architectural Analysis & NIST SP 800-63B-4 Compliance Design

### 2.1 Why Multi-Session Login Approval Is Being Permanently Removed
As identified by the capstone panelists, the existing Multi-Session Login Approval design (`LoginApprovalRequests` + `LoginApprovalModal`) has a fundamental security flaw:
- If an attacker compromises an active session on Device 1, the attacker holds **total authority** to **Deny** the legitimate account owner's login attempts on Device 2 or **Approve** additional attacker devices.
- Additionally, the approval flow required continuous background polling from every open dashboard tab (`GET /api/Auth/pending-login-approvals` every 5s / 2s) and every waiting login tab (`POST /api/Auth/login-approval/status` every 2s).

### 2.2 NIST SP 800-63B-4 (§3.1.3.2) & Bird Guidance Compliance Matrix

| Standard Requirement | Concrete STARS Implementation |
| :--- | :--- |
| **Out-of-Band Channel** | Registered, verified email address tied to the STARS account (`User.Email`, already gated by `User.IsEmailVerified == true`). |
| **Minimum Code Length (≥ 6 digits)** | **6-digit cryptographically random numeric OTP** generated via `RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6")` (uniform CSPRNG, zero modulo bias). |
| **Validity Window (10-min NIST ceiling; Bird shorter-window guidance)** | **Default `5 minutes` (300 seconds)** via `MfaSettings:OtpLifetimeSeconds` (server-enforced hard clamp `60 <= ttl <= 600` seconds). Delivery (~1–5s via pooled SMTP) + user lookup & 6-digit typing (~15–45s) are counted strictly inside this 5-minute window, cutting exposure in half compared to the 10-minute ceiling. |
| **Single-Use Guarantee** | Each OTP can be accepted **only once**. Upon valid verification, `MfaChallenge` transitions atomically from `Pending` → `Verified` with `ConsumedAt = UtcNow` (guarded via atomic DB update / concurrency check + immediate `IMfaChallengeCache` invalidation). Replaying the same code fails immediately with `MFA_CODE_ALREADY_USED`. |
| **Consecutive Failed Attempts Cap (≤ 100 max; lower agency limit; NEVER reset by resend)** | Persisted on `User.MfaConsecutiveFailedAttempts` (PostgreSQL). Default agency cap: **5 consecutive failures** (configurable via `MfaSettings:MaxConsecutiveFailedAttempts`, hard-clamped `1..100`). **Generating or resending a new OTP NEVER resets `MfaConsecutiveFailedAttempts`.** Only a **successful** OTP verification (or admin unlock) resets it to `0`. |
| **Lockout on Failure Cap Exceeded** | When `User.MfaConsecutiveFailedAttempts >= MaxConsecutiveFailedAttempts`, active challenges are immediately invalidated and `User.MfaLockedUntil = UtcNow.AddMinutes(15)` (configurable via `MfaSettings:LockoutDurationMinutes`). While locked, both `POST /api/Auth/login` (post-password) and `POST /api/Auth/mfa/*` return `429` / `MFA_LOCKED` with remaining lockout seconds. |
| **Resend Throttling & Code Rotation** | Minimum **60-second resend cooldown** (`ResendAvailableAt`) and max **3 resends per challenge** (`ResendCount < 3`). Resending generates a fresh 6-digit CSPRNG OTP, overwrites `OtpCodeHash`, extends `ExpiresAt` to `now + 300s`, and invalidates the old code immediately — **without** resetting `User.MfaConsecutiveFailedAttempts`. |
| **Cryptographic Storage & Timing-Safe Verification (`SEC-06`)** | Plaintext OTPs and challenge tokens are **never stored** in PostgreSQL or logged (`SEC-18`). `ChallengeTokenHash = SHA256(challengeToken)`. `OtpCodeHash = HMAC-SHA256(JwtSettings.SecretKey, $"{challengeId}:{otpCode}")` (keyed HMAC bound to `challengeId`, defeating offline brute-force over the 1M 6-digit keyspace). Compared strictly via `CryptographicOperations.FixedTimeEquals`. |

---

## 3. Target Performance-Optimal Architecture

### 3.1 End-to-End Email OTP MFA Login Flow

```mermaid
sequenceDiagram
    participant U as User Browser (Unified Login: /login -> /login/confirm)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (IMfaChallengeCache)
    participant Q as IEmailBackgroundQueue (Channel -> Pooled MailKit SMTP)
    participant DB as PostgreSQL (Users + MfaChallenges + UserSessions)

    U->>API: POST /api/Auth/login (identifier + password + User-Agent)
    API->>DB: Verify credentials, account flags & MfaLockedUntil
    API->>DB: Supersede any prior Pending MfaChallenge for user + INSERT new MfaChallenge (TTL=300s, HMAC-SHA256(OTP)) + Stage AuditLog (1 SaveChangesAsync)
    API->>Cache: Store MfaChallengeCacheSnapshot (TTL=300s)
    API->>Q: Enqueue EmailJobKind.MfaOtpCode (non-blocking, < 1ms!)
    API-->>U: 200 OK { requiresMfa: true, mfaChallengeId, mfaChallengeToken, maskedEmail, mfaExpiresAt, remainingSeconds: 300, resendCooldownSeconds: 60 }

    par Background Email Delivery
        Q-->>U: MailKit pooled SMTP sends 6-digit OTP to user.Email (~1-3s)
    and Immediate Navigation
        Note over U: LoginPage.tsx navigates immediately to /login/confirm<br/>(0 premature DMS/FOMS calls, 0 background polling!)
    end

    U->>API: POST /api/Auth/mfa/verify { challengeId, challengeToken, code }
    API->>Cache: Fast-path check (token hash, expiry, status) -> 0 DB queries on expired/invalid-token!
    alt Invalid 6-digit OTP
        API->>DB: Increment User.MfaConsecutiveFailedAttempts (+ set MfaLockedUntil if cap reached) + Stage AuditLog
        API-->>U: 400 Bad Request { code: "MFA_INVALID_CODE", remainingAttempts } (or 429 MFA_LOCKED)
    else Valid 6-digit OTP
        API->>DB: Atomic: Mark MfaChallenge Verified (ConsumedAt=now), reset MfaConsecutiveFailedAttempts=0, INSERT UserSession (sid), update User.LastActivityAt, stage AuditLog (1 SaveChangesAsync)
        API->>Cache: Mark challenge Consumed + warm ISessionStateCache + BumpSessionsVersion
        API-->>U: 200 OK { isSuccess: true, data: AuthResponseDTO(JWT_sid, RT, sessionId) }
        Note over U: Completes companion DMS/FOMS auth (if multi-system), saves session,<br/>and routes to Onboarding / Privacy / Dashboard / Portal!
    end
```

### 3.2 Performance Optimizations Over Previous Architecture

| Optimization | Impact |
| :--- | :--- |
| **1. Elimination of 100% of Background Polling** | Removing `GET /api/Auth/pending-login-approvals` (5s/2s poll on every active tab) and `POST /api/Auth/login-approval/status` (2s poll on waiting login tab) eliminates **100% of idle approval HTTP traffic** on Azure App Service. |
| **2. Non-Blocking OTP Email Dispatch (`IEmailBackgroundQueue`)** | Enqueuing `EmailJobKind.MfaOtpCode` into the existing `Channel<EmailQueueItem>` + `EmailBackgroundWorker` (which dequeues `firstItem` immediately on arrival and uses pooled MailKit SMTP with automatic retry) keeps `POST /api/Auth/login` latency at **< 50 ms** instead of blocking 1,500–3,500 ms on synchronous SMTP I/O. |
| **3. Cache-First Pre-Validation (`IMfaChallengeCache`)** | Stores challenge token hash, expiry, resend cooldown, and consumed state in `IMemoryCache` (300s TTL). Expired challenges, already-consumed replays, bad challenge tokens, and early resend clicks are rejected in **< 0.5 ms with 0 PostgreSQL queries**. |
| **4. Single-Atomic-Save Verification** | `VerifyMfaOtpAsync` executes challenge consumption, `MfaConsecutiveFailedAttempts` reset, `UserSession` creation, `User` presence sync, and `AuditLog` staging inside **1 `SaveChangesAsync()`** round-trip. |
| **5. Zero Premature Companion Auth Calls** | `Capstone-Frontend-Integration` defers companion DMS/FOMS login calls until AFTER `POST /api/Auth/mfa/verify` returns a valid STARS JWT, saving 2–4 seconds on unverified logins. |

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Feature Branches & Pre-Refactoring Baselines
- [x] **Step 1: Create Backup Branches, Feature Branches & Capture Baselines (Both Repos)**
  - **Actions:**
    1. In **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-email-otp-refactor` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-email-otp-refactor` from `origin/main`.
    2. In **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-email-otp-refactor` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-email-otp-refactor` from `origin/main`.
    3. Record pre-refactoring baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `node --test tests/auth-routing-and-proxy.test.mjs tests/tab-isolation-and-sso-handoff.test.mjs` (in `Capstone-Frontend-Integration`)

---

### Phase 2: Backend Data Model, Configuration, Email OTP Template & Permanent Removal of `LoginApprovalRequest`
- [x] **Step 2: Add `MfaChallenge` Model, `MfaSettings`, `IMfaChallengeCache`, User MFA Columns & Remove `LoginApprovalRequest` / `ILoginApprovalCache`**
  - **Branch (STARS):** `step-1-mfa-schema-settings-and-cache` (from `feature/mfa-email-otp-refactor`)
  - **Implementation note:** To keep the build green, this step also removed the approval methods/endpoints from `AuthService`, `IAuthService`, `AuthController`, `UserService` and `SessionTimeoutMiddleware` (`/api/auth/mfa/` skip rule added). `LoginAsync` currently issues a session directly (no approval gate, no MFA yet). The revocation helpers (`RevokeAllSessionsAndPendingChallengesAsync` / `RevokeUserSessionsAndPendingChallengesAsync`) already cancel `Pending` `MfaChallenges` and evict `IMfaChallengeCache`. `MultiSessionApprovalFlowTests.cs` and the orphan-session approval tests were removed. Step 4 still owns the MFA challenge/verify/resend/cancel flow, the `IEmailBackgroundQueue`/`IOptions<MfaSettings>` injection into `AuthService`, the `/mfa/*` endpoints, and Manager-unlock MFA reset in `UserService`. Migration: `20261206120100_ReplaceLoginApprovalWithMfaOtp` (idempotent SQL, since startup DDL runs first). Backend: 1423/1423 tests passed.
  - **Target Files:**
    - `[NEW] backend/Models/MfaChallenge.cs` — Lean entity (`Id`, `UserId`, `ChallengeTokenHash`, `OtpCodeHash`, `Status` [`Pending` | `Verified` | `Expired` | `Cancelled` | `LockedOut`], `DeviceName`, `DeviceType`, `Browser`, `OperatingSystem`, `IpAddress`, `Location`, `CreatedAt`, `ExpiresAt`, `ConsumedAt`, `ResendCount`, `LastSentAt`, `ResendAvailableAt`, `VerifiedSessionId`).
    - `[NEW] backend/Modules/AuthenticationAndCredentials/MfaSettings.cs` — Strongly typed config (`Enabled = true`, `OtpLength = 6`, `OtpLifetimeSeconds = 300`, `MaxConsecutiveFailedAttempts = 5`, `LockoutDurationMinutes = 15`, `ResendCooldownSeconds = 60`, `MaxResendsPerChallenge = 3`) with hard NIST SP 800-63B-4 clamps (`OtpLength >= 6`, `OtpLifetimeSeconds <= 600`, `MaxConsecutiveFailedAttempts <= 100`).
    - `[NEW] backend/Modules/AuthenticationAndCredentials/IMfaChallengeCache.cs` — `MemoryMfaChallengeCache` (`IMemoryCache`, 300s TTL) for O(1) 0-DB pre-validation of challenge status, expiry, resend cooldown, and challenge token hash.
    - `[MODIFY] backend/Models/User.cs` — Add `int MfaConsecutiveFailedAttempts { get; set; } = 0;` and `DateTime? MfaLockedUntil { get; set; }`.
    - `[DELETE] backend/Models/LoginApprovalRequest.cs` — Permanently remove old approval entity.
    - `[DELETE] backend/Modules/AuthenticationAndCredentials/ILoginApprovalCache.cs` — Permanently remove old approval cache.
    - `[MODIFY] backend/Data/AppDbContext.cs` — Replace `DbSet<LoginApprovalRequest>` with `DbSet<MfaChallenge> MfaChallenges`, configure FK + composite index `IX_MfaChallenges_UserId_Status_ExpiresAt`.
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Replace `LoginApprovalRequests` DDL with idempotent `CREATE TABLE IF NOT EXISTS "MfaChallenges"`, `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "MfaConsecutiveFailedAttempts" integer NOT NULL DEFAULT 0`, `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "MfaLockedUntil" timestamp with time zone NULL`, index `IX_MfaChallenges_UserId_Status_ExpiresAt`, and `DROP TABLE IF EXISTS "LoginApprovalRequests"`.
    - `[NEW] backend/Migrations/*_ReplaceLoginApprovalWithMfaOtp.cs` — EF Core migration matching the schema changes.
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs` — Remove `RequiresApproval`, `ApprovalRequestId`, `ApprovalToken`, `ApprovalExpiresAt`; add `bool RequiresMfa`, `Guid? MfaChallengeId`, `string? MfaChallengeToken`, `string? MaskedEmail`, `DateTime? MfaExpiresAt`, `int? RemainingSeconds`, `int? ResendCooldownSeconds`.
    - `[MODIFY] backend/Models/DTOs/SessionDTOs.cs` — Remove `PendingLoginApprovalDTO`, `LoginApprovalStatusRequestDTO`, `LoginApprovalStatusResponseDTO`; keep `SessionItemDTO`, `SessionsListResponseDTO`, `SessionLogItemDTO`, `SessionLogsResponseDTO`; add `MfaVerifyRequestDTO`, `MfaResendRequestDTO`, `MfaCancelRequestDTO`, `MfaResendResponseDTO`.
    - `[MODIFY] backend/Program.cs` — Bind `MfaSettings`, replace `ILoginApprovalCache` with `IMfaChallengeCache`, remove `ApprovalPollRateLimit`, add `MfaVerifyRateLimit` (20 req/min per IP) on `/api/Auth/mfa/*`.
  - **Verification:**
    - `dotnet build backend/Backend.csproj --configuration Release` (0 errors after Step 3/4 wiring, or verify model/cache unit tests).

- [x] **Step 3: Add Branded Email OTP Template & Non-Blocking `EmailJobKind.MfaOtpCode` Dispatch**
  - **Branch (STARS):** `step-2-mfa-email-otp-dispatch` (from `feature/mfa-email-otp-refactor`)
  - **Implementation note:** `EmailService.MfaOtpEmailSubject` constant; untrusted name/device/location fields are HTML-encoded; `EmailQueueItem.ToString()` redacts OTPs/tokens/temp passwords (SEC-18). Email filter: 51/51 passed; full backend: 1430/1430 passed.
  - **Target Files:**
    - `[MODIFY] backend/Modules/Email/IEmailService.cs` — Add `Task SendMfaOtpEmailAsync(string toEmail, string toName, string otpCode, int expiresInMinutes, string deviceName, string location);`.
    - `[MODIFY] backend/Modules/Email/EmailService.cs` — Implement `BuildMfaOtpEmail(...)` and `SendMfaOtpEmailAsync(...)` with clean Speedex-branded HTML template displaying the 6-digit code in large spaced monospace, exact expiry window (`5 minutes`), requesting device name + approximate location, and security warning ("If you did not attempt to sign in, change your password immediately"). Never log `otpCode` (`SEC-18`).
    - `[MODIFY] backend/Modules/Email/EmailBackgroundQueue.cs` — Add `EmailJobKind.MfaOtpCode = 4` and `EmailQueueItem.CreateMfaOtp(...)`.
    - `[MODIFY] backend/Modules/Email/EmailBackgroundWorker.cs` — Handle `EmailJobKind.MfaOtpCode` in `BuildContent` and `DispatchWithRetryAsync` without logging the OTP code.
    - `[NEW] backend/Tests/Email/MfaOtpEmailTests.cs` — Verify OTP email HTML formatting, expiry text, queue item creation, and zero plaintext OTP leakage in logs.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~Email" --configuration Release` (0 failures).

---

### Phase 3: Backend Core MFA Auth Workflow, Endpoints & Middleware Cleanup
- [x] **Step 4: Implement NIST SP 800-63B-4 MFA Challenge, Verify, Resend & Cancel in `AuthService`, `UserService`, `AuthController` & `SessionTimeoutMiddleware`**
  - **Branch (STARS):** `step-3-backend-mfa-auth-flow` (from `feature/mfa-email-otp-refactor`)
  - **Implementation note:** `MfaChallenge.Status` is now an EF concurrency token (DbContext + model snapshot; no schema change), so consuming a code runs `UPDATE ... WHERE "Status" = 'Pending'` and a concurrent replay fails with `MFA_CODE_ALREADY_USED`; the session INSERT rolls back in the same PostgreSQL transaction. `ApiResponseDTO` gained optional `RemainingAttempts` / `RetryAfterSeconds` (omitted from JSON when null). `MFA_LOCKED` returns `429` + `Retry-After` on `/login`, `/mfa/verify` and `/mfa/resend`; `MFA_RESEND_COOLDOWN` returns `429` + `Retry-After`; other MFA failures return `400`. Error codes: `MFA_INVALID_REQUEST`, `MFA_CHALLENGE_INVALID` (unknown id or bad token; never counts as a failed attempt), `MFA_INVALID_CODE`, `MFA_CODE_EXPIRED`, `MFA_CODE_ALREADY_USED`, `MFA_CHALLENGE_CANCELLED`, `MFA_LOCKED`, `MFA_RESEND_COOLDOWN`, `MFA_MAX_RESENDS_REACHED`. A time-expired but still `Pending` challenge can be resent (new 5-minute window, still capped by cooldown and 3 resends). The session reuses the device details captured at the password step. `UserService.ActivateAsync` (the actual Manager unlock method) clears `MfaConsecutiveFailedAttempts` / `MfaLockedUntil`. The middleware and `/api/auth/mfa/` skip rule were already done in Step 2. `AuthService` defaults to MFA **enabled** when `IOptions<MfaSettings>` is not injected; existing tests that need a session now complete the real OTP flow through `MfaTestHelper.LoginAndVerifyAsync` + `CapturingEmailQueue`. New `MfaEmailOtpFlowTests.cs` (36 tests) covers EC-1..EC-9 and EC-11. On the InMemory test provider (no transactions), EC-2 asserts the loser receives no tokens and the challenge references only the winner's session. Backend: 1466/1466 tests passed.
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs` — Remove `GetPendingLoginApprovalsAsync`, `RespondToLoginApprovalAsync`, `CancelLoginApprovalAsync`, `CheckLoginApprovalStatusAsync`; add:
      - `VerifyMfaOtpAsync(Guid challengeId, string challengeToken, string otpCode, string? ipAddress = null)`
      - `ResendMfaOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null)`
      - `CancelMfaChallengeAsync(Guid challengeId, string challengeToken)`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Replace `ILoginApprovalCache?` with `IMfaChallengeCache?`, inject `IEmailBackgroundQueue?` and `IOptions<MfaSettings>?` (optional defaults for backward-compatible test construction).
      - **`LoginAsync`:**
        - Keep exact credential, lockout, deactivation, archive, email-verification, and `AllowedSystems` checks (`SEC-09`).
        - Check `user.MfaLockedUntil > now` → return failure with `MFA_LOCKED` and remaining lockout seconds.
        - If `_mfaSettings.Enabled` and user has `STARS` access:
          - Supersede any prior `Pending` `MfaChallenge` for `user.Id` (`Status = "Expired"`, invalidate cache).
          - Generate 6-digit CSPRNG OTP (`RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6")`) + 256-bit `challengeToken`.
          - Compute `ChallengeTokenHash = TokenHasher.HashToken(challengeToken)` and `OtpCodeHash = ComputeOtpHmac(challengeId, otpCode)`.
          - Persist `MfaChallenge` (`ExpiresAt = now + OtpLifetimeSeconds`, `ResendAvailableAt = now + ResendCooldownSeconds`), reset `user.FailedLoginAttempts = 0` (password succeeded — **do NOT reset `MfaConsecutiveFailedAttempts`**!), stage `AuditLog`, `SaveChangesAsync()` (1 DB write).
          - Warm `IMfaChallengeCache` and enqueue `EmailJobKind.MfaOtpCode` into `IEmailBackgroundQueue` (non-blocking; fallback to `_emailService.SendMfaOtpEmailAsync` if queue is null).
          - Return `AuthResponseDTO` with `RequiresMfa = true`, `MfaChallengeId`, `MfaChallengeToken`, `MaskedEmail`, `MfaExpiresAt`, `RemainingSeconds`, `ResendCooldownSeconds` (empty JWT/RefreshToken).
      - **`VerifyMfaOtpAsync`:**
        - Validate format (6 digits) and check `IMfaChallengeCache` first (reject expired/consumed/bad-token in `< 0.5 ms`, 0 DB queries).
        - Load `MfaChallenge` + `User`; verify `ChallengeTokenHash` with `FixedTimeEquals`; enforce `Status == "Pending"`, `ExpiresAt > now`, `!ConsumedAt.HasValue`, and `user.MfaLockedUntil <= now`.
        - Verify `OtpCodeHash` with `FixedTimeEquals`:
          - **On mismatch:** Increment `user.MfaConsecutiveFailedAttempts++`. If `>= MaxConsecutiveFailedAttempts`, set `user.MfaLockedUntil = now.AddMinutes(LockoutDurationMinutes)`, mark challenge `Status = "LockedOut"`, evict cache, stage `AuditLog`, save, return `MFA_LOCKED`. Otherwise stage `AuditLog`, save, return `MFA_INVALID_CODE` with remaining attempts.
          - **On match:** Atomically mark `challenge.Status = "Verified"`, `challenge.ConsumedAt = now`; reset `user.MfaConsecutiveFailedAttempts = 0`, `user.MfaLockedUntil = null`; create `UserSession` (`sid`), issue JWT + hashed RefreshToken, update `user.LastActivityAt`/`ActiveSessionId`/`RefreshToken`, stage `AuditLog`, `SaveChangesAsync()` (1 DB write); update `IMfaChallengeCache` (`Verified`), warm `ISessionStateCache`, bump `SessionsVersion`; return full `AuthResponseDTO`.
      - **`ResendMfaOtpAsync`:**
        - Verify `ChallengeTokenHash`, `Status == "Pending"`, `user.MfaLockedUntil <= now`, `ResendAvailableAt <= now`, and `ResendCount < MaxResendsPerChallenge`.
        - Generate new 6-digit CSPRNG OTP, replace `OtpCodeHash`, increment `ResendCount`, update `ExpiresAt = now + OtpLifetimeSeconds`, `LastSentAt = now`, `ResendAvailableAt = now + ResendCooldownSeconds`.
        - **CRITICAL (NIST SP 800-63B-4 §3.1.3.2):** Explicitly **DO NOT** reset `user.MfaConsecutiveFailedAttempts`!
        - Save, update `IMfaChallengeCache`, enqueue new OTP email via `IEmailBackgroundQueue`, return updated `ExpiresAt`, `RemainingSeconds`, `ResendCooldownSeconds`, `ResendsRemaining`.
      - **`CancelMfaChallengeAsync`:**
        - Constant-time verify `ChallengeTokenHash`, mark `Status = "Cancelled"`, evict `IMfaChallengeCache`.
      - **`RevokeAllSessionsAndPendingChallengesAsync` (called on password change, reset, onboarding, lockout, deactivation — `SEC-17` / `SEC-20`):**
        - Revoke all active `UserSessions` **and** cancel/expire all `Pending` `MfaChallenges` + invalidate `IMfaChallengeCache`.
      - Remove all `LoginApproval*` methods and references.
    - `[MODIFY] backend/Modules/UserAccountManagement/UserService.cs` — Replace `LoginApprovalRequests` revocation in `DeactivateAsync` / `ArchiveAsync` with `MfaChallenges` revocation + `IMfaChallengeCache` invalidation; in `ReactivateAsync` (Manager unlock), also clear `MfaConsecutiveFailedAttempts = 0` and `MfaLockedUntil = null`.
    - `[MODIFY] backend/Controllers/AuthController.cs` — Remove `/pending-login-approvals` and `/login-approval/*` endpoints; add:
      - `[AllowAnonymous] [HttpPost("mfa/verify")] [EnableRateLimiting("MfaVerifyRateLimit")]`
      - `[AllowAnonymous] [HttpPost("mfa/resend")] [EnableRateLimiting("AuthRateLimit")]`
      - `[AllowAnonymous] [HttpPost("mfa/cancel")] [EnableRateLimiting("AuthRateLimit")]`
    - `[MODIFY] backend/Middleware/SessionTimeoutMiddleware.cs` — Replace `/api/auth/login-approval/*` skip rules with `/api/auth/mfa/`; remove `/api/auth/pending-login-approvals` from `isPassivePoll`.
  - **Verification:**
    - Replace `MultiSessionApprovalFlowTests.cs` with `MfaEmailOtpFlowTests.cs` covering all NIST SP 800-63B-4 rules & edge cases (see Section 5).
    - Update `ConcurrentSessionSecurityTests.cs`, `MultiSessionModelAndParserTests.cs`, `LoginPerformanceOptimizationTests.cs`, `SessionRevocationSecurityTests.cs`, and `AccountLockoutTests.cs` so 100% of backend tests pass.
    - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).

---

### Phase 4: STARS Frontend Cleanup & Direct-Login MFA Alignment
- [x] **Step 5: Remove Multi-Session Approval UI from `SessionTimeoutWatcher` & `SessionsTab`, and Upgrade Direct STARS `login.tsx` to 6-Digit OTP Verification**
  - **Branch (STARS):** `step-4-stars-frontend-mfa-cleanup` (from `feature/mfa-email-otp-refactor`)
  - **Implementation note:** Revocation and timeout detection no longer rely on the removed approval poll. The existing `useSessionTimeout` ping and refresh heartbeat, plus the global axios 401 interceptor, still raise `SESSION_REVOKED` / `SESSION_TIMEOUT`. The MFA endpoints return `400` / `429` and never `401`, so the interceptor does not touch them. The `SessionsTab` KPI grid now has 2 columns (Logged In / Logged Out). The URL-based `approvalRequestId` / `approvalToken` hand-off in `login.tsx` was removed. The OTP view is a single numeric input (`inputMode="numeric"`, `autoComplete="one-time-code"`, non-digits stripped, max 6). It clears the password once the password step passes. It shows `MM:SS` expiry synced from `remainingSeconds`; when the code expires, Verify is disabled and Resend stays available. Resend has a 60s cooldown (it honours `retryAfterSeconds` on `MFA_RESEND_COOLDOWN`) and is disabled on `MFA_MAX_RESENDS_REACHED`. Invalid codes show `remainingAttempts`. `MFA_LOCKED`, `MFA_CHALLENGE_INVALID`, `MFA_CODE_ALREADY_USED` and `MFA_CHALLENGE_CANCELLED` return the user to the login form with the server message. Cancel is a best-effort `POST /api/Auth/mfa/cancel`. Frontend: 75 files / 705 tests passed; `vite build` succeeded; `tsc` error count unchanged (240, all pre-existing in untouched files); 0 approval remnants in non-test source.
  - **Target Files:**
    - `[MODIFY] frontend/src/components/Auth/SessionTimeoutWatcher.tsx` — Permanently remove `pendingApprovals` state, `pollPendingApprovals` (eliminating all 5s/2s background polling!), `handleRespondApproval`, and the `LoginApprovalModal` JSX. Retain 100% of the `SESSION_REVOKED` / `SESSION_TIMEOUT` 10-second countdown logout modal.
    - `[MODIFY] frontend/src/components/Auth/SessionSupersededModal.css` — Remove unused `.login-approval-*` styles; keep countdown logout modal styles intact.
    - `[MODIFY] frontend/src/components/SessionsTab/SessionsTab.tsx` & `SessionsTab.css` — Permanently remove `pendingApprovals` state, `fetchPendingApprovals`, the `Pending Approvals` KPI card, and the inline Pending Login Requests section + `stars:session-approval-responded` listener. Retain `Logged In Sessions`, `Logged Out Sessions`, filter tabs, `Sessions` table, `Session Logs` tab, instant sync (`?sinceVersion=`), and `Revoke` / `Revoke All Others`.
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx` & `login.css` — Remove `PendingApprovalState`, polling loop, and `Waiting for Approval` view. When `POST /api/Auth/login` returns `requiresMfa: true`, render a clean Speedex OneUI 6-digit OTP verification view inside `.login-card` (6-digit code input, masked email notice, 5-minute server-synced countdown, Resend Code with 60s cooldown, Verify & Sign In → `POST /api/Auth/mfa/verify`, Cancel & Back to Login → `POST /api/Auth/mfa/cancel`), reusing `completeLogin()` on success.
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx` & `frontend/src/test/SessionsTab.test.tsx` — Remove old `LoginApprovalModal` assertions; add assertions verifying 0 calls to `/api/Auth/pending-login-approvals`, intact `SESSION_REVOKED`/`SESSION_TIMEOUT` handling, intact `SessionsTab` revocation & logs, and direct STARS login 6-digit OTP verification flow.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures).
    - `npm --prefix frontend run build` (0 TypeScript/Vite errors).

---

### Phase 5: Unified Portal (`Capstone-Frontend-Integration`) Confirmation Page (`/login/confirm`)
- [x] **Step 6: Create `/login/confirm` (`LoginConfirmationPage`) & Wire `LoginPage.tsx` to Route STARS MFA Logins**
  - **Branch (Capstone-Frontend-Integration):** `step-5-unified-login-mfa-confirmation-page` (from `feature/mfa-email-otp-refactor`)
  - **Implementation note:** The transient password is **not** put in router state, because browsers save `history.state` for session restore. `src/utils/mfaAuthFlow.ts` keeps an in-memory pending-challenge store (`setPendingMfaChallenge` / `getPendingMfaChallenge` / `clearPendingMfaChallenge`, which also wipes the password). Router state carries only `{ mfaChallengeId }`. Because the store is memory-only, no `sessionStorage` fallback was added: a refresh or direct visit to `/login/confirm` finds no challenge and redirects to `/login` (EC-12). Leaving the page without finishing (pagehide, or SPA navigation away; the unmount handler is deferred so it is StrictMode-safe) sends a best-effort `keepalive` `POST /api/Auth/mfa/cancel` and clears the store. `completeStarsLogin` and `finalizeAuthenticatedSession` moved into `mfaAuthFlow.ts` with their logic unchanged. They take a `PostLoginContext` (`navigate`, `startTransition`, `rememberMe`). One addition: after companion auth, `completeStarsLogin` returns early if the flow was aborted. The confirmation page treats `MFA_LOCKED`, `MFA_CHALLENGE_INVALID`, `MFA_CODE_ALREADY_USED` and `MFA_CHALLENGE_CANCELLED` as terminal: inputs are replaced by the server message, a lockout `MM:SS` countdown for `MFA_LOCKED`, and a Back to Login button. `MFA_INVALID_CODE` shows `remainingAttempts`. `MFA_CODE_EXPIRED` disables Verify and leaves Resend available. `MFA_RESEND_COOLDOWN` honours `retryAfterSeconds`. `MFA_MAX_RESENDS_REACHED` disables Resend. A bare `429` from `MfaVerifyRateLimit` shows a rate-limit countdown. `MFA_LOCKED` returned by `/login` is still handled by the existing `429` branch in `LoginPage`. The `tab-isolation-and-sso-handoff` companion-auth source checks now read `mfaAuthFlow.ts`. New tests transpile the real `mfaAuthFlow.ts` and cover EC-10 (multi-system companion auth after verify, ending on `/portal`), STARS-only routing with zero companion calls, onboarding/privacy routing, the memory-only store, and the cancel payload. Portal: 77/77 tests passed (baseline 61); `tsc` + `vite build` succeeded; 0 approval remnants in `src/`.
  - **Target Files:**
    - `[NEW] src/utils/mfaAuthFlow.ts` — Shared helper extracting `completeStarsLogin` and `finalizeAuthenticatedSession` (or clean shared session handoff utility) so both `LoginPage.tsx` and `LoginConfirmationPage.tsx` share identical post-MFA companion DMS/FOMS auth, onboarding, privacy-notice, single-system redirect, and `/portal` routing with zero duplicated logic.
    - `[NEW] src/pages/LoginConfirmationPage.tsx` & `[NEW] src/pages/LoginConfirmationPage.css` — Dedicated Unified Portal Confirmation Page wrapped in `<AuthHeroLayout>`:
      - Reads MFA challenge context from router `location.state` (with safe `sessionStorage` fallback for challenge metadata only; never persists passwords in `localStorage`). If no active challenge exists, redirects cleanly to `/login`.
      - Displays Speedex-branded header badge (`TWO-FACTOR VERIFICATION`), clear prompt showing the masked registered email (`Enter the 6-digit verification code sent to k***n@speedex.com`), **6-box accessible numeric OTP input** (auto-advance on digit entry, Backspace focus-back, full 6-digit clipboard paste support, numeric keypad `inputMode="numeric"`, `autoComplete="one-time-code"`).
      - Live server-synced 5-minute countdown timer (`MM:SS`), remaining attempts alert on invalid code, MFA lockout countdown banner if `MFA_LOCKED`.
      - **Verify & Continue** button (`POST {mfaBaseUrl}/api/Auth/mfa/verify`) with loading spinner.
      - **Resend Verification Code** button (`POST {mfaBaseUrl}/api/Auth/mfa/resend`) gated by live 60-second cooldown timer and remaining-resend count.
      - **Cancel & Back to Login** button (`POST {mfaBaseUrl}/api/Auth/mfa/cancel` with `keepalive: true`, clears challenge state, navigates back to `/login`).
      - Upon valid OTP verification: calls shared `completeStarsLogin(...)` → runs companion DMS/FOMS auth (if multi-system) → saves session → routes automatically to `/onboarding`, `/privacy-notice`, single-system dashboard, or `/portal`.
    - `[MODIFY] src/App.tsx` — Lazy-load and register `<Route path="/login/confirm" element={<LoginConfirmationPage />} />`.
    - `[MODIFY] src/pages/LoginPage.tsx` & `src/pages/LoginPage.css` — Permanently remove `pendingApproval`, `APPROVAL_POLL_INTERVAL_MS`, `sendCancelBeacon`, `/api/Auth/login-approval/*` polling effect, and `.approval-waiting-view` JSX/CSS. When STARS `POST /api/Auth/login` returns `data.requiresMfa === true && data.mfaChallengeId && data.mfaChallengeToken`, navigate cleanly to `/login/confirm` passing `{ mfaChallengeId, mfaChallengeToken, maskedEmail, expiresAt, remainingSeconds, resendCooldownSeconds, mfaBaseUrl: candidate, cleanId, rememberMe }` (plus transient password in router state for post-MFA companion auth).
    - `[MODIFY] tests/auth-routing-and-proxy.test.mjs` — Replace old login-approval assertions with tests covering `requiresMfa` redirect to `/login/confirm`, zero premature DMS/FOMS calls, OTP verification → companion auth → portal/dashboard routing, resend cooldown, cancel, and untouched DMS/FOMS fallback login paths.
  - **Verification:**
    - `node --test tests/auth-routing-and-proxy.test.mjs tests/tab-isolation-and-sso-handoff.test.mjs` (0 failures).
    - `npm run build` (0 TypeScript/Vite errors).

---

### Phase 6: Full Regression, Edge-Case Verification, Security Audit & Performance Benchmarks
- [x] **Step 7: Run Full Regression Suites, Edge-Case Matrix, 21/21 Security Audit & Performance Benchmarks**
  - **Branch (STARS):** `step-6-regression-security-and-perf-verification` (from `feature/mfa-email-otp-refactor`)
  - **Branch (Capstone-Frontend-Integration):** `step-7-portal-regression-verification` (from `feature/mfa-email-otp-refactor`)
  - **Actions:**
    1. **Backend Regression & Release Build:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures).
    2. **STARS Frontend Regression & Build:**
       - `npm --prefix frontend test` (100% pass, 0 failures).
       - `npm --prefix frontend run build` (0 errors).
    3. **Unified Portal (`Capstone-Frontend-Integration`) Regression & Build:**
       - `node --test tests/auth-routing-and-proxy.test.mjs tests/tab-isolation-and-sso-handoff.test.mjs` (100% pass).
       - `npm run build` (0 errors).
    4. **Security Audit Verification:**
       - Run `node scripts/generate-security-audit-pdf.mjs` and verify **21/21 security domains** pass (`SEC-06`, `SEC-08`, `SEC-09`, `SEC-17`, `SEC-18`, `SEC-20` all `COMPLIANT / VERIFIED`).
       - Verify zero remnants of `LoginApprovalRequest`, `ILoginApprovalCache`, `/login-approval`, or `/pending-login-approvals` remain anywhere in active source code.
    5. **Performance Verification:**
       - Run `node scripts/perf-test-runner.mjs` (if applicable against local backend) and targeted backend microbenchmarks verifying:
         - `POST /api/Auth/login` with `IEmailBackgroundQueue` completes without waiting on SMTP I/O (`< 50 ms` server processing).
         - Expired / consumed / invalid-token `POST /api/Auth/mfa/verify` rejects in `< 1 ms` with **0 DB queries** via `IMfaChallengeCache`.
         - **0** idle approval polling requests from `SessionTimeoutWatcher` and `SessionsTab`.

---

### Phase 7: Plan Archival, Comprehensive Report & Pull Requests (`gh`)
- [x] **Step 8: Archive Plan, Generate Report & Open PRs to `origin/main`**
  - **Actions:**
    1. Verify every step above is checked `[x]` and all tests/builds/audits passed.
    2. Archive this plan to `docs/archived_implementation_plans/MFA_EMAIL_OTP_REFACTORING_PLAN.md`.
    3. Write comprehensive report to `docs/reports/MFA_EMAIL_OTP_REFACTORING_REPORT.md` documenting:
       - All created, modified, and deleted files across both **STARS** and **Capstone-Frontend-Integration**.
       - Regression test results, edge-case verification results, security audit results (21/21), and before-vs-after performance metrics.
    4. Push feature branches (`feature/mfa-email-otp-refactor`) in both repos (backup branches `backup/main-before-mfa-email-otp-refactor` already verified on `origin`).
    5. Create PRs to `origin/main` in both repos using `gh pr create` (**no AI attribution** anywhere in commits, titles, or descriptions).

---

## 5. Edge-Case Verification Matrix (Mandatory Test Coverage)

| # | Edge Case | Expected Behavior |
| :-: | :--- | :--- |
| **EC-1** | **Valid 6-digit OTP within 5-minute window** | Succeeds once; creates `UserSession`, issues JWT (`sid`) + RefreshToken, resets `MfaConsecutiveFailedAttempts = 0`, marks challenge `Verified` + `ConsumedAt`, routes user to Onboarding / Privacy / Dashboard / Portal. |
| **EC-2** | **Single-use replay (same valid OTP submitted twice or concurrently)** | First succeeds; second is rejected immediately (`MFA_CODE_ALREADY_USED`) with **0** duplicate `UserSessions` created. |
| **EC-3** | **Expired OTP (> 300 seconds / > 5 minutes)** | Rejected with `MFA_CODE_EXPIRED` (`IMfaChallengeCache` rejects in `< 1 ms` with 0 DB queries); prompts user to resend or sign in again. |
| **EC-4** | **NIST 10-minute ceiling clamp** | Configuring `OtpLifetimeSeconds > 600` is strictly clamped to `600` seconds by `MfaSettings`; default is `300` seconds (Bird shorter-window guidance). |
| **EC-5** | **Resend does NOT reset consecutive failure counter (NIST SP 800-63B-4 §3.1.3.2)** | User enters 3 wrong codes → clicks Resend → enters 2 more wrong codes (total 5) → **MFA lockout triggers** (`MfaConsecutiveFailedAttempts == 5`), proving resend never resets the counter. |
| **EC-6** | **Old OTP invalidated on Resend** | After clicking Resend, entering the *previous* 6-digit OTP fails (and increments `MfaConsecutiveFailedAttempts`), while the *new* 6-digit OTP succeeds. |
| **EC-7** | **Resend cooldown & max resend cap** | Clicking Resend before 60 seconds returns `MFA_RESEND_COOLDOWN` (0 emails sent, 0 DB writes via cache). Exceeding 3 resends returns `MFA_MAX_RESENDS_REACHED`. |
| **EC-8** | **Consecutive failure cap & lockout enforcement** | Reaching `MaxConsecutiveFailedAttempts` (5, clamped ≤ 100) locks MFA for 15 minutes (`MfaLockedUntil`), invalidates pending challenges, and blocks both `/login` (post-password) and `/mfa/verify` until lockout expires or Manager reactivates. |
| **EC-9** | **Password change / reset / onboarding / deactivation while MFA challenge is pending (`SEC-17` / `SEC-20`)** | Immediately invalidates all `Pending` `MfaChallenges` and evicts `IMfaChallengeCache` alongside revoking all `UserSessions`. |
| **EC-10** | **Multi-system user (STARS + DMS + FOMS) via Unified Portal** | `/login` does NOT fire DMS/FOMS companion calls until `/login/confirm` verifies OTP; after OTP success, companion auth runs and user lands on `/portal` with all system tokens intact. |
| **EC-11** | **DMS-only or FOMS-only legacy accounts** | Bypass STARS MFA completely; login via DMS/FOMS fallback works identically to before. |
| **EC-12** | **Direct `/login/confirm` navigation without active challenge or page refresh** | Redirects safely back to `/login` without crashing or exposing any tokens. |
| **EC-13** | **Multi-session `SessionsTab` & `SessionTimeoutMiddleware` intact** | Concurrent sessions across devices remain visible in `SessionsTab`, individual revocation still triggers instant `401 SESSION_REVOKED`, per-session 15-min idle timeout still isolates idle sessions, and **0** calls are made to `/pending-login-approvals`. |

---

## 6. Post-Deployment Fix: MFA Login Routed to `/onboarding` Instead of `/login/confirm` (2026-12-06)

**Symptom:** Signing in as `MGR001` on `https://speedex-system.vercel.app` went straight to `/onboarding?employeeId=MGR001` instead of the `/login/confirm` verification page.

**Findings (root cause):**
- STARS PR #86 (backend + STARS frontend) was merged and deployed, but Capstone-Frontend-Integration PR #9 (`/login/confirm`) was still **open**, so Vercel was serving the pre-MFA `LoginPage.tsx` from `main`.
- The old page does not know `requiresMfa`. It treats the password-step response (`isSuccess: true`, empty tokens, `isPasswordChanged` left at its default `false`) as a completed first-time login and routes to `/onboarding`. No tokens are issued at that point, so the user lands on onboarding without a session.
- The new code on the PR #9 branch was already correct: it checks `requiresMfa` before any onboarding logic. The gap was the deployment order (backend shipped before the portal), plus one fall-through: a `requiresMfa: true` response missing `mfaChallengeId`/`mfaChallengeToken` would still reach the onboarding path.

**Changes:**
- `Capstone-Frontend-Integration/src/pages/LoginPage.tsx`: after the `/login/confirm` branch, any `requiresMfa === true` response stops with "Unable to start verification. Please try signing in again." and never reaches `completeStarsLogin` (no onboarding, no session, no companion calls).
- `STARS/frontend/src/Pages/login_page/login.tsx`: the same guard before `completeLogin`.
- Tests: `tests/auth-routing-and-proxy.test.mjs` (guard runs and returns before `completeStarsLogin`), `frontend/src/test/ConcurrentSessionHandling.test.tsx` (incomplete `requiresMfa` shows an error, no navigation, no token).
- No backend change: the response contract is correct, and filling profile flags in the pre-verification response would leak account state before the second factor.

**Verification:** Portal 78/78 tests pass, `npm run build` succeeds. STARS `ConcurrentSessionHandling` 19/19 pass.

**Required deployment action:** merge Capstone-Frontend-Integration PR #9 so Vercel serves `/login/confirm`. Until then, every STARS login on the portal misroutes to `/onboarding`. Going forward, merge and deploy the portal PR together with (or before) any backend auth-contract change.

---

## 7. Post-Deployment Fix: Signing In on a New Device Revoked the Other Device's Session (2026-12-06)

**Symptom:** While a user was signed in on Device A, signing in on Device B made Device A show the "Session Revoked" countdown modal (STARS). The Unified Portal then showed "This session was revoked from another device. Please sign in again."

**Findings (root cause):**
- The database was correct: Device A's `UserSessions` row was never revoked. The bug was in the in-memory `ISessionStateCache`.
- `AuthService.WarmSessionCache` (run after `VerifyMfaOtpAsync` and after the MFA-disabled direct login) **replaced** the user's cached entry with a map containing only the new session. Device A's `sid` dropped out of the cache, so `SessionTimeoutMiddleware` answered its next request with `401 SESSION_REVOKED` until the cache expired. Multi-session login was meant to keep both devices signed in.
- The same pattern existed in the legacy refresh fallback (`RefreshTokenAsync`, `Users.RefreshToken` path), which cached an entry with **no** session map. That pushed the middleware into its old single-session branch, which rejected every other device with `SESSION_SUPERSEDED` ("signed in on another device").

**Changes:**
- `backend/Modules/AuthenticationAndCredentials/AuthService.cs`: `WarmSessionCache` now calls `AddOrUpdateSession` (adds the new `sid` to the existing map). With no cached entry it does nothing, and the middleware rebuilds the full map from `UserSessions` on the next request. The legacy refresh fallback now calls `Invalidate` instead of caching an entry without a map.
- `backend/Middleware/SessionTimeoutMiddleware.cs`: removed the legacy `SESSION_SUPERSEDED` ("signed in on another device") rejection. The legacy path keeps only the inactivity check. A sign-in elsewhere never ends a session.
- `frontend/src/components/Auth/SessionTimeoutWatcher.tsx`: the fallback modal text is now "Session Ended / Your session has ended. Please log in again." (was "Signed In on Another Device").
- `Capstone-Frontend-Integration/src/pages/LoginPage.tsx`: `reason=session_revoked` now shares the neutral "Your session was ended. Please sign in again." banner with `session_terminated`. The "revoked from another device" text was removed.
- Kept on purpose: real revocations still end a session with `SESSION_REVOKED`: per-session Revoke and "Revoke All Others" in `SessionsTab`, password change/reset, onboarding, deactivation (`SEC-17` / `SEC-20`), plus the 15-minute per-session idle timeout.

**Tests:** new `MfaEmailOtpFlowTests.Verify_SecondDevice_KeepsFirstDeviceSessionValid`, which fails with `401` on the old code and passes now. `ConcurrentSessionSecurityTests` legacy middleware test renamed to `SessionTimeoutMiddleware_LegacyFallback_NeverSupersedesOtherDeviceSid`. Updated modal-text test in `ConcurrentSessionHandling.test.tsx`. Portal test asserts the "revoked from another device" text is gone.

**Verification:** backend 1469/1469, STARS frontend 706/706 + `vite build`, portal 78/78 + `npm run build`.

---

## 8. Report Paragraph: Email OTP Verification (verified against the implementation, 2026-12-06)

### 8.1 Claim-by-claim verification

| Claim in the draft paragraph | Status | Evidence in code |
| :-- | :-- | :-- |
| Six-digit one-time code sent to the registered email | Implemented | `GenerateOtpCode()` = `RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6")`; sent via `IEmailBackgroundQueue` (`EmailJobKind.MfaOtpCode`) to `User.Email` |
| Dedicated confirmation page | Implemented | Portal `/login/confirm` (`LoginConfirmationPage.tsx`); the direct STARS login has an inline verification view |
| Code of at least 6 digits | Implemented | `MfaSettings` clamps the length to exactly 6 |
| Valid for 10 minutes at most, shorter window used | Implemented, **X = 5 minutes** | `OtpLifetimeSeconds = 300`; `EffectiveOtpLifetimeSeconds` is clamped to 60..600 s; delivery and typing time count inside the window (the expiry is set when the code is generated) |
| Each code accepted only once | Implemented | On success the challenge moves `Pending` → `Verified` with `ConsumedAt`; `MfaChallenge.Status` is an EF concurrency token, so a concurrent replay fails with `MFA_CODE_ALREADY_USED` and creates no second session (`MfaEmailOtpFlowTests` EC-2) |
| Failed attempts limited to N consecutive failures | Implemented, **N = 5** | `MaxConsecutiveFailedAttempts = 5` (hard ceiling 100). The 5th failure locks verification for 15 minutes (`LockoutDurationMinutes`) and invalidates the pending code |
| Requesting a new code does not reset the failure count | Implemented | The counter lives on `User.MfaConsecutiveFailedAttempts`. Resend never touches it (`AuthService` comment and EC-5 test); only a successful verification or a manager reactivation resets it |
| Code invalidated after successful verification | Implemented | `Verified` + `ConsumedAt`; the cache entry is marked consumed |
| Short time-to-live, single-use, strict attempt limits | Implemented | As above; additionally 60 s resend cooldown, max 3 resends per challenge, old code invalid after resend (EC-6/EC-7) |
| Codes stored safely | Implemented (extra, can be cited) | Only `HMAC-SHA256(secret, challengeId:code)` is stored, compared with `CryptographicOperations.FixedTimeEquals`; codes are never logged |
| Authenticator-app (TOTP) or passkey support is a planned upgrade (CISA) | **Not in the implementation or this plan** | No TOTP or passkey code or plan item exists. Removed from the paragraph below |
| WorkOS point (account recovery) | **Not in the implementation** | Not about login codes and not used anywhere. Removed |
| "NIST-compliant" wording | **Avoided on purpose** | NIST (as quoted in the draft) does not accept email as an out-of-band channel, so the text says "follows the code-handling requirements" and states the limitation |

Not verified here: the exact NIST section number and the statement that NIST excludes email were taken from the draft and earlier plan text and were not re-checked against the NIST publication. Check them against the source before submitting.

### 8.2 Revised paragraph (only claims that exist in the implementation)

**Email One-Time Passcode (OTP) Verification.** After a correct password, the system verifies the login by sending a six-digit one-time passcode to the user's registered email address, which the user enters on a dedicated confirmation page. The design follows the code-handling requirements of NIST SP 800-63B-4 for out-of-band secrets, which call for a code of at least six digits that is invalid unless entered within 10 minutes (NIST, 2025, Sec. 3.1.3.2). Because NIST treats 10 minutes as a ceiling rather than a target, the system uses a shorter validity window of 5 minutes, counting email delivery and typing time inside it (Bird, n.d.). Codes are generated with a cryptographically secure random generator and stored only as a keyed hash. Each code is accepted only once, which provides replay resistance, and it is invalidated as soon as it is used. Failed attempts are limited to 5 consecutive failures, well under NIST's upper bound of 100; the fifth failure locks verification for 15 minutes. The failure count belongs to the account, so requesting a new code does not reset it; only a successful verification (or a manager reactivating the account) does. A new code can be requested at most 3 times per sign-in, no sooner than 60 seconds apart, and each new code immediately invalidates the previous one. These controls are consistent with the OWASP Multifactor Authentication Cheat Sheet, which recommends a short time-to-live, single-use codes, strict attempt limits, and invalidating the code after successful verification (OWASP, n.d.). The team notes that email is a lower-assurance channel: NIST does not permit email for out-of-band authentication, since an attacker who has a user's password may also control their inbox. The email OTP is therefore an added verification layer on top of the password, not a replacement for stronger authenticators.

**References:** NIST (2025), OWASP (n.d.), Bird (n.d.). The CISA reference was dropped because it supported only the planned-upgrade sentence; keep it only if you still cite it elsewhere.
