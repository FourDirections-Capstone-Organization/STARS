# Implementation Plan: Login Alert Self-Notification Fix, New Sign-In Email Dispatch & Centralized Email Design

> **Status:** COMPLETED (all phases verified; see `docs/reports/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_REPORT.md`)  
> **Problem Statement:**  
> 1. **Self-Login Toast Bug:** When logging in as the main account (or any account) in STARS, the user who is actually logging in can receive the warning toast *"New sign-in to your account: … If this wasn't you, review your active sessions."* for their **own** sign-in. A user must **never** see a "New sign-in" toast for their own login — they should **only** see it when they are **already logged in** and **someone else** (another session/device) signs into their account.  
> 2. **Missing Out-of-Band Email on Concurrent / Other-Session Sign-In:** When someone else logs into an already-signed-in STARS account, the account owner currently receives only an in-app toast/notification and **no email alert**.  
> 3. **Uncentralized Email Dispatch Templates & Raw Batch Task Emails:** Email templates in `EmailService.cs` duplicate inline HTML markup across methods, `SendTaskNotificationEmailAsync` and `SendOverdueEscalationEmailAsync` lack HTML encoding and dedicated `Build*` methods, and `EmailBackgroundWorker.BuildContent` falls through to raw unstyled `item.Message` for `EmailJobKind.TaskNotification` on the batch SMTP path. All email dispatches (new sign-in security alert, task notifications, overdue escalations, and verification emails) should share one **centralized HTML layout modeled on the Verify Email dispatch design**.  
> **Historical Context Reviewed:**  
> - `docs/archived_implementation_plans/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md`  
> - `docs/reports/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_REPORT.md`  
> - `docs/archived_implementation_plans/SESSION_REVOCATION_AUTO_LOGOUT_PLAN.md`  
> - `docs/archived_implementation_plans/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_PLAN.md`  
> **Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero new NuGet or npm packages.**

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, both the backup branch and feature branch will be created directly from `origin/main`. Each phase is isolated on its own `step-N-*` branch and merged into the feature branch before opening the PR to `origin/main`.

| Repository | Base / Target Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-login-alert-and-email-centralization` | `fix/login-alert-and-centralized-email-dispatch` | `step-1-backend-login-alert-and-centralized-email`, `step-2-frontend-self-login-alert-suppression`, `step-3-verification-archive-report-and-pr` |

- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_PLAN.md`
- **Comprehensive Report Destination (Post-Verification):** `docs/reports/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Compact, Optimal, Straightforward Code:** Keep changes strictly scoped to the login alert publishing/lookup path, centralized email layout/dispatch (`EmailService`, `IEmailService`, `EmailBackgroundQueue`, `EmailBackgroundWorker`), and frontend login-alert toast suppression. Reuse existing `ISessionStateCache`, `IEmailBackgroundQueue`, `AuthService`, `AuthResponseDTO`, `useSessionTimeout.ts`, `authRedirect.ts`, and `login.tsx` — zero new packages, zero new polling loops, zero overengineered abstractions.
- **Fullstack Alignment (Connected End-to-End):**
  - Backend snapshots pre-existing active session IDs (`TargetSessionIds`) at login time, skips live alert cache publishing and sign-in alert email dispatch when no other active session exists, and returns `loginAlertId` (optional, omitted when null) in `AuthResponseDTO`.
  - Backend dispatches the new sign-in email non-blockingly via `IEmailBackgroundQueue` (respecting the verified-only email guardrail `IsEmailVerified && !IsDeactivated && !IsArchived`) using the centralized Verify-Email layout, and routes task notification & overdue escalation emails through the same centralized layout across both single and batch SMTP paths.
  - Frontend immediately marks its own `loginAlertId` as seen on login completion (preventing same-browser sibling tabs from false-alerting), resolves `userId` consistently from the JWT during SSO bootstrap (`bootstrapIncomingAuth`), and suppresses login-alert checks on public/auth-transition routes.
- **Regression, Edge-Case & Performance Verification:**
  - Run full backend test suite (`dotnet test`), full frontend test suite (`npx vitest run`), and production build (`npm run build`) to ensure zero regressions in unrelated features (updating only login-alert tests whose old assertions expected solo logins to publish to arbitrary non-existent sessions).
  - Verify every edge case in the Edge-Case Verification Matrix (Section 5).
  - Run performance benchmarks confirming O(1) zero-DB `GET /api/Auth/ping` latency (`< 1 ms`), zero cache writes and zero email enqueues on solo logins, and non-blocking login latency when an email alert is enqueued.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a failure report in `docs/reports/`, and notify the user before retrying.
- **Archival, Reporting & PR Rules:** Once all phases are verified and checked off:
  1. Archive this plan to `docs/archived_implementation_plans/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_PLAN.md`.
  2. Write a comprehensive report to `docs/reports/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_REPORT.md` (files created/modified, root causes resolved, regression/edge-case/performance results, PR link).
  3. Push the backup branch and feature branch to `origin`, then create a PR into `origin/main` via `gh pr create` with clean engineering language and **zero AI/Claude attribution**.

---

## 2. Root Cause & Gap Analysis (Fullstack Audit)

A fullstack audit of `AuthService.cs`, `ISessionStateCache.cs`, `AuthController.cs`, `AuthResponseDTO.cs`, `EmailService.cs`, `EmailBackgroundQueue.cs`, `EmailBackgroundWorker.cs`, `useSessionTimeout.ts`, `authRedirect.ts`, `login.tsx`, and `main.tsx` identified **6 concrete root causes / gaps**:

| ID | Layer & Location | Root Cause / Gap | Real-World Failure Mode |
| :--- | :--- | :--- | :--- |
| **RC-1** | **Backend:** `AuthService.cs` (`L260-265`, `L1791-1813`, `L2824-2840`) | `PublishLoginAlert` is called **unconditionally on every sign-in**, even when **0 other active sessions** exist for the user. | Logging in as the main account (`0000`) when nobody else is logged in still plants a 5-minute `LoginAlertEvent` in `ISessionStateCache` RAM with no legitimate recipient. |
| **RC-2** | **Backend:** `ISessionStateCache.cs` (`L51-55`, `L178-192`) & `AuthService.cs` (`L1186-1217`) | `GetLatestOtherSessionLoginAlert` only checks `newest.SourceSessionId != currentSessionId` — despite its XML doc claiming *"Alerts older than the caller's own sign-in … are never returned"*, it tracks **neither** session creation timestamps **nor** which sessions were already active before the login. | Any session created **after** the alert (e.g., `SetPassword` / `CompleteOnboarding` at `AuthService.cs:1186` minting a fresh `UserSession` after temp-password login, or any session not equal to `alerts[0].SourceSessionId`) immediately receives the earlier sign-in's alert as a *"New sign-in"* toast for **itself**. |
| **RC-3** | **Frontend:** `authRedirect.ts` (`L535-558`) & `useSessionTimeout.ts` (`L27-30`) | `getLoginAlertSeenKey()` computes `stars_seen_login_alert_${userId || employeeId}`. During SSO handoff (`bootstrapIncomingAuth`), `employeeId` is written but `userId` is **not**, then `/api/Auth/me` later writes `userId`. | The `localStorage` dedup key silently switches mid-session (`stars_seen_login_alert_0000` → `stars_seen_login_alert_<guid>`), breaking client-side alert deduplication across tabs and reloads. |
| **RC-4** | **Frontend:** `login.tsx` (`L233-295`), `useSessionTimeout.ts` (`L193-221`), `main.tsx` (`L225`) | `<SessionTimeoutWatcher />` is mounted globally on all routes (including `/`, `/set-password`, `/onboarding`, `/terms-and-conditions`), and `login.tsx` never acknowledges its own login alert in `localStorage`. | If the same user re-logs in from another tab on the **same browser** (or transitions through login/onboarding while `authToken` is written before navigation), `useSessionTimeout` polls `X-Check-Login-Alert: true` and fires a false-alarm *"New sign-in"* toast for the user's own login. |
| **RC-5** | **Backend:** `AuthService.cs`, `EmailBackgroundQueue.cs`, `EmailBackgroundWorker.cs`, `EmailService.cs` | No email job (`EmailJobKind`) or builder exists to notify the account owner by email when another session/device signs into their account. | If the account owner's browser is minimized or they miss the 6-second toast, they receive no out-of-band email security alert (NIST SP 800-63B / OWASP). |
| **RC-6** | **Backend:** `EmailService.cs` (`L192-275`, `L332-382`) & `EmailBackgroundWorker.cs` (`L161-197`) | Email HTML is duplicated per method; `SendTaskNotificationEmailAsync` and `SendOverdueEscalationEmailAsync` lack HTML encoding and `Build*` methods; and `EmailBackgroundWorker.BuildContent` falls through to `_ => (item.Title, item.Message)` on the batch SMTP path for `TaskNotification`, sending raw unstyled text instead of HTML. | Inconsistent email branding across STARS dispatches, unescaped user/task content in task emails, and unstyled plain-text task notifications whenever emails are sent in batches. |

---

## 3. Target Architecture & Performance-Optimal Solution

### 3.1 Core Delivery Invariant (Toast + Email)

A session `S` receives a live *"New sign-in to your account"* toast — and the account owner receives a *"New Sign-In to Your Account"* email — **if and only if**:
1. **Concurrent / Other-Session Condition:** At least one **other active session** (`otherActiveSessionIds.Count > 0`) was **already signed in** before the new sign-in `E` occurred.
2. **Toast Targeting:** `E.SourceSessionId != S`, `S ∈ E.TargetSessionIds`, `E.NotificationId != lastSeenNotificationId`, `E` is within the 5-minute TTL, and `S` is not on the **same browser** that just initiated `E`.
3. **Email Guardrail & Non-Blocking Dispatch:** The new sign-in email is enqueued on `IEmailBackgroundQueue` (**0 ms SMTP wait** on login) only when `otherActiveSessionIds.Count > 0` **AND** `user.IsEmailVerified && !user.IsDeactivated && !user.IsArchived && !string.IsNullOrWhiteSpace(user.Email)`.

> [!NOTE]
> **Audit History Preserved:** Every authorized sign-in continues to persist its `NotificationType.SecurityAlert` row in PostgreSQL (staged in the same `SaveChangesAsync()` transaction as the `UserSession`) so the **Security & Logins** audit trail in `NotificationsTab` remains complete per NIST SP 800-63B / OWASP guidelines.

### 3.2 Centralized Email Design (Reference: Verify Email Dispatch)

`BuildEmailVerificationEmail` (`EmailService.cs:192-230`) defines the canonical STARS email design language:
- **Container:** `max-width: 600px; margin: 0 auto; padding: 20px; font-family: Arial, sans-serif; line-height: 1.6; color: #333;`
- **Heading:** `<h2 style='color: #1B254B;'>…</h2>` (or `#e74c3c` accent for urgent overdue escalation)
- **Greeting:** `<p>Dear {safeName},</p>`
- **Structured Content:** Clean narrative paragraphs + optional lightweight details/callout box (`background-color: #F8FAFC; border-left: 4px solid {accentColor}; border-radius: 5px; padding: 12px 16px;`)
- **Primary CTA Button:** Centered `<a href='{safeUrl}' style='background-color: #00A99D; color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; display: inline-block;'>…</a>`
- **Sign-off & Footer:** `<p>Best regards,<br/>{signOff}</p>` + `<hr style='border: none; border-top: 1px solid #eee; margin: 20px 0;'/>` + `<p style='font-size: 12px; color: #999;'>This is an automated message. Please do not reply to this email.</p>`
- **Security Hygiene:** Every dynamic value (`toName`, `title`, `message`, `deviceName`, `browser`, `os`, `location`, `ipAddress`, `taskTitle`, URLs) is strictly encoded via `WebUtility.HtmlEncode`, and security alerts never include tokens or passwords (SEC-18).

One internal helper in `EmailService.cs` — `BuildStandardEmailLayout(...)` — will render this centralized shell and be reused by:
1. `BuildEmailVerificationEmail` (reference layout, zero visual regression)
2. `BuildEmailChangeVerificationEmail`
3. **NEW:** `BuildNewSignInAlertEmail` (`EmailJobKind.NewSignInSecurityAlert`)
4. **Refactored:** `BuildTaskNotificationEmail` (`EmailJobKind.TaskNotification`, wired into both `SendTaskNotificationEmailAsync` and `EmailBackgroundWorker.BuildContent`)
5. **Refactored:** `BuildOverdueEscalationEmail` (`SendOverdueEscalationEmailAsync`)

### 3.3 End-to-End Flow

```mermaid
sequenceDiagram
    participant NewUser as User Signing In (Session B)
    participant API as STARS Backend (AuthService + AuthController)
    participant Cache as ISessionStateCache (IMemoryCache)
    participant DB as PostgreSQL (UserSessions + Notifications)
    participant Queue as IEmailBackgroundQueue -> EmailBackgroundWorker
    participant Existing as Already Signed-In Device (Session A)

    NewUser->>API: POST /api/Auth/login (or /mfa/verify or Trusted Device)
    API->>Cache: ResolveOtherActiveSessionIds (O(1) RAM)
    alt Cache miss (cold)
        API->>DB: Single indexed projection on IX_UserSessions_UserId_RevokedAt (< 1 ms)
    end
    API->>DB: Single SaveChangesAsync: INSERT UserSession B + INSERT SecurityAlert
    API->>Cache: WarmSessionCache(userId, Session B)

    alt Other active sessions exist (e.g. { Session A })
        API->>Cache: RecordLoginAlert(userId, alert with TargetSessionIds = { Session A })
        opt Verified & active user email
            API->>Queue: Enqueue NewSignInSecurityAlert (non-blocking, centralized Verify-Email layout)
        end
        API-->>NewUser: 200 OK (AuthResponseDTO with sessionId=B, loginAlertId=alert.Id)
        NewUser->>NewUser: markLoginAlertSeen(alert.Id) in localStorage (same-browser guard)
    else No other active sessions (Solo Login)
        Note over API,Cache: Skip RecordLoginAlert & Skip Email Enqueue (0 cache writes, 0 SMTP jobs)
        API-->>NewUser: 200 OK (AuthResponseDTO with sessionId=B, loginAlertId=null)
    end

    NewUser->>API: GET /api/Auth/ping (sid=B, X-Check-Login-Alert: true)
    API-->>NewUser: 204 No Content (NO self-toast!)

    Existing->>API: GET /api/Auth/ping (sid=A, X-Check-Login-Alert: true)
    Note over API,Cache: O(1) RAM: Session A in TargetSessionIds && sidA != sidB
    API-->>Existing: 200 OK { loginAlert } -> Shows warning toast!
```

### 3.4 Performance Optimization Summary

| Optimization | Before | After | Impact |
| :--- | :--- | :--- | :--- |
| **1. Solo-Login Short-Circuit** | Always acquires `_loginAlertLock`, allocates `LoginAlertEvent[]`, and writes `IMemoryCache` even when 0 other sessions exist. | Resolves pre-existing active sessions first (O(1) RAM on warm cache; single indexed `IX_UserSessions_UserId_RevokedAt` projection on cold cache). Skips cache write and email enqueue completely when count is 0. | **0 cache writes, 0 lock contention, 0 SMTP jobs** on solo logins; `Ping` short-circuits on `TryGetValue` miss (`< 0.05 ms`). |
| **2. O(1) `TargetSessionIds` Lookup on `Ping`** | Head-only `SourceSessionId != currentSessionId` check (misfires on newer sessions). | Bounded scan (`<= 5` items) with `HashSet<Guid>.Contains(currentSessionId)` — **0 DB queries**, O(1) RAM. | Mathematically eliminates self-alerts and stale-alert replays at `< 0.1 ms` per ping. |
| **3. Non-Blocking Background Email Dispatch** | No sign-in alert email; batch `TaskNotification` skipped HTML template. | Enqueues `NewSignInSecurityAlert` on `IEmailBackgroundQueue` (**0 ms added to login latency**); batch `EmailBackgroundWorker.BuildContent` builds centralized HTML for `TaskNotification` and `NewSignInSecurityAlert` over a single reused SMTP connection. | Zero login latency regression; consistent HTML across single and batch SMTP sends. |
| **4. Auth-Route Polling Guard & Stable Dedup Key** | Polls `X-Check-Login-Alert: true` even on `/login`, `/set-password`, `/onboarding`; dedup key drifts after SSO `/me`. | Skips `X-Check-Login-Alert` on public/auth-transition routes; decodes `userId` from JWT in `bootstrapIncomingAuth()`. | **0 wasted alert checks** during login/onboarding transitions; **0 duplicate toasts** from key drift. |

---

## 4. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and write a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-login-alert-and-email-centralization` directly from `origin/main`.
- [x] **0.3** Create feature branch `fix/login-alert-and-centralized-email-dispatch` directly from `origin/main`.

---

### Phase 1: Backend — Target-Session Scoped Login Alerts, Centralized Verify-Email Design & Email Dispatches
**Step Branch:** `step-1-backend-login-alert-and-centralized-email` (branched from `fix/login-alert-and-centralized-email-dispatch`)

- [x] **1.1 Add Optional `TargetSessionIds` to `LoginAlertEvent` & Harden `GetLatestOtherSessionLoginAlert`**
  - Edit `backend/Modules/AuthenticationAndCredentials/ISessionStateCache.cs`:
    - Add optional `IReadOnlySet<Guid>? TargetSessionIds = null` to `LoginAlertEvent` (default `null` preserves backwards compatibility for existing unit-test constructors).
    - Update `MemorySessionStateCache.GetLatestOtherSessionLoginAlert(Guid userId, Guid currentSessionId, Guid? lastSeenNotificationId)`:
      - Iterate the bounded newest-first array (`<= 5` entries, O(1)) skipping expired entries (`CreatedAtUtc < now - LoginAlertTtl`):
        - If `alert.SourceSessionId == currentSessionId` or `alert.NotificationId == lastSeenNotificationId`, stop and return `null` (caller has already seen this or signed in at/after this point).
        - If `alert.TargetSessionIds == null || alert.TargetSessionIds.Contains(currentSessionId)`, return `alert`.
      - Return `null` if no alert targets `currentSessionId`.
- [x] **1.2 Centralize Email Layout (Verify-Email Reference) & Add New Sign-In Security Alert Email**
  - Edit `backend/Modules/Email/EmailService.cs` & `backend/Modules/Email/IEmailService.cs`:
    - Add a clean private helper `BuildStandardEmailLayout(string heading, string recipientName, string bodyHtml, string? ctaText = null, string? ctaUrl = null, string headingColor = "#1B254B", string ctaColor = "#00A99D", string signOff = "STARS System Administrator", string footerNote = "This is an automated message. Please do not reply to this email.")` matching the exact visual style of `BuildEmailVerificationEmail` (`max-width: 600px`, `#1B254B` heading, `#00A99D` CTA button, `#333` body, `#eee` divider, `#999` footer).
    - Refactor `BuildEmailVerificationEmail` and `BuildEmailChangeVerificationEmail` to use `BuildStandardEmailLayout` with zero visual regression.
    - Add `NewSignInAlertEmailSubject = "STARS Security Alert: New Sign-In to Your Account"`, `BuildNewSignInAlertEmail(string toName, string deviceName, string browser, string operatingSystem, string location, string ipAddress, string signInMethod, DateTime occurredAtUtc)`, and `SendNewSignInAlertEmailAsync(...)` using `BuildStandardEmailLayout` (details box with Device, Browser/OS, Location, IP, UTC Time, Sign-In Method + `"Review Active Sessions"` CTA button to `_frontendUrl` + security warning note; strict `WebUtility.HtmlEncode`; no tokens/passwords).
    - Refactor `SendTaskNotificationEmailAsync` to delegate to a new `BuildTaskNotificationEmail(string toName, string title, string message)` built via `BuildStandardEmailLayout` (HTML-encoding `toName`, `title`, and `message`, with structured message card and `"View in STARS"` teal CTA button).
    - Refactor `SendOverdueEscalationEmailAsync` to delegate to a new `BuildOverdueEscalationEmail(string toName, string taskTitle, DateTime deadline)` built via `BuildStandardEmailLayout` (HTML-encoding `toName` and `taskTitle`, alert heading/CTA color `#e74c3c`, structured overdue details box).
  - Edit `backend/Modules/Email/EmailBackgroundQueue.cs` & `backend/Modules/Email/EmailBackgroundWorker.cs`:
    - Append `NewSignInSecurityAlert = 8` to `EmailJobKind`.
    - Add `Browser`, `OperatingSystem`, `SignInMethod` init properties and `EmailQueueItem.CreateNewSignInAlert(...)` factory method (preserving `ToString()` secret hygiene).
    - Wire `EmailJobKind.NewSignInSecurityAlert` and `EmailJobKind.TaskNotification` (calling `emailService.BuildTaskNotificationEmail(...)` instead of raw `item.Message`) in `EmailBackgroundWorker.BuildContent` and `DispatchWithRetryAsync`.
- [x] **1.3 Resolve Pre-Existing Active Sessions, Gate `PublishLoginAlert` & Enqueue Sign-In Alert Email in `AuthService.cs`**
  - Edit `backend/Models/DTOs/AuthResponseDTO.cs`:
    - Add `[JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public Guid? LoginAlertId { get; set; }`.
  - Edit `backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
    - Add `ResolveOtherActiveSessionIdsAsync(Guid userId, Guid excludeSessionId, DateTime now)`:
      1. **Fast path (O(1) RAM, 0 DB queries):** Read `_sessionStateCache?.Get(userId)?.ActiveSessions`; collect keys `!= excludeSessionId` with `LastActivityAt >= now - InactivityTimeout`.
      2. **Cold-cache fallback (1 indexed query on `IX_UserSessions_UserId_RevokedAt`):** Only when `ActiveSessions` is `null`, query `_db.UserSessions.AsNoTracking()` for `s.Id` where `s.UserId == userId && s.Id != excludeSessionId && s.RevokedAt == null && s.RefreshTokenExpiry > now && s.LastActivityAt >= inactivityCutoff`.
    - Add `EnqueueNewSignInAlertEmailAsync(User user, UserSession session, string fullName, string signInMethod, DateTime now)` enforcing the verified-only guardrail (`user.IsEmailVerified && !user.IsDeactivated && !user.IsArchived && !string.IsNullOrWhiteSpace(user.Email)`) and enqueueing `EmailQueueItem.CreateNewSignInAlert(...)` on `_emailQueue` (non-blocking, with safe fallback to `_emailService.SendNewSignInAlertEmailAsync` only when `_emailQueue == null`, catching non-fatal dispatch errors so login never fails).
    - Update the 3 sign-in paths (`LoginAsync`, `VerifyMfaOtpAsync`, `CompleteTrustedDeviceLoginAsync`):
      - Snapshot `otherActiveSessionIds` **before** calling `WarmSessionCache(user, session.Id, now)`.
      - Persist the `SecurityAlert` DB notification in `SaveChangesAsync()` as before.
      - When `otherActiveSessionIds.Count > 0`: publish `loginAlert with { TargetSessionIds = otherActiveSessionIds }` to `ISessionStateCache`, set `response.LoginAlertId = loginAlert.NotificationId`, and enqueue the new sign-in security alert email.
      - When `otherActiveSessionIds.Count == 0` (solo login): skip `PublishLoginAlert`, leave `response.LoginAlertId = null`, and skip sending the other-session sign-in email.
- [x] **1.4 Build & Merge Step 1**
  - Run `dotnet build` and targeted backend tests (`MultiDeviceLoginAlertTests`, `ConcurrentSessionSecurityTests`, `EmailChangeVerificationAndNotificationGuardrailTests`).
  - Commit and merge `step-1-backend-login-alert-and-centralized-email` into `fix/login-alert-and-centralized-email-dispatch`.

> [!NOTE]
> **Step 1 result:** `dotnet build` clean; full backend suite 2,156 / 2,156 passing. As anticipated in Section 1, the 4 solo-login persistence tests in `MultiDeviceLoginAlertTests` were updated in this step to the new contract (audit row persisted, `LoginAlertId == null`, nothing cached, 0 `NewSignInSecurityAlert` emails); the trusted-device variant now asserts the alert targets the still-signed-in first session and queues exactly 1 email. `TrustedDeviceAuthTests.EC02` now counts only MFA code emails, since the bypassed sign-in legitimately queues the new sign-in alert for the still-signed-in session. `BuildStandardEmailLayout` takes one extra optional `closingHtml` argument (content after the CTA button, e.g. the copy-link block) so the Verify Email layout is reproduced exactly. The remaining 3.1 edge-case and template tests are still pending.

---

### Phase 2: Frontend — Consistent Dedup Key, Same-Browser Self-Login Suppression & Auth-Route Guard
**Step Branch:** `step-2-frontend-self-login-alert-suppression` (branched from `fix/login-alert-and-centralized-email-dispatch`)

- [x] **2.1 Export `markLoginAlertSeen` & Add Auth-Transition Route Guard in `useSessionTimeout.ts`**
  - Edit `frontend/src/components/Auth/useSessionTimeout.ts`:
    - Export `markLoginAlertSeen(alertId: string | null | undefined, userIdOverride?: string | null): void` to write `stars_seen_login_alert_{userId}` safely to `localStorage` (swallowing quota errors).
    - Add a lightweight helper `isAuthTransitionRoute(pathname: string): boolean` covering `/`, `/login`, `/set-password`, `/onboarding`, `/terms-and-conditions`, `/verify-email`, `/reset-password`, `/forgotpassword_page`, `/account_locked`, `/change-password`.
    - In `passivePollHeaders()` / `checkSessionLiveness()`: omit `X-Check-Login-Alert` when on an auth-transition route so passive liveness never triggers a login toast mid-login or during onboarding.
- [x] **2.2 Acknowledge Own Login Alert on Login Completion & Fix SSO `userId` Extraction**
  - Edit `frontend/src/Pages/login_page/login.tsx`:
    - In `completeAuthenticatedLogin`, if `d.loginAlertId` is present (after `userId`/`employeeId` is resolved), call `markLoginAlertSeen(d.loginAlertId, uId)` so sibling tabs in the **same browser** do not display a false-alarm *"New sign-in"* toast for the user's own login (they still refresh notifications via `storage` event).
  - Edit `frontend/src/components/Auth/authRedirect.ts`:
    - In `bootstrapIncomingAuth()`, decode `userId` from the incoming JWT payload (`http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier`, `nameid`, `sub`) when not already provided, and store it via `setTabAuthItem('userId', ...)` so `getLoginAlertSeenKey()` never drifts between `employeeId` and `userId` after `/api/Auth/me`.
- [x] **2.3 Typecheck, Build & Merge Step 2**
  - Run `npm run build` and targeted frontend tests (`MultiDeviceLoginAlertToast.test.tsx`, `ConcurrentSessionHandling.test.tsx`).
  - Commit and merge `step-2-frontend-self-login-alert-suppression` into `fix/login-alert-and-centralized-email-dispatch`.

> [!NOTE]
> **Step 2 result:** `npm run build` clean; targeted suites `MultiDeviceLoginAlertToast`, `ConcurrentSessionHandling`, `SsoRootRouteRedirect` and `IncrementalLoginLockout` pass (84 / 84) with no test changes. `npx tsc --noEmit` reports 223 errors, below the 236 pre-existing baseline; the only one in a touched file (`allowedSystems` missing from `IncomingAuthResult` in `authRedirect.ts`) was already there. Notes for Phase 3: the login handler is named `completeLogin` (not `completeAuthenticatedLogin`); it calls `markLoginAlertSeen` after the `/api/Auth/me` block, keyed by the resolved `userId` (falling back to `employeeId`). `/`, `/login`, `/verify-email`, `/reset-password`, `/forgotpassword_page` and `/account_locked` already stop polling through `PUBLIC_AUTH_ROUTES` in `sessionSuperseded.ts`. The new `isAuthTransitionRoute` guard therefore mainly affects `/set-password`, `/onboarding`, `/terms-and-conditions` and `/change-password`: the revocation check still runs there, but without `X-Check-Login-Alert`. `bootstrapIncomingAuth()` now decodes the JWT once for both the role (when not provided) and the `userId`, and stores the `userId` as both `userId` and `accountId`.

---

### Phase 3: Regression, Edge-Case & Performance Verification, Archival, Report & PR
**Step Branch:** `step-3-verification-archive-report-and-pr` (branched from `fix/login-alert-and-centralized-email-dispatch`)

- [x] **3.1 Update & Expand Backend Tests (`backend/Tests/AuthenticationAndCredentials/MultiDeviceLoginAlertTests.cs` + Email Dispatch Tests)**
  - Update the 4 solo-login persistence tests to verify that solo sign-in (0 other active sessions) persists the `SecurityAlert` DB row, returns `LoginAlertId == null`, does **NOT** publish to `ISessionStateCache`, and enqueues **0** `NewSignInSecurityAlert` emails.
  - Verify that signing in while another active session exists publishes `LoginAlertEvent` with `TargetSessionIds` containing the pre-existing session(s), sets `LoginAlertId`, delivers `200 { loginAlert }` to the pre-existing session, returns `204 No Content` to the newly signed-in session, and enqueues 1 `NewSignInSecurityAlert` email to the user's verified email.
  - Add edge-case tests covering:
    - Post-login `/set-password` / `ChangeTemporaryPasswordAsync` session minting never triggers the earlier login's alert.
    - Cold-cache fallback (`_sessionCache.Invalidate(userId)` before Device B logs in) still resolves Device A from `UserSessions`, alerts Device A, and enqueues the sign-in alert email (never alerting Device B).
    - Expired/revoked prior sessions are excluded from `TargetSessionIds`.
    - Unverified / deactivated / archived users do **not** receive `NewSignInSecurityAlert` emails (verified-only guardrail).
    - Centralized email template tests for `BuildEmailVerificationEmail`, `BuildNewSignInAlertEmail`, `BuildTaskNotificationEmail`, `BuildOverdueEscalationEmail`, and `EmailBackgroundWorker` batch `TaskNotification` / `NewSignInSecurityAlert` rendering (shared Verify-Email structure, `#1B254B` / `#00A99D` styling, HTML-encoding of `<script>` payloads, zero secret leakage).
  - Add/retain performance benchmark verifying `Ping` stays `< 1 ms` with 0 DB queries and solo logins perform 0 cache alert writes and 0 email enqueues.
- [x] **3.2 Expand Frontend Tests (`frontend/src/test/MultiDeviceLoginAlertToast.test.tsx`)**
  - Add tests verifying:
    - `markLoginAlertSeen(alertId)` suppresses toast on same-browser tabs while preserving notification refresh.
    - `useSessionTimeout` omits `X-Check-Login-Alert` on auth-transition routes (`/`, `/set-password`, `/onboarding`, `/terms-and-conditions`) and sends it on dashboard routes (`/SystemAdmin_Dashboard`, `/OpAdmin_Dashboard`, `/OpEmployee_Dashboard`).
    - `bootstrapIncomingAuth()` extracts `userId` from JWT so `getLoginAlertSeenKey()` stays consistent before and after `/api/Auth/me`.
- [x] **3.3 Full Regression Suite & Production Build**
  - Run full backend test suite: `dotnet test backend/Tests/Backend.Tests.csproj` — confirm 0 regressions.
  - Run full frontend test suite: `npx vitest run` — confirm 0 regressions.
  - Run frontend production build: `npm run build` — confirm clean build.
- [x] **3.4 Archive Plan, Write Comprehensive Report & Open PR**
  - Check off all completed items across Phases 0–3.
  - Move this plan to `docs/archived_implementation_plans/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_PLAN.md`.
  - Write comprehensive report to `docs/reports/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_REPORT.md` including all created/modified files, root causes resolved, regression/edge-case/performance results, and PR link.
  - Merge `step-3-verification-archive-report-and-pr` into `fix/login-alert-and-centralized-email-dispatch`, push backup branch (`backup/main-before-login-alert-and-email-centralization`) and feature branch (`fix/login-alert-and-centralized-email-dispatch`) to `origin`.
  - Open Pull Request into `origin/main` via `gh pr create` (clean engineering summary, **zero AI/Claude attribution**).

> [!NOTE]
> **Step 3 result:** Full backend suite 2,190 / 2,190 passing (34 new tests: `CentralizedEmailLayoutTests` plus the target-session, EC-1…EC-8 and performance cases in `MultiDeviceLoginAlertTests`). Full frontend suite 983 / 984; the one failure is the known `AnnouncementExpiryAndArchive` hardcoded-date test, unrelated to this work. `npm run build` is clean. Two deviations from the plan text: (1) the "unverified user" case is tested against `EnqueueNewSignInAlertEmailAsync` directly (a theory over unverified / deactivated / archived / blank email), because an account with an unverified email cannot sign in at all, so an end-to-end sign-in cannot reach that guardrail; (2) the batch-path template tests call the worker's private `BuildContent` through reflection rather than widening its visibility. The auth-route guard test uses `/set-password`, `/onboarding` and `/terms-and-conditions` (the routes that still poll); `/` and `/login` already stop polling through `PUBLIC_AUTH_ROUTES`.

---

## 5. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| **EC-1** | Main account (`0000`) logs in when **no other session** is active (direct, MFA OTP/TOTP, or Trusted Device) | `SecurityAlert` audit row is persisted in **Security & Logins**; `PublishLoginAlert` is skipped (`LoginAlertId = null`); **0 sign-in alert emails** enqueued; `Ping()` returns `204 No Content`; **no toast** is shown to the user. |
| **EC-2** | Device A is already logged in; Device B (someone else) signs in | Device B gets `204 No Content` (**no self-toast**). Device A (`Session A ∈ TargetSessionIds`) gets `200 { loginAlert }` within `<= 5 s` (or `< 150 ms` on tab focus) and displays the warning toast. One `NewSignInSecurityAlert` email (Verify-Email centralized layout) is enqueued non-blockingly to the user's verified email. |
| **EC-3** | User logs in with temporary password (`Session 1`) and immediately completes `/set-password` or `/onboarding` (`Session 2`) | `Session 2` is not in any prior alert's `TargetSessionIds` and `/set-password` / `/onboarding` suppress `X-Check-Login-Alert`; **no self-toast** appears after reaching the dashboard. |
| **EC-4** | User logs in on Tab 2 of the **same browser** while Tab 1 is still open | Tab 2 receives `loginAlertId` and calls `markLoginAlertSeen(loginAlertId)` in shared `localStorage`; Tab 1 silently refreshes notifications without popping a false-alarm toast. |
| **EC-5** | Device A's 60-second `ISessionStateCache` entry expired (cold cache) before Device B signs in | `ResolveOtherActiveSessionIdsAsync` falls back to one indexed query on `IX_UserSessions_UserId_RevokedAt`, finds `Session A`, delivers the toast to Device A (never Device B), and enqueues the sign-in alert email. |
| **EC-6** | Prior session on Device A was already revoked or timed out (> 15 min inactive) before Device B signs in | Expired/revoked sessions are excluded from `TargetSessionIds`; `PublishLoginAlert` and sign-in email are skipped if no live other session remains. |
| **EC-7** | Cascade logins: Device A → Device B → Device C | Device C receives **no toast** (neither B's nor C's); Device A and Device B both receive Device C's alert. |
| **EC-8** | Account has unverified email (`IsEmailVerified == false`) when Device B signs in | Verified-only guardrail blocks `NewSignInSecurityAlert` email dispatch while keeping in-app toast & DB `SecurityAlert` intact. |
| **EC-9** | Task notification or overdue escalation contains HTML/script characters (e.g., `<script>`) or is sent via `EmailBackgroundWorker` batch path | Both single-item and batch SMTP paths render the centralized Verify-Email HTML layout with strict `WebUtility.HtmlEncode` (zero raw plain-text fallback, zero XSS injection). |
| **EC-10** | SSO handoff from Speedex Central Portal (`bootstrapIncomingAuth`) | `userId` is decoded from JWT immediately so `stars_seen_login_alert_{userId}` never drifts before/after `/api/Auth/me`. |
| **EC-11** | Existing `SESSION_REVOKED` / `SESSION_TIMEOUT` auto-logout flow | Completely untouched: `GET /api/Auth/ping` still returns `401 SESSION_REVOKED` and opens the 10-second countdown modal. |
