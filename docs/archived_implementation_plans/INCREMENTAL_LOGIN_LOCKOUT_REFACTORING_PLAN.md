# Implementation Plan: Standards-Based Incremental Login Lockout Refactoring

**Status:** COMPLETED (all steps verified; PRs opened)  
**Target Architecture:** Progressive Time-Bounded Account Lockout (`5` attempts/tier → `15m` → `30m` → `60m` ceiling) + Zero-DB / Zero-PBKDF2 Cache-First Rejection (`ILoginLockoutCache`) + Persistent-Login Activity Logging (`AuditLog`) & Non-Blocking Out-of-Band Security Alert Email (`IEmailBackgroundQueue`) + Self-Service Password Reset & Manager Early Unlock + Zero-Polling Client Countdown UI  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`) and **Capstone-Frontend-Integration** (`src/utils/rateLimiter.ts`, `src/pages/LoginPage.tsx`, `src/pages/LockedAccountPage.tsx`, `tests/**`)

---

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-incremental-login-lockout` | `feature/incremental-login-lockout` | `step-1-*` .. `step-5-*`, `step-7-*` |
| **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-incremental-login-lockout` | `feature/incremental-login-lockout` | `step-6-*` |

---

## 1. Current Architecture Analysis & Bottlenecks

### 1.1 Current Lockout Flow (Problems Identified)
Currently, STARS enforces a **hard permanent deactivation after 3 failed password attempts** (`AuthService.cs` line 76: `MaxFailedLoginAttempts = 3`):
1. **Permanent DoS Vector & High Support Overhead:** On the 3rd failed login, `AuthService.LoginAsync` sets `user.IsDeactivated = true` and `user.IsActive = false`, forcing every locked-out employee to contact a Manager for manual reactivation. Both **NIST SP 800-63B-4** and **OWASP** explicitly warn against permanent lockouts after 3 attempts because any attacker who knows an Employee ID can permanently disable staff accounts.
2. **Up to 3,000 ms Blocking Latency on Lockout Trigger:** On the 3rd failure, `AuthService.LoginAsync` synchronously awaits `SyncCompanionLockoutStatusAsync(user)` (up to 3 seconds timeout) to mark the user `"Locked"` in DMS and `"Inactive"` in FOMS. For a temporary self-expiring lockout, mutating companion databases would also cause **cross-system state drift** (STARS auto-unlocks after 15 minutes while DMS/FOMS would stay permanently locked).
3. **Unnecessary PostgreSQL & Tracking Overhead on Repeated Locked Attempts:** Every login attempt against an already-locked account queries PostgreSQL (`FindUserByIdentifier`) and allocates an EF Core tracked `User` entity, even though the account cannot log in until the lockout expires.
4. **Hardcoded `"3 consecutive"` Copy Across Three UIs:** `STARS/frontend/src/Pages/account_locked/account_locked.tsx`, `Capstone-Frontend-Integration/src/utils/rateLimiter.ts`, and `Capstone-Frontend-Integration/src/pages/LockedAccountPage.tsx` all hardcode `"3 consecutive failed login attempts"` and force a full-page redirect to the permanent Manager-reactivation screen.

### 1.2 Guardrails & Execution Rules
- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or editing source code.
- **Fullstack Alignment (Zero Disconnected Layers):** Every contract change (`code: "AUTH_LOCKED_OUT"`, `retryAfterSeconds`, `lockoutEndUtc`, `lockoutTier`, `remainingAttempts`, `UserResponseDTO.LockoutEndUtc`, `PATCH /api/User/{id}/unlock`) must be synchronized across **STARS Backend**, **STARS Frontend**, and **Capstone-Frontend-Integration**.
- **Optimal & Straightforward (Zero Overengineering):**
  - Zero new NuGet or npm packages — reuse existing `IMemoryCache`, `ApiResponseDTO<T>`, `AuthController` 429 + `Retry-After` handling, and existing `LoginPage.tsx` countdown infrastructure.
  - Centralize lockout reset logic into a single small `ClearLoginLockoutState(User)` helper instead of duplicating property clears across 6 methods.
  - Keep `ILoginLockoutCache` (`MemoryLoginLockoutCache`) small and focused, mirroring `IMfaChallengeCache` and `ISessionStateCache`.
- **Non-Breaking for DMS, FOMS, MFA, and Manual Deactivation:**
  - Manual Manager deactivation (`PATCH /api/User/{id}/deactivate`) remains 100% unchanged and continues syncing `"Locked"` / `"Inactive"` to DMS/FOMS.
  - Existing MFA OTP/TOTP lockout (`MfaConsecutiveFailedAttempts` / `MfaLockedUntil` / `MfaSettings`) remains independent and intact.
  - Legacy DMS-only and FOMS-only fallback login paths in `Capstone-Frontend-Integration` remain untouched, while STARS `AUTH_LOCKED_OUT` (HTTP 429) and `STARS_INVALID_CREDENTIALS` continue to short-circuit companion fallback immediately.
  - ~~STARS `Manager` role exemption~~ (**removed by owner decision — see Finding F-01**) and legacy auto-lockout self-heal (`IsDeactivated == true && LockoutReason == "FailedLoginAttempts"`) are preserved so no existing production accounts are stranded.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report with error logs and root cause, and notify the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Git Branching, Backup Points & PR Discipline:**
  - Fetch `origin` and branch cleanly from `origin/main` in both repositories.
  - Create and push backup branches (`backup/main-before-incremental-login-lockout`) from `origin/main` in both repos **before** any code edits.
  - Use one isolated step branch (`step-N-<short-name>`) per step; merge each step into `feature/incremental-login-lockout` only after its verification passes.
  - After full verification, open PRs to `origin/main` using `gh pr create` (**strictly zero AI attribution** — never mention Claude, AI, or assistants in commits, PR titles, or PR bodies).
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_REPORT.md` documenting all created/modified files, regression test results, edge-case verification results, and performance benchmark results.

---

## 2. Standards & Credible Source Justification for Every Value

Every threshold, lockout duration, escalation multiplier, ceiling, and unlock mechanism in this design is derived from authoritative security standards — **zero invented or blindly guessed values**.

| Parameter / Policy | Concrete STARS Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Failed Attempts per Tier** | **`5` consecutive failed attempts** (clamped `3..10`) | **OWASP Authentication Cheat Sheet & Blocking Brute Force Attacks** recommends 3–5 attempts before defensive throttling to tolerate human typos without aiding brute force. **CIS Benchmarks** & **PCI DSS v4.0 Req 8.3.4** cap invalid attempts at ≤ 10 (5 is the stricter enterprise baseline and aligns with STARS's existing `MfaSettings.MaxConsecutiveFailedAttempts = 5`). | [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) · [OWASP Blocking Brute Force Attacks](https://owasp.org/www-community/controls/Blocking_Brute_Force_Attacks) · [PCI DSS v4.0 Req 8.3.4](https://www.pcisecuritystandards.org/document_library/) |
| **Tier 1 Lockout Duration** (after 5 consecutive failures) | **`15` minutes** | **CIS Benchmarks** (Account Lockout Duration) & **NIST SP 800-53 Rev. 5 Control AC-7** specify a baseline temporary lockout of **≥ 15 minutes**, balancing brute-force mitigation against legitimate user availability. Also aligns with STARS's existing 15-minute MFA lockout (`MfaSettings.LockoutDurationMinutes`). | [NIST SP 800-53 Rev. 5 AC-7](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AC-07) · [CIS Benchmarks](https://www.cisecurity.org/cis-benchmarks) |
| **Tier 2 Lockout Duration** (after 5 more failures — 10 total) | **`30` minutes** (`2×` exponential backoff) | **PCI DSS v4.0 Requirement 8.3.4** mandates a **minimum 30-minute lockout** after up to 10 invalid attempts (or until an authorized admin verifies identity and unlocks). **OWASP Blocking Brute Force Attacks** recommends **2× exponential backoff** for progressive throttling. | [PCI DSS v4.0 Req 8.3.4](https://www.pcisecuritystandards.org/document_library/) · [OWASP Blocking Brute Force Attacks](https://owasp.org/www-community/controls/Blocking_Brute_Force_Attacks) |
| **Tier 3+ Lockout Duration (Ceiling / Cap)** (after 5 more failures — 15+ total) | **`60` minutes** (`2×` backoff, **hard cap at 60 min**) | **OWASP Blocking Brute Force Attacks** & **NIST SP 800-63B-4 §3.2.2** mandate placing an upper ceiling on progressive backoff (up to 1 hour) to prevent permanent DoS against legitimate users while throttling automated guessing to **≤ 15 attempts in the first hour and ≤ 5 attempts/hour thereafter** — far stricter than **OWASP ASVS v4.0.3 §2.2.1**'s 100 attempts/hour maximum. | [NIST SP 800-63B-4 §3.2.2](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP ASVS v4.0.3 §2.2.1](https://owasp.org/www-project-application-security-verification-standard/) |
| **No Permanent Account Deactivation on Failed Logins** | **`IsDeactivated` remains `false`** during temporary lockouts | **NIST SP 800-63B-4 §3.2.2** & **OWASP Authentication Cheat Sheet** discourage permanent lockouts on password failures because attackers can weaponize them for targeted Denial of Service (DoS). Temporary time-bounded lockouts auto-expire cleanly. | [NIST SP 800-63B-4 §3.2.2](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) |
| **Tier Clean-Window Decay** | **`24` hours** without failed attempts | Prevents a user who hit Tier 1 weeks ago from immediately jumping to Tier 2 on an unrelated future typo, while keeping sustained multi-hour attacks at the 60-minute ceiling. | [NIST SP 800-53 Rev. 5 AC-7](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AC-07) |
| **Immediate Unlock Paths** | **1) Auto-expiry** (`LockoutEndUtc <= now`)<br/>**2) Self-Service Password Reset** (`ResetPasswordAsync`)<br/>**3) Manager Early Unlock** (`PATCH /api/User/{id}/unlock`) | **OWASP ASVS §2.2.1** & **Microsoft Entra Smart Lockout** recommend self-service password reset to clear temporary lockouts; **PCI DSS v4.0 Req 8.3.4** explicitly allows authorized administrator unlock after identity confirmation. | [Microsoft Entra Smart Lockout](https://learn.microsoft.com/en-us/entra/identity/authentication/howto-password-smart-lockout) · [PCI DSS v4.0 Req 8.3.4](https://www.pcisecuritystandards.org/document_library/) |
| **HTTP Semantics** | **HTTP `429 Too Many Requests`** + `Retry-After: <seconds>` + `Code: "AUTH_LOCKED_OUT"` | **IETF RFC 6585 §4** & **RFC 9110 §10.2.3** standard semantics for temporary rate-limited/locked retries; natively parsed by both STARS Frontend and `Capstone-Frontend-Integration`. | [IETF RFC 6585 §4](https://datatracker.ietf.org/doc/html/rfc6585#section-4) · [IETF RFC 9110 §10.2.3](https://datatracker.ietf.org/doc/html/rfc9110#section-10.2.3) |
| **Security Activity Logging (`AuditLog`) on Lockout Ceiling & Persistent Retries** | Log structured **`authn_login_lock`** activity log on every tier ceiling trigger (5/5) + throttled **`authn_login_persistent_retry`** activity log if repeated attempts continue during an active lockout (once per cooldown window after `≥ 3` blocked retries), recording user ID, IP, device/browser, tier, and duration (**zero passwords/tokens — `SEC-18`**) | **OWASP Logging Cheat Sheet** mandates logging `authn_login_fail` and `authn_login_lock` events with timestamp, user ID, source IP, and user-agent while strictly excluding secrets. **NIST SP 800-53 Rev. 5 AU-2 (Event Logging) & SI-4 (System Monitoring)** and **OWASP ASVS v4.0.3 V7.2.1** require auditing authentication failures, lockouts, and persistent brute-force anomalies. Throttling during-lockout logs prevents log-flooding DoS. | [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [NIST SP 800-53 Rev. 5 AU-2](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AU-02) · [NIST SP 800-53 Rev. 5 SI-4](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=SI-04) · [OWASP ASVS V7](https://owasp.org/www-project-application-security-verification-standard/) |
| **Out-of-Band Security Alert Email to Linked Account Email** | Dispatch a non-blocking alert email via `IEmailBackgroundQueue` (`EmailJobKind.LoginLockoutSecurityAlert`) to `user.Email` **once per lockout tier trigger** (5/5 → Tier 1, 10/10 → Tier 2, 15/15 → Tier 3+), containing timestamp, attempt count, tier/cooldown duration, IP, device/browser, and a remediation action (*wait / reset password / contact Manager*) — **never sent on individual guesses 1–4 or blocked retries** | **OWASP Authentication Cheat Sheet** & **NIST SP 800-53 Rev. 5 AC-7 / SI-4** recommend out-of-band user notification when an account hits a lockout threshold due to repeated failed sign-ins so the legitimate owner is alerted to credential-guessing attacks, while strictly throttling emails per lockout window to prevent inbox mail-bombing / SMTP DoS. | [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) · [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [NIST SP 800-53 Rev. 5 AC-7](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AC-07) |

### Tier Progression Summary

| Escalation Stage | Trigger | Lockout Duration | `LockoutTier` | Max Attempts / Hour |
| :--- | :--- | :--- | :---: | :--- |
| Normal (No Lockout) | Failures 1–4 | None (returns `4..1 attempt(s) remaining`) | `0` | — |
| **Tier 1** | 5th failure in cycle 1 | **15 minutes** (900 s) | `1` | 5 |
| **Tier 2** | 5th failure after Tier 1 expires (10th total) | **30 minutes** (1,800 s) | `2` | 10 |
| **Tier 3 (Cap)** | 5th failure after Tier 2 expires (15th+ total) | **60 minutes** (3,600 s, capped) | `3` | ≤ 15 first hour, 5/hr after |

---

## 3. Performance-Optimal Target Architecture

### 3.1 End-to-End Incremental Lockout & Cache-First Flow

```mermaid
sequenceDiagram
    participant U as User Browser (Unified Portal / STARS Direct)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (ILoginLockoutCache)
    participant Q as IEmailBackgroundQueue (Pooled MailKit SMTP)
    participant DB as PostgreSQL (Users + AuditLogs)

    U->>API: POST /api/Auth/login { identifier, password }
    API->>Cache: TryGetActiveLockout(normalizedIdentifier)
    alt Cache Hit (LockoutEndUtc > utcNow)
        Note over API,Cache: 0 PostgreSQL queries, 0 PBKDF2 CPU (~0.1-0.2 ms)<br/>If blockedRetries == 3 (once/window): record persistent-retry Activity Log
        API-->>U: 429 Too Many Requests + Retry-After + { code: "AUTH_LOCKED_OUT", retryAfterSeconds, lockoutEndUtc, lockoutTier }
    else Cache Miss
        API->>DB: FindUserByIdentifier(identifier)
        alt DB Lockout Active (user.LockoutEndUtc > utcNow)
            API->>Cache: SetActiveLockout(user, lockoutEndUtc, lockoutTier)
            Note over API,DB: 0 PBKDF2 CPU, 0 DB writes
            API-->>U: 429 Too Many Requests + Retry-After + { code: "AUTH_LOCKED_OUT", retryAfterSeconds, lockoutEndUtc, lockoutTier }
        else Not Locked -> Verify PBKDF2 Password
            alt Password Incorrect (Non-Manager)
                Note over API: Decay LockoutTier to 0 if >24h since LastFailedLoginAt
                API->>DB: Increment FailedLoginAttempts (if >= 5: Tier++, LockoutEndUtc = now + [15|30|60]m, FailedLoginAttempts = 0, Stage authn_login_lock AuditLog) -> 1 SaveChangesAsync()
                alt Tier Triggered (5th Failure — Ceiling Reached)
                    API->>Cache: SetActiveLockout(user, lockoutEndUtc, lockoutTier)
                    API->>Q: Enqueue EmailJobKind.LoginLockoutSecurityAlert to user.Email (non-blocking, < 0.1 ms)
                    Note over API: 0 blocking DMS/FOMS HTTP calls (saves up to 3,000 ms!)
                    API-->>U: 429 Too Many Requests + Retry-After + { code: "AUTH_LOCKED_OUT", retryAfterSeconds, lockoutEndUtc, lockoutTier }
                else Attempts Remaining (1..4)
                    API-->>U: 200 OK { isSuccess: false, code: "STARS_INVALID_CREDENTIALS", remainingAttempts, message }
                end
            else Password Correct
                API->>DB: ClearLoginLockoutState(user) + proceed to MFA / Session (1 SaveChangesAsync)
                API->>Cache: Invalidate(user)
                API-->>U: 200 OK { isSuccess: true, data: AuthResponseDTO }
            end
        end
    end
```

### 3.2 Key Performance Optimizations

| Optimization | Before (Current) | After (Refactored) | Impact |
| :--- | :--- | :--- | :--- |
| **1. Cache-First Lockout Rejection (`ILoginLockoutCache`)** | Every attempt on a locked account hits PostgreSQL (`FindUserByIdentifier`) | `IMemoryCache` lookup keyed by normalized identifier (`EmployeeNumber`, `Email`, `Username`) with absolute TTL = `LockoutEndUtc` | **`< 0.2 ms`** rejection, **0 PostgreSQL queries**, **0 PBKDF2 hashing** (~100–250 ms CPU saved per blocked request) |
| **2. Eliminate Blocking Companion Sync on Temporary Lockout** | Awaits `SyncCompanionLockoutStatusAsync` (up to `3,000 ms` HTTP calls to DMS + FOMS) | Temporary lockouts do **not** mutate DMS/FOMS; `Capstone-Frontend-Integration` short-circuits fallback on HTTP 429 / `AUTH_LOCKED_OUT` | Saves **up to 3,000 ms** on lockout trigger & eliminates cross-system permanent-lock drift |
| **3. Single Atomic DB Save** | Multiple state mutations + session revocation + companion sync | Single `SaveChangesAsync()` per failure/tier trigger/success; active sessions on other devices are NOT DoS-revoked by external wrong-password guesses | Minimal DB round-trips & zero DoS session-kicking |
| **4. Zero-Polling Client Countdown (`deadlineMs`)** | Full-page redirect to static "Contact Manager" screen | Local `deadlineMs = Date.now() + retryAfterSeconds * 1000` with `sessionStorage` persistence and `1s` UI tick | **0 polling requests**, drift-free `MM:SS` countdown, auto-unlocks form at `00:00` |
| **5. Non-Blocking Security Alert Email & Throttled Activity Logging** | No user email notification on lockout; repeated attempts hit DB | `EmailJobKind.LoginLockoutSecurityAlert` enqueued onto `IEmailBackgroundQueue` (`< 0.1 ms`, 0 SMTP wait); persistent retries during lockout trigger at most 1 `AuditLog` per cooldown window | **0 ms SMTP blocking**, real-time user breach awareness, and **0 DB/inbox flood** under brute-force bursts |

### 3.3 Fullstack Contract Alignment

1. **Backend `ApiResponseDTO<T>` additions (optional/nullable, `WhenWritingNull` — 100% backward compatible):**
   - Existing: `Code`, `RemainingAttempts`, `RetryAfterSeconds`
   - New: `DateTime? LockoutEndUtc` and `int? LockoutTier`
2. **Backend `AuthController.Login` HTTP status mapping:**
   - When `result.Code == AuthService.AuthCodeLockedOut` (`"AUTH_LOCKED_OUT"`): sets `Response.Headers["Retry-After"] = (result.RetryAfterSeconds ?? 60).ToString()` and returns **`429 Too Many Requests`** (mirroring `MfaLocked`!).
3. **Backend `UserResponseDTO` additions:**
   - `DateTime? LockoutEndUtc`, `int LockoutTier`, `bool IsTemporarilyLocked` (computed: `LockoutEndUtc.HasValue && LockoutEndUtc.Value > DateTime.UtcNow`).
4. **Backend Manager Early Unlock endpoint:**
   - `PATCH /api/User/{id}/unlock` (`[Authorize(Roles = "Manager")]`) → calls `UserService.UnlockAsync(id, requestUserId)` which clears all login & MFA lockout fields, invalidates `ILoginLockoutCache`, logs an `AuditLog` entry, and returns `ApiResponseDTO<bool>.Success(true, "User account unlocked successfully.")`.
   - `UserService.ActivateAsync` also clears `LockoutTier = 0`, `LockoutEndUtc = null`, `LastFailedLoginAt = null`, and invalidates `ILoginLockoutCache` (handles both manually deactivated and legacy 3-attempt locked accounts).

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Feature Branches & Pre-Implementation Baselines
- [x] **Step 1: Create Backup Branches, Feature Branches & Capture Baselines (Both Repos)**
  - **Recorded baselines (`origin/main`, .NET SDK 9.0.321, Node 22.23.5 as pinned by CI):** STARS backend `1608/1608` passed · STARS frontend `718/718` passed (76 files) · Capstone-Frontend-Integration `80/80` passed.
  - **Step 2 result:** filtered verification `47/47` passed; full backend suite `1652/1652` passed (1608 + 44 new); `dotnet ef migrations has-pending-model-changes` reports no pending changes.
  - **Actions:**
    1. In **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-incremental-login-lockout` from `origin/main`.
       - Create & checkout feature branch `feature/incremental-login-lockout` from `origin/main`.
    2. In **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-incremental-login-lockout` from `origin/main`.
       - Create & checkout feature branch `feature/incremental-login-lockout` from `origin/main`.
    3. Record pre-implementation test baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm test` (in `Capstone-Frontend-Integration`)

---

### Phase 2: Backend Configuration, Schema, Migration & Cache Layer
- [x] **Step 2: Add `LockoutSettings`, `ILoginLockoutCache`, User Schema Columns, Migration & DTO Extensions**
  - **Branch (STARS):** `step-1-lockout-settings-schema-and-cache` (from `feature/incremental-login-lockout`)
  - **Target Files:**
    - `[NEW] backend/Modules/AuthenticationAndCredentials/LockoutSettings.cs` — Strongly-typed configuration (`section "LockoutSettings"`) with standards-based clamps:
      - `AttemptsPerTier = 5` (clamped `3..10` per OWASP / PCI DSS v4.0)
      - `TierDurationsMinutes = [15, 30, 60]` (each clamped `1..1440`, default fallback `[15, 30, 60]` per CIS / PCI DSS / OWASP 2× backoff)
      - `TierResetWindowHours = 24` (clamped `1..168`)
      - `PersistentRetryLogThreshold = 3` (clamped `1..20` — blocked attempts during an active lockout before logging `authn_login_persistent_retry` once per window)
      - Pure helper `GetLockoutDurationMinutes(int tier)` (1-indexed, capped at last element = `60` min).
    - `[NEW] backend/Modules/AuthenticationAndCredentials/ILoginLockoutCache.cs` — `LoginLockoutCacheEntry(Guid UserId, DateTime LockoutEndUtc, int LockoutTier)` + `ILoginLockoutCache` + `MemoryLoginLockoutCache`:
      - `TryGet(string identifier, out LoginLockoutCacheEntry? entry)`
      - `Set(User user, DateTime lockoutEndUtc, int lockoutTier)` (caches normalized `EmployeeNumber`, `Email`, and `Username` with `AbsoluteExpiration = lockoutEndUtc` and tracks per-`UserId` keys in a lightweight `ConcurrentDictionary<Guid, string[]>` for O(1) invalidation).
      - `RecordBlockedAttemptAndShouldLogPersistentRetry(Guid userId, int threshold = 3)` — atomic in-memory counter per lockout window; returns `true` **exactly once** when blocked attempts hit `threshold` so persistent brute-force retries are captured in `AuditLog` without flooding PostgreSQL on every request.
      - `Invalidate(Guid userId)`
    - `[MODIFY] backend/Modules/Email/EmailBackgroundQueue.cs`, `IEmailService.cs`, `EmailService.cs` & `EmailBackgroundWorker.cs`:
      - Add `EmailJobKind.LoginLockoutSecurityAlert = 5` and `EmailQueueItem.CreateLoginLockoutAlert(toEmail, toName, failedAttempts, lockoutTier, lockoutDurationMinutes, deviceName, ipAddress, occurredAtUtc)`.
      - Add `IEmailService.SendLoginLockoutAlertEmailAsync(...)` & HTML template in `EmailService.cs` alerting the user of persistent failed login attempts and the temporary cooldown (with timestamp, tier/duration, IP, device/browser, and clear remediation steps — zero secrets/passwords per `SEC-18`).
      - Handle `EmailJobKind.LoginLockoutSecurityAlert` in `EmailBackgroundWorker.cs` via the existing pooled MailKit SMTP worker (non-blocking, `< 0.1 ms` enqueue).
    - `[MODIFY] backend/Models/User.cs` — Add:
      - `public DateTime? LockoutEndUtc { get; set; }`
      - `public int LockoutTier { get; set; } = 0;`
      - `public DateTime? LastFailedLoginAt { get; set; }`
    - `[MODIFY] backend/Models/ApiResponseDTO.cs` — Add optional `[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]` properties:
      - `public DateTime? LockoutEndUtc { get; set; }`
      - `public int? LockoutTier { get; set; }`
    - `[MODIFY] backend/Models/DTOs/UserResponseDTO.cs` — Add `LockoutEndUtc`, `LockoutTier`, `IsTemporarilyLocked`.
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Add idempotent `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS` statements for `"LockoutEndUtc"`, `"LockoutTier"`, `"LastFailedLoginAt"`.
    - `[NEW] backend/Migrations/*_AddIncrementalLoginLockoutFields.cs` — Matching EF Core migration + `AppDbContextModelSnapshot.cs` update.
    - `[MODIFY] backend/Program.cs` & `[MODIFY] backend/appsettings.json` — Register `LockoutSettings` (`IOptions<LockoutSettings>`) and `AddSingleton<ILoginLockoutCache, MemoryLoginLockoutCache>()`; add `"LockoutSettings"` section to `appsettings.json`.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/LockoutSettingsAndCacheTests.cs` — Unit tests for `LockoutSettings` clamping, tier duration mapping (`1 -> 15m`, `2 -> 30m`, `3 -> 60m`, `4+ -> 60m`), and `MemoryLoginLockoutCache` multi-identifier hit/expiry/invalidation.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~LockoutSettingsAndCacheTests|FullyQualifiedName~DatabaseStartupDdlTests" --configuration Release` (0 failures).

---

### Phase 3: Backend Incremental Lockout Enforcement & Manager Early Unlock
- [x] **Step 3: Refactor `AuthService`, `AuthController`, `UserService` & `UserController` for Progressive Lockout**
  - **Step 3 result:** filtered verification `150/150` passed (`AccountLockoutTests` rewritten to 32 tests covering EC-01–EC-12 and EC-15–EC-17 plus the 429 / unlock controller mappings); full backend suite `1669/1669` passed. Implementation notes: `ILoginLockoutCache.Invalidate` runs **after** `SaveChangesAsync` in every reset path (so a concurrent login cannot re-warm the cache from the pre-reset row); the stored `LockoutTier` stops at the ceiling tier (`3`); the now-unused blocking `SyncCompanionLockoutStatusAsync` was removed; the legacy auto-lockout branch only matches rows without `LockoutEndUtc`, so a user manually deactivated after a temporary lockout gets the normal "deactivated" message; `UnlockAsync` refuses deactivated/archived accounts (reactivation stays with `ActivateAsync` and its companion sync).
  - **Finding F-01 — Manager exemption removed (owner decision, follow-up to Step 3):** STARS Managers are no longer exempt from the login lockout. A Manager now gets exactly the same temporary 5-attempt / 15–30–60 minute lockout as every other role: `AUTH_LOCKED_OUT` + 429, alert email, `authn_login_lock` audit entry. It still **never deactivates** the account, never revokes sessions and never syncs DMS/FOMS, and it expires on its own, so a Manager cannot be permanently stranded; another Manager can end it early with `PATCH /api/User/{id}/unlock`, or the Manager can use Forgot Password. The legacy self-heal for Manager rows permanently deactivated by the former 3-attempt rule is kept. Branch `step-2b-manager-temporary-lockout`; full backend suite `1670/1670` passed.
    - **Changed files:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (removed the `UserRole.Manager` early return in the password-failure path of `LoginAsync`); `backend/Tests/AuthenticationAndCredentials/AccountLockoutTests.cs` (`Login_StarsManager_IsNeverLockedOut` replaced by `Login_StarsManager_GetsTemporaryLockoutWithoutDeactivation`, new `Login_LockedManager_CanBeUnlockedByAnotherManager`).
  - **Branch (STARS):** `step-2-backend-incremental-lockout-auth-and-unlock` (from `feature/incremental-login-lockout`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Inject optional `IOptions<LockoutSettings>? lockoutSettings = null` and `ILoginLockoutCache? loginLockoutCache = null` (backward-compatible constructor defaults for all existing tests!).
      - Add constant `public const string AuthCodeLockedOut = "AUTH_LOCKED_OUT";`.
      - Add private helper `ClearLoginLockoutState(User user)` that resets `FailedLoginAttempts = 0`, `LockoutTier = 0`, `LockedOutAt = null`, `LockoutEndUtc = null`, `LockoutReason = null`, `LastFailedLoginAt = null`, and calls `_loginLockoutCache?.Invalidate(user.Id)`.
      - Add private helper `BuildLoginLockedFailure(DateTime lockoutEndUtc, int lockoutTier, DateTime now)` returning `ApiResponseDTO<AuthResponseDTO>` with `Code = AuthCodeLockedOut`, `RetryAfterSeconds`, `LockoutEndUtc`, `LockoutTier`, and clear message (e.g., `"Too many failed login attempts. Your account is temporarily locked for 15 minutes (Tier 1). Please try again in 15m 0s or use Forgot Password."`).
      - **`LoginAsync` fast path (top of method):** Check `_loginLockoutCache?.TryGet(dto.Identifier, out var cached)` — if hit and `cached.LockoutEndUtc > now`:
        - Call `_loginLockoutCache.RecordBlockedAttemptAndShouldLogPersistentRetry(cached.UserId, _lockoutSettings.EffectivePersistentRetryLogThreshold)` (default `3`). Only on the single threshold hit per window, log a structured `AuditLog` entry (`"Security Alert (authn_login_persistent_retry): Persistent login attempts continued during active Tier {tier} lockout from IP {ip} ({device})"`) so persistent attackers are visible in Activity Logs without degrading the `< 0.2 ms` fast path.
        - Return `BuildLoginLockedFailure(...)` immediately (**0 DB queries on normal blocked attempts, 0 PBKDF2**).
      - **`LoginAsync` DB check (after `IsArchived` / `IsDeactivated` / `IsEmailVerified` / `IsActive` checks, BEFORE PBKDF2):**
        - Keep legacy `IsDeactivated && LockoutReason == "FailedLoginAttempts"` handling intact for any pre-existing rows (Manager self-heals; non-Manager gets clear Manager-reactivation message).
        - Check `if (user.LockoutEndUtc.HasValue && user.LockoutEndUtc.Value > now)`: warm `_loginLockoutCache?.Set(user, user.LockoutEndUtc.Value, Math.Max(1, user.LockoutTier))` and return `BuildLoginLockedFailure(...)` (**0 PBKDF2, 0 DB writes**).
      - **`LoginAsync` password failure path:**
        - ~~Keep STARS `Manager` exemption intact (`STARS_INVALID_CREDENTIALS`, no lockout).~~ **Superseded by Finding F-01:** Managers get the same temporary lockout (never deactivation).
        - If `user.LastFailedLoginAt.HasValue && (failedAt - user.LastFailedLoginAt.Value) >= TimeSpan.FromHours(_lockoutSettings.EffectiveTierResetWindowHours)`, reset `user.LockoutTier = 0` and `user.FailedLoginAttempts = 0`.
        - Increment `user.FailedLoginAttempts++`, set `user.LastFailedLoginAt = failedAt`, `user.UpdatedAt = failedAt`.
        - If `user.FailedLoginAttempts >= _lockoutSettings.EffectiveAttemptsPerTier`:
          - Increment `user.LockoutTier++`.
          - Compute `durationMinutes = _lockoutSettings.GetLockoutDurationMinutes(user.LockoutTier)`.
          - Reset `user.FailedLoginAttempts = 0` (ready for next cycle after expiry).
          - Set `user.LockedOutAt = failedAt`, `user.LockoutEndUtc = failedAt.AddMinutes(durationMinutes)`, `user.LockoutReason = "FailedLoginAttempts"`.
          - **Do NOT set `IsDeactivated = true` / `IsActive = false`**, **do NOT revoke active sessions on other devices**, and **do NOT call blocking `SyncCompanionLockoutStatusAsync`**.
          - Stage `AuditLog` (`"Security Alert (authn_login_lock): Persistent failed login attempts reached ceiling ({attemptsPerTier}/{attemptsPerTier}). Account temporarily locked for {durationMinutes} minutes (Tier {user.LockoutTier}) from IP {ipAddress} ({deviceInfo.DeviceName}). Security alert email queued."`).
          - Single `await _db.SaveChangesAsync()`, populate `_loginLockoutCache?.Set(user, user.LockoutEndUtc.Value, user.LockoutTier)`.
          - If `!string.IsNullOrWhiteSpace(user.Email)`: enqueue `EmailQueueItem.CreateLoginLockoutAlert(...)` into `_emailQueue` (`< 0.1 ms`, non-blocking; fallback to fire-and-forget `_emailService.SendLoginLockoutAlertEmailAsync(...)` only when `_emailQueue` is null in legacy unit tests). Throttled to **1 email per tier trigger** to prevent inbox mail-bombing.
          - Return `BuildLoginLockedFailure(...)`.
        - Otherwise: `await _db.SaveChangesAsync()`, compute `remaining = attemptsPerTier - user.FailedLoginAttempts`, and return `ApiResponseDTO<AuthResponseDTO>.Failure($"Invalid credentials. {remaining} attempt(s) remaining.", "STARS_INVALID_CREDENTIALS")` with `RemainingAttempts = remaining`.
      - **`LoginAsync` password success path, `ResetPasswordAsync`, `ChangePasswordAsync`, `LogoutAsync` (full), `CompleteOnboardingAsync`:** Call `ClearLoginLockoutState(user)` so all reset paths clear tier + expiry + cache consistently.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - In `Login`: if `IsMfaLocked(result)` or `IsAuthLockedOut(result)` (`result.Code == AuthService.AuthCodeLockedOut`), set `Response.Headers["Retry-After"] = (result.RetryAfterSeconds ?? 60).ToString()` and return `StatusCode(StatusCodes.Status429TooManyRequests, result)`.
    - `[MODIFY] backend/Modules/UserAccountManagement/IUserService.cs` & `UserService.cs`:
      - Inject optional `ILoginLockoutCache? loginLockoutCache = null`.
      - Add `UnlockAsync(Guid id, Guid? requestUserId = null)`: clears login lockout (`FailedLoginAttempts = 0`, `LockoutTier = 0`, `LockedOutAt = null`, `LockoutEndUtc = null`, `LockoutReason = null`, `LastFailedLoginAt = null`) + MFA lockout (`MfaConsecutiveFailedAttempts = 0`, `MfaLockedUntil = null`), invalidates `_loginLockoutCache`, stages `AuditLog`, saves in 1 `SaveChangesAsync()`.
      - Update `ActivateAsync`: also clears `LockoutTier = 0`, `LockoutEndUtc = null`, `LastFailedLoginAt = null` and invalidates `_loginLockoutCache`.
      - Update `UserScalarProjection`, `ProjectToScalarAsync`, `MapProjectionToResponseDTO`, and `MapToResponseDTO` to include `LockoutEndUtc`, `LockoutTier`, and `IsTemporarilyLocked`.
    - `[MODIFY] backend/Controllers/UserController.cs`:
      - Add `[HttpPatch("{id:guid}/unlock")]` (`[Authorize(Roles = "Manager")]`) calling `_userService.UnlockAsync(id, requestUserId)`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/AccountLockoutTests.cs` — Update existing 3-attempt tests to the new 5-attempt incremental specification (Tier 1: 15m, Tier 2: 30m, Tier 3: 60m cap, auto-expiry, success reset, 24h decay, password reset unlock, Manager early unlock, Manager temporary lockout (F-01), legacy deactivated row self-heal, zero companion sync on temporary lockout, and `AUTH_LOCKED_OUT` + `RetryAfterSeconds` contract).
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~AccountLockoutTests|FullyQualifiedName~AntiEnumeration|FullyQualifiedName~Mfa" --configuration Release` (0 failures).

---

### Phase 4: STARS Frontend Alignment (Direct Login, Locked Page & Manager Early Unlock)
- [x] **Step 4: Update STARS Direct Login (`login.tsx`), `account_locked.tsx` & Manager Unlock UI (`SystemAdmin_Dashboard.tsx`)**
  - **Step 4 result:** new `IncrementalLoginLockout.test.tsx` `22/22` passed; full STARS frontend suite `740/740` passed (77 files = 718 baseline + 22 new); `npm --prefix frontend run build` succeeded (only the existing chunk-size warning); `npx tsc --noEmit -p tsconfig.json` shows 0 errors in the new/rewritten files; the project total dropped from 231 (`origin/main`, all pre-existing) to 226, and none of the remaining errors are new. Merged into `feature/incremental-login-lockout` (`4aecc37`, follow-up `d2631c2`). **Owner follow-up:** the tier is no longer shown in the UI (the login banner shows only the cooldown length, e.g. "15 min cooldown", plus the countdown; the account-locked countdown shows no tier). The plan's earlier "Tier 1 — 15 min cooldown" wording is superseded. The typing fix adds the `'warning'` variant to `DropdownAction` (`components/ui/ActionsDropdown.tsx`) and removes the duplicate, conflicting `DropdownAction` declaration in `components/ui/DataTable.tsx`. Implementation notes: shared helpers live in `[NEW] frontend/src/utils/loginLockout.ts` (`parseLoginLockout`, `computeLockoutDeadlineMs`, `formatCountdown`, per-identifier `sessionStorage` save/read/clear, and `useLockoutCountdown`, which computes seconds left from the clock on each render and ticks every 1 s with no network polling); the lockout banner is scoped to the typed identifier, so switching to another Employee ID re-enables the form, and it offers "Already unlocked? Try again" (clears only the local countdown after a password reset or Manager unlock, while the server still enforces the lockout); a `429` without `AUTH_LOCKED_OUT` (generic rate limit) keeps the existing "please wait N seconds" message, while the `Retry-After` header is used as the seconds fallback for `AUTH_LOCKED_OUT` bodies; a temporary-lockout message reaching the `200` path is also kept inline (never redirected to `/account_locked`); the dashboard badge uses `lockoutEndUtc > now` (zone-less timestamps read as UTC) and refreshes every 30 s only while a row is locked; `RecentEmployee` is now exported.
  - **Branch (STARS):** `step-3-stars-frontend-incremental-lockout-ui` (from `feature/incremental-login-lockout`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx`:
      - Add drift-free client-side temporary lockout state (`lockoutDeadlineMs`, `lockoutSecondsLeft`, `lockoutTier`, persisted in `sessionStorage` keyed by identifier).
      - On HTTP `429` with `code === 'AUTH_LOCKED_OUT'` (or `Retry-After` header): start live `MM:SS` countdown timer, display inline warning banner showing remaining time, current tier (e.g., *Tier 1 — 15 min cooldown*), and a direct **Forgot Password** recovery button; disable submit button until `lockoutSecondsLeft === 0`, then auto-re-enable.
      - Keep permanent restriction states (`deactivated`, `archived`, `on leave`, legacy permanent lockout) navigating to `/account_locked`.
    - `[MODIFY] frontend/src/Pages/account_locked/account_locked.tsx`:
      - Remove hardcoded `"3 consecutive failed login attempts"` copy.
      - Support both permanent restrictions (Deactivated / Archived / On Leave) and temporary lockout fallback (if navigated with `lockoutEndUtc` / `retryAfterSeconds`, render a live `MM:SS` countdown + "Return to Login" once expired, rather than falsely instructing Manager password reset).
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`:
      - Display a subtle **"Temporarily Locked (Xm left)"** badge on user rows where `isTemporarilyLocked === true` (`lockoutEndUtc > now`).
      - Add a Manager **"Unlock Account"** button calling `PATCH /api/User/{id}/unlock` with toast confirmation and immediate row refresh.
    - `[NEW] frontend/src/test/IncrementalLoginLockout.test.tsx` — Vitest unit tests verifying 429 `AUTH_LOCKED_OUT` countdown rendering, submit button disable/re-enable at expiry, permanent deactivation redirect preservation, and Manager unlock button behavior.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures) and `npm --prefix frontend run build` (0 TypeScript/Vite errors).

---

### Phase 5: Capstone-Frontend-Integration Alignment (Unified Central Login & Locked Account Page)
- [x] **Step 5: Align Unified Portal (`rateLimiter.ts`, `LoginPage.tsx`, `LockedAccountPage.tsx`) & Tests**
  - **Step 5 result:** full Unified Portal suite `89/89` passed (80 baseline + 9 new runtime tests that transpile and import the real `rateLimiter.ts`); `npm run build` (`tsc && vite build`) succeeded (only the existing chunk-size warning). Commit `0883baa` merged into `feature/incremental-login-lockout` (`8f241b4`); both branches pushed. **Owner follow-up from Step 4 applied:** the tier is not shown in the Portal UI either (the banner shows the cooldown length, e.g. "15 min cooldown", plus the `MM:SS` countdown); `lockoutTier` is still kept in `LockoutContext`. Implementation notes: the countdown is driven by `[NEW] src/hooks/useLockoutCountdown.ts`, which computes seconds left from the clock on each render and ticks every 1 s with no polling; the deadline prefers `retryAfterSeconds`, then the `Retry-After` header, then `lockoutEndUtc` (zone-less read as UTC), then 60 s; the lockout is stored per Employee ID (`speedex_login_lockout:<id>`), so typing another Employee ID re-enables the form, and the banner offers "Forgot password?" and "Already unlocked? Try again" (clears only the local countdown); a `429` without `AUTH_LOCKED_OUT` keeps the existing "Rate Limit Active" message; an `AUTH_LOCKED_OUT` body reaching a non-429 status is also handled inline; `isTerminalAccountState` now excludes "temporarily locked" messages, while the legacy permanent 3-attempt message still routes to `/locked-account`; `LockedAccountPage` lets a permanent reason win over any leftover temporary timing and pins a relative `retryAfterSeconds` once so the countdown does not drift. CSS added in `LoginPage.css` / `LockedAccountPage.css`. The existing source assertion that required the `"3 consecutive failed login attempts"` copy was inverted to forbid it. Local note: this repo commits part of `node_modules`; `npm ci` was needed to build, and the tracked `node_modules` files were restored afterwards (not committed).
  - **Branch (Capstone-Frontend-Integration):** `step-6-unified-portal-incremental-lockout-ui` (from `feature/incremental-login-lockout`)
  - **Target Files:**
    - `[MODIFY] src/utils/rateLimiter.ts`:
      - Extend `isStarsRecognizedErrorCode(code)` to recognize both `'STARS_INVALID_CREDENTIALS'` and `'AUTH_LOCKED_OUT'` (guarantees DMS/FOMS fallback is NEVER attempted when STARS temporarily locks an account).
      - Add `isTemporaryLockout(code, reason)` helper distinguishing temporary incremental lockouts (`AUTH_LOCKED_OUT` / `"temporarily locked"`) from permanent `isTerminalAccountState` (`deactivated`, `archived`, `on leave`, legacy permanent lockout).
      - Update `classifyLockoutReason` to remove hardcoded `"3 consecutive failed login attempts"` copy and accurately classify temporary vs permanent lockouts.
      - Extend `LockoutContext` with optional `lockoutEndUtc?: string` and `lockoutTier?: number`, plus `formatCountdown(seconds: number): string` (`MM:SS`).
    - `[MODIFY] src/pages/LoginPage.tsx`:
      - Enhance the existing `lockoutSeconds` state to track `lockoutDeadlineMs` + `lockoutTier` (persisted in `sessionStorage` so page refreshes preserve the active countdown).
      - On `starsRes.status === 429`: read `rawStars?.retryAfterSeconds` or `parseRetryAfterSeconds(starsRes, 60)` and `rawStars?.lockoutTier`, start drift-free `MM:SS` countdown, display a clear **Temporary Lockout Banner** with tier info + **Forgot password?** self-service unlock cue, and auto-re-enable login when countdown reaches `00:00`.
      - Keep `isTerminalAccountState` routing to `/locked-account` strictly for permanent restrictions (Deactivated, Archived, On Leave).
    - `[MODIFY] src/pages/LockedAccountPage.tsx`:
      - Support temporary lockout context gracefully (if a user visits `/locked-account` with an active `lockoutEndUtc`, show live `MM:SS` countdown and note that they can sign in again automatically once the timer expires or reset their password; keep the 3-step Manager Reactivation guide for permanent deactivation).
    - `[MODIFY] tests/auth-routing-and-proxy.test.mjs`:
      - Add regression & unit tests for `isStarsRecognizedErrorCode('AUTH_LOCKED_OUT')`, `isTemporaryLockout`, `isTerminalAccountState` (does not falsely treat temporary lockout as permanent deactivation), `formatCountdown`, and `classifyLockoutReason`.
  - **Verification:**
    - `npm test` and `npm run build` in `Capstone-Frontend-Integration` (0 failures, 0 build errors).

---

### Phase 6: Comprehensive Regression, Edge-Case & Performance Verification
- [x] **Step 6: Run Full Regression Suites, Edge-Case Matrix & Performance Benchmarks**
  - **Step 6 result:** new `LockoutPerformanceTests` `5/5` passed; full backend suite `1675/1675` passed (1670 + 5 new); `dotnet ef migrations has-pending-model-changes` reports no pending changes; STARS frontend `740/740` passed (77 files) and `npm --prefix frontend run build` succeeded; Unified Portal `89/89` passed and `npm run build` succeeded (both builds show only the existing chunk-size warning).
  - **Measured (Release, in-memory DB, local machine):** a blocked attempt through `ILoginLockoutCache` takes **~2.4–2.9 µs** (1,000 attempts in 2.4 ms) against **~237 µs** for a database-side rejection and **~102 ms** for a wrong-password attempt (DB read + PBKDF2 + save). The 5th failure for a `STARS,DMS,FOMS` user completes in **~109 ms** with 0 DMS/FOMS calls, even with companion mocks delayed 3 s each (the old blocking path waited up to 3,000 ms). The 0-query proof runs the 1,000 attempts through an `AuthService` whose `DbContext` is already disposed, so any database access would throw. Numbers are indicative, not CI thresholds (only `< 1 ms` mean and "cache faster than DB/PBKDF2" are asserted).
  - **Edge-case coverage:** EC-01–EC-08 walk one lifecycle in `EdgeCaseLifecycle_Ec01ToEc08_WalksEveryTierAndRecovers`; EC-13 is `Ec13_ManualManagerDeactivation_StillDeactivatesSyncsCompanionsAndBlocksLogin`; EC-09–EC-12 and EC-15–EC-17 stay asserted in `AccountLockoutTests`; EC-14 stays in the Portal `tests/auth-routing-and-proxy.test.mjs` (Step 5). Observation (no change made): `DeactivateAsync` does not invalidate `ILoginLockoutCache`, so a user manually deactivated while temporarily locked sees the countdown until the lockout expires (at most 60 min), then the deactivated message; they can't log in either way.
  - **Branch (STARS):** `step-4-lockout-regression-and-perf-verification` (from `feature/incremental-login-lockout`)
  - **Target Files:**
    - `[NEW] backend/Tests/AuthenticationAndCredentials/LockoutPerformanceTests.cs` — Performance & edge-case test suite measuring:
      1. **Cache-First Lockout Rejection Latency:** 1,000 consecutive blocked login attempts against a locked account via `ILoginLockoutCache` → assert mean latency `< 1 ms` per call and **0 DB queries / 0 PBKDF2 executions**.
      2. **Lockout Trigger Latency (No Blocking Companion Sync):** 5th failed login for a multi-system (`STARS,DMS,FOMS`) user completes without awaiting `DMS`/`FOMS` HTTP calls (verify `Times.Never` on companion mocks + fast completion).
      3. **Full Edge-Case Matrix (`EC-01` – `EC-14`):**

| ID | Edge Case | Expected Result |
| :--- | :--- | :--- |
| **EC-01** | Attempts 1–4 wrong password | Returns `STARS_INVALID_CREDENTIALS`, `RemainingAttempts = 4..1`, `IsDeactivated = false`, no lockout |
| **EC-02** | 5th wrong password (Tier 1) | HTTP `429`, `Retry-After: 900`, `Code: "AUTH_LOCKED_OUT"`, `LockoutTier = 1`, `LockoutEndUtc = now + 15m`, `IsDeactivated = false` |
| **EC-03** | Attempt during active lockout (even with **correct** password) | Rejected immediately from `ILoginLockoutCache` (`429`), does NOT increment counter or escalate tier |
| **EC-04** | Tier 1 expires → 5 more wrong passwords (Tier 2) | Escalates to `LockoutTier = 2`, `LockoutEndUtc = now + 30m` (`1800s`) |
| **EC-05** | Tier 2 expires → 5 more wrong passwords (Tier 3) | Escalates to `LockoutTier = 3`, `LockoutEndUtc = now + 60m` (`3600s`) |
| **EC-06** | Tier 3 expires → 5 more wrong passwords (Tier 4+) | Remains capped at **60 minutes** (`3600s`) — never unbounded |
| **EC-07** | Correct password after lockout expires | Succeeds, resets `FailedLoginAttempts = 0`, `LockoutTier = 0`, `LockoutEndUtc = null`, invalidates cache |
| **EC-08** | 24h clean window after prior Tier 1/2 lockout | Next failed login decays `LockoutTier` back to `0` before counting |
| **EC-09** | Self-Service Password Reset (`ResetPasswordAsync`) while locked | Immediately clears lockout state + invalidates `ILoginLockoutCache` so user can log in right away |
| **EC-10** | Manager Early Unlock (`PATCH /api/User/{id}/unlock`) while locked | Immediately clears login & MFA lockout + invalidates `ILoginLockoutCache` + logs AuditLog |
| **EC-11** | Multi-identifier cache consistency | Account locked via `EmployeeNumber` is also rejected from cache when retried via `Email` or `Username`, and all 3 keys invalidate on unlock |
| **EC-12** | STARS Manager temporary lockout (F-01) & legacy row self-heal | STARS Manager gets the same temporary tiered lockout as other roles, is never deactivated, keeps sessions and can be unlocked by another Manager; pre-existing legacy `IsDeactivated=true, LockoutReason="FailedLoginAttempts"` Manager row still self-heals |
| **EC-13** | Manual Manager Deactivation (`DeactivateAsync`) | Still sets `IsDeactivated = true`, syncs DMS/FOMS `"Locked"`/`"Inactive"`, and routes user to `/locked-account` |
| **EC-14** | Unified Portal DMS/FOMS fallback short-circuit | `AUTH_LOCKED_OUT` (429) from STARS never falls through to DMS or FOMS login endpoints |
| **EC-15** | Security Alert Email on Lockout Ceiling (Tier 1/2/3) | Reaching 5/5 failures enqueues exactly **1** `EmailJobKind.LoginLockoutSecurityAlert` to `user.Email` (containing tier, duration, IP, device, zero secrets); attempts 1–4 and retries during active lockout enqueue **0** additional emails (anti-mail-bombing) |
| **EC-16** | Activity Log (`AuditLog`) on Lockout Ceiling | Reaching 5/5 failures stages an `authn_login_lock` `AuditLog` entry with user ID, IP, device, tier, and duration in the same atomic `SaveChangesAsync()` |
| **EC-17** | Persistent Login Activity Log During Active Lockout | Continued attempts during an active lockout log exactly **1** `authn_login_persistent_retry` `AuditLog` entry per lockout window once the persistent-retry threshold (`3`) is reached — zero DB log flooding on 100+ rapid retries |

  - **Regression Commands:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (full backend suite — 0 failures)
    - `npm --prefix frontend test` & `npm --prefix frontend run build` (full STARS frontend suite — 0 failures)
    - `npm test` & `npm run build` in `Capstone-Frontend-Integration` (full Unified Portal suite — 0 failures)

---

### Phase 7: Archival, Comprehensive Report & Production PRs
- [x] **Step 7: Archive Plan, Generate Comprehensive Report & Open PRs via `gh`**
  - **Actions:**
    1. Mark all completed steps `[x]` in this plan and move it to:
       - `docs/archived_implementation_plans/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_PLAN.md`
    2. Create comprehensive report:
       - `docs/reports/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_REPORT.md`
       - Include: Standards references table, full list of created/modified files across both repos, regression test results, edge-case matrix (`EC-01`–`EC-17`) results, and performance benchmark numbers (before vs after).
    3. Push `feature/incremental-login-lockout` in both **STARS** and **Capstone-Frontend-Integration**.
    4. Open PRs targeting `main` (`origin/main`) in both repositories using `gh pr create`:
       - **Zero AI attribution** (no mention of Claude, AI, or assistants anywhere in commits, PR titles, or PR bodies).
       - Reference the backup branch (`backup/main-before-incremental-login-lockout`) in each PR description for instant rollback.

---

## 5. Summary of Files to Create / Modify

### STARS Repository
- **New Files:**
  - `backend/Modules/AuthenticationAndCredentials/LockoutSettings.cs`
  - `backend/Modules/AuthenticationAndCredentials/ILoginLockoutCache.cs`
  - `backend/Migrations/*_AddIncrementalLoginLockoutFields.cs`
  - `backend/Tests/AuthenticationAndCredentials/LockoutSettingsAndCacheTests.cs`
  - `backend/Tests/AuthenticationAndCredentials/LockoutPerformanceTests.cs`
  - `frontend/src/test/IncrementalLoginLockout.test.tsx`
  - `frontend/src/utils/loginLockout.ts`
  - `docs/reports/INCREMENTAL_LOGIN_LOCKOUT_REFACTORING_REPORT.md` (Phase 7)
- **Modified Files:**
  - `backend/Models/User.cs`
  - `backend/Models/ApiResponseDTO.cs`
  - `backend/Models/DTOs/UserResponseDTO.cs`
  - `backend/Data/DatabaseStartupDdl.cs`
  - `backend/Migrations/AppDbContextModelSnapshot.cs`
  - `backend/Modules/AuthenticationAndCredentials/AuthService.cs`
  - `backend/Modules/Email/EmailBackgroundQueue.cs`
  - `backend/Modules/Email/IEmailService.cs`
  - `backend/Modules/Email/EmailService.cs`
  - `backend/Modules/Email/EmailBackgroundWorker.cs`
  - `backend/Controllers/AuthController.cs`
  - `backend/Modules/UserAccountManagement/IUserService.cs`
  - `backend/Modules/UserAccountManagement/UserService.cs`
  - `backend/Controllers/UserController.cs`
  - `backend/Program.cs`
  - `backend/appsettings.json`
  - `backend/Tests/AuthenticationAndCredentials/AccountLockoutTests.cs`
  - `frontend/src/Pages/login_page/login.tsx` (+ `login.css`)
  - `frontend/src/Pages/account_locked/account_locked.tsx` (+ `account_locked.css`)
  - `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`

### Capstone-Frontend-Integration Repository
- **New Files:**
  - `src/hooks/useLockoutCountdown.ts`
- **Modified Files:**
  - `src/utils/rateLimiter.ts`
  - `src/pages/LoginPage.tsx` (+ `LoginPage.css`)
  - `src/pages/LockedAccountPage.tsx` (+ `LockedAccountPage.css`)
  - `tests/auth-routing-and-proxy.test.mjs`
