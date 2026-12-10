# Implementation Plan: Email Change Verification & Notification Delivery Guardrails

> **Status:** COMPLETE — implemented, verified and archived  
> **Scope:**  
> 1. **Verify-Before-Switch Email Change Flow (`PendingEmail`)** — When a Manager (`PUT /api/User/{id}`) or an Account User (`PUT /api/Profile/update-profile`) changes the email of a verified account, keep the current verified `Email` active and store the new address in `PendingEmail` until proven via a single-use, time-limited, SHA-256-hashed verification token. Automatically enqueue a verification email to the **new** address and a security alert to the **old** verified address, and support Resend & Cancel actions.  
> 2. **Hard Verified-Only Notification Email Guardrail** — Enforce `IsEmailVerified && !IsDeactivated && !IsArchived` at every operational email dispatch point (`NotificationService.SendNotificationAsync`, `NotificationService.SendBulkNotificationAsync`, and `OverdueCheckService.CheckOverdueTasksAsync`) so unverified, deactivated, or archived addresses never receive task notifications or overdue escalations.  
> 3. **Fullstack Alignment & Performance Optimization** — Expose `pendingEmail` / `pendingEmailRequestedAt` in existing `UserResponseDTO` and `AuthResponseDTO` payloads (zero extra frontend requests), update all Manager & Self-Service profile UIs to preserve the verified email until confirmed, add a partial index on `Users.PendingEmail`, and optimize `OverdueCheckService` with `.AsNoTracking()` scalar projections.  
> **Zero new NuGet or npm packages.**

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, both the backup branch and feature branch are created directly from `origin/main` (currently at `bf4e72e`). Each phase is isolated on its own `step-N-*` branch and merged into the feature branch before opening the PR to `origin/main`.

| Repository | Base / Target Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** | `origin/main` | `backup/main-before-email-change-verification-guardrails` | `feature/email-change-verification-guardrails` | `step-1-backend-pending-email-and-notification-guardrails`, `step-2-frontend-pending-email-ui-alignment`, `step-3-verification-archive-report-and-pr` |

> [!NOTE]
> **Phase 1 execution note (2026-12-10):** `origin/main` had advanced to `9770388` (PR #121, temp email removal & unified login redirect) by the time Phase 1 started, so the backup and feature branches were created from `9770388` instead of `bf4e72e`.

- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_PLAN.md`
- **Comprehensive Report Destination (Post-Verification):** `docs/reports/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Compact, Optimal, Straightforward Code:** Keep changes strictly scoped to the user update, email verification, notification dispatch, and profile/employee UI flows. Reuse existing `EmailVerificationToken` (concurrency token), `IEmailBackgroundQueue`, `TokenHasher`, and `EmailHelper` — no duplicate token tables, no overengineered abstractions, no new dependencies.
- **Fullstack Alignment:** Backend and frontend stay strictly connected:
  - Backend `UserResponseDTO` and `AuthResponseDTO` return `email` (verified), `pendingEmail`, and `pendingEmailRequestedAt`.
  - Frontend Manager views (`EmployeeDetailPanel.tsx`, `SystemAdmin_Dashboard.tsx`) and Self-Service profile views (`SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx`) use the server response as the single source of truth instead of optimistically overwriting `email` with an unverified address.
  - Resend (`POST /api/email-verification/admin-resend/{id}`) and Cancel (`DELETE /api/User/{id}/pending-email`) are wired directly into the UI.
- **Regression, Edge-Case & Performance Verification:**
  - Run full STARS backend test suite (`dotnet test`) and frontend test suite + production build (`npm test`, `npm run build`).
  - Verify all edge cases listed in Phase 3 (including `DatabaseStartupDdlUserColumnsTests` guard).
  - Measure and verify applicable performance metrics (zero extra SQL round-trips in `NotificationService`, `.AsNoTracking()` scalar projection in `OverdueCheckService`, non-blocking `IEmailBackgroundQueue` dispatch on email change, zero extra frontend fetches).
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a failure report explaining the errors and root cause, and notify the user before retrying.
- **Archival, Reporting & PR Rules:** Once every checkbox across all phases is checked and verified:
  1. Archive this plan to `docs/archived_implementation_plans/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_PLAN.md`.
  2. Write the comprehensive report to `docs/reports/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_REPORT.md` (files created/modified, root causes, standards alignment, regression/edge-case/performance results, PR URL).
  3. Push the backup branch (`backup/main-before-email-change-verification-guardrails`) and feature branch to `origin`, then open a PR to `origin/main` via `gh pr create` with **zero AI/Claude attribution** anywhere in commits, PR title, or PR body.

---

## 2. Codebase Audit & Credible Standards Alignment

### 2.1 Current Codebase Gaps (Confirmed by Fullstack Scan)

| # | Location | Current Behavior | Security / Operational Risk |
| :--- | :--- | :--- | :--- |
| **G-1** | `backend/Modules/UserAccountManagement/UserService.cs` (`L491-501`) | Immediately overwrites `user.Email = dto.Email` and sets `user.IsEmailVerified = false` for both Manager (`PUT /api/User/{id}`) and Self-Service (`PUT /api/Profile/update-profile`). | Overwrites verified identity before ownership is proven; immediately locks the user out of login (`AuthService.cs:156`) and password reset (`AuthService.cs:475`); no verification email is auto-sent; no security alert is sent to the old email; a typo permanently destroys the verified email. |
| **G-2** | `backend/Modules/Notifications/NotificationService.cs` (`L93-123`, `L133-186`) | `SendNotificationAsync` and `SendBulkNotificationAsync` project only `{ Email, FirstName, LastName }` and call `DispatchEmailAsync` **without** checking `IsEmailVerified`, `IsDeactivated`, or `IsArchived`. | **Zero notification guardrail:** any unverified email (whether from a new account or an unverified email change) immediately receives internal task notifications, comments, SLA warnings, and announcements. |
| **G-3** | `backend/Modules/Notifications/OverdueCheckService.cs` (`L113-130`) | Queries full tracked `User` entities (`db.Users.Where(u => recipientIds.Contains(u.Id)).ToListAsync()`) and calls `emailService.SendOverdueEscalationEmailAsync(recipient.Email, ...)` **without** checking `IsEmailVerified`, `IsDeactivated`, or `IsArchived`. | Sends overdue escalation emails to unverified/deactivated/archived addresses AND loads unnecessary tracked `User` columns on every overdue task. |
| **G-4** | `backend/Modules/UserAccountManagement/UserService.cs` (`L617`, `L632`) | Immediately syncs `user.Email` (the unverified new email) to FOMS via `_fomsService.ProvisionUserAsync(...)`. | Propagates an unverified email into companion systems before mailbox ownership is confirmed. |
| **G-5** | `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx` (`L513`), `SystemAdmin_Dashboard.tsx` (`L1864`, `L3688`), `OpAdmin_Dashboard.tsx` (`L9530`), `OpEmployee_Dashboard.tsx` (`L2208`) | All 5 UI edit flows optimistically overwrite `profile.email` / `setTabAuthItem('email', ...)` with the submitted email and show a generic *"updated successfully"* toast. | UI misleads both Managers and Account Users into believing the new email is active, with no pending-verification indicator, resend control, or cancel option. |

### 2.2 Credible Security Standards & Research Support

1. **OWASP Application Security Verification Standard (ASVS 4.0.3 / 5.0 — V2.2.3 & Identity Attribute Lifecycle):**
   - Treats changing a registered email address as a high-risk identity mutation equivalent to modifying an authentication factor.
   - Requires **verify-before-activate (pending state)**: keep the current verified email active until ownership of the new address is confirmed via a single-use, expiring, cryptographically secure token.
   - Requires **dual-inbox notifications**: send the confirmation link to the **new** email and an immediate **security alert** to the **old** email so the legitimate owner can detect and stop unauthorized changes.
   - Requires **re-authentication** (current password) before self-service email changes (already enforced on STARS self-service profile modals; preserved intact).
   - Requires **single active request state**: issuing a new email-change request invalidates any prior pending token.
2. **NIST SP 800-63B (Digital Identity Guidelines — Authentication & Lifecycle Management, §5.1.3 / §6.1.2):**
   - Treats binding/updating a registered contact channel as a lifecycle event requiring verification of the new binding prior to activation, rate-limited/throttled verification delivery (STARS 60-second cooldown + 24-hour expiry), and an out-of-band security alert to the previously registered channel.
3. **MITRE CWE Taxonomy:**
   - **CWE-620 (Unverified Identity/Credential Change)** & **CWE-287 (Improper Authentication):** Prevented by requiring mailbox ownership proof before mutating `User.Email`.
   - **CWE-200 / CWE-359 (Exposure of Sensitive Information to an Unauthorized Actor):** Prevented by gating all operational email notifications (`NotificationService`, `OverdueCheckService`) on `IsEmailVerified && !IsDeactivated && !IsArchived`.
4. **Empirical Security Studies & Industry Guidance (Pre-ATO / Account Takeover & Data Protection):**
   - **Pre-Account Takeover (Pre-ATO) & Email-Change Takeover Disclosures** (OWASP Authentication Cheat Sheet; HackerOne/Bugcrowd empirical findings): Unverified email swaps create two compounding vulnerabilities: (a) **silent information leakage** when operational emails route to a mistyped or attacker-controlled inbox, and (b) **account lockout / recovery hijacking** when the verified email is overwritten before confirmation.
   - **GDPR Art. 5(1)(d) (Accuracy) & Art. 32 (Security of Processing) / SMTP Sender Reputation Hygiene:** Automated systems must not transmit internal business notifications to unverified recipients, preventing unauthorized disclosure and hard-bounce reputation degradation.

### 2.3 Target Architecture & Performance-Optimal Design

```mermaid
flowchart TD
    A["Manager (PUT /api/User/{id})<br/>or Account User (PUT /api/Profile/update-profile)<br/>submits new email"] --> B{"Is account already<br/>email-verified?"}
    B -->|"No (Initial Onboarding Typo Fix)"| C["Update User.Email directly<br/>IsEmailVerified = false<br/>Enqueue verification link to newEmail"]
    B -->|"Yes (Verified Account)"| D["Keep User.Email unchanged<br/>Set User.PendingEmail = newEmail<br/>Generate SHA-256 token (24h TTL)"]
    D --> E["Non-blocking IEmailBackgroundQueue"]
    E --> F["1. Verification Email → newEmail<br/>(Verify Email Change link)"]
    E --> G["2. Security Alert → oldEmail<br/>(Notifies owner; notifications stay on oldEmail)"]
    D --> H["Operational Notifications<br/>(NotificationService & OverdueCheckService)<br/>Gate: IsEmailVerified && !IsDeactivated && !IsArchived"]
    H -->|"Until verified"| I["Delivered ONLY to verified oldEmail"]
    F -->|"User clicks /verify-email?token=..."| J["EmailVerificationService.VerifyEmailAsync<br/>(Atomic concurrency-protected swap)<br/>User.Email = PendingEmail; PendingEmail = null<br/>Sync FOMS + Alert oldEmail"]
    J --> K["Operational Notifications now<br/>route to verified newEmail"]
```

| Optimization | Implementation | Impact |
| :--- | :--- | :--- |
| **Zero Extra Queries in Notification Dispatch** | Add `u.IsEmailVerified, u.IsDeactivated, u.IsArchived` to the existing scalar `Select` projections in `NotificationService.SendNotificationAsync` and `SendBulkNotificationAsync`. | Same single SQL query; eliminates wasted queue/SMTP jobs for unverified, deactivated, or archived users. |
| **Non-Blocking Dual-Inbox Email Dispatch** | Enqueue both the new-email verification link and old-email security alert to the existing `IEmailBackgroundQueue` (`Channel<EmailQueueItem>`). | Zero SMTP blocking latency on `PUT /api/User/{id}` and `PUT /api/Profile/update-profile`. |
| **`OverdueCheckService` Scalar Projection & Filter** | Replace tracked `db.Users.Where(u => recipientIds.Contains(u.Id)).ToListAsync()` with `.AsNoTracking().Where(u => recipientIds.Contains(u.Id) && u.IsEmailVerified && !u.IsDeactivated && !u.IsArchived).Select(u => new { u.Email, u.FirstName, u.LastName })`. | Eliminates EF change-tracker overhead, avoids loading sensitive/large `User` columns (`PasswordHash`, `TotpSecretEncrypted`), and skips unverified recipients at the DB layer. |
| **Partial Index on `Users.PendingEmail`** | `CREATE INDEX IF NOT EXISTS "IX_Users_PendingEmail" ON "Users" (LOWER("PendingEmail")) WHERE "PendingEmail" IS NOT NULL` (plus EF configuration). | Keeps uniqueness checks O(log n) while occupying near-zero index space when no email changes are pending. |
| **Zero Extra Frontend API Calls** | Return `pendingEmail` and `pendingEmailRequestedAt` inside `UserResponseDTO` and `AuthResponseDTO`. | Dashboards immediately render the pending-verification state on save/login/load without firing extra `/api/email-verification/status/{id}` requests. |

---

## 3. Execution Plan (3 Concise Phases)

### Phase 1: Branch Setup, Backend Pending-Email Verification Flow & Notification Guardrails
**Branch:** `step-1-backend-pending-email-and-notification-guardrails` (from `feature/email-change-verification-guardrails`, branched from `origin/main`)

- [x] **1.1** Fetch `origin/main` and create backup branch `backup/main-before-email-change-verification-guardrails` from `origin/main`.
- [x] **1.2** Create feature branch `feature/email-change-verification-guardrails` from `origin/main`, then branch `step-1-backend-pending-email-and-notification-guardrails`.
- [x] **1.3** Schema & Startup DDL:
  - Add `PendingEmail` (`[MaxLength(100)] [EmailAddress] public string? PendingEmail { get; set; }`) and `PendingEmailRequestedAt` (`public DateTime? PendingEmailRequestedAt { get; set; }`) to `backend/Models/User.cs`.
  - Configure `PendingEmail` max length and partial index in `backend/Data/AppDbContext.cs`.
  - Add idempotent `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "PendingEmail" character varying(100) NULL;` and `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "PendingEmailRequestedAt" timestamp with time zone NULL;` plus partial index to `backend/Data/DatabaseStartupDdl.cs` (so `DatabaseStartupDdlUserColumnsTests` stays green).
  - Add EF Core migration for `PendingEmail` and `PendingEmailRequestedAt`.
- [x] **1.4** DTO Alignment:
  - Add `PendingEmail` and `PendingEmailRequestedAt` to `backend/Models/DTOs/UserResponseDTO.cs`, `backend/Models/DTOs/AuthResponseDTO.cs`, and `backend/Models/DTOs/EmailVerificationDTO.cs` (`EmailVerificationStatusDTO`).
  - Map both fields in `UserService.cs` (`UserScalarProjection`, `ProjectToScalarAsync`, `MapProjectionToResponseDTO`, `MapToResponseDTO`) and `AuthService.cs` (`BuildAuthResponse` / login / `GetMe`).
- [x] **1.5** Dual-Inbox Email Templates & Background Queue:
  - Add `SendEmailChangeVerificationAsync(toEmail, toName, verificationToken, verificationUrl)` and `SendEmailChangeSecurityAlertAsync(oldEmail, toName, pendingNewEmail, initiatedBy, completed, occurredAtUtc)` to `IEmailService` / `EmailService` (HTML-encoded, clear copy).
  - Add `EmailJobKind.EmailChangeVerification` and `EmailJobKind.EmailChangeSecurityAlert` factory helpers to `EmailBackgroundQueue.cs` (respecting `ToString()` secret hygiene) and dispatch cases in `EmailBackgroundWorker.cs`.
- [x] **1.6** Verify-Before-Switch Logic in `UserService` & Controllers:
  - Update `IUserService.UpdateAsync` / `UserService.UpdateAsync` to accept optional `string? frontendBaseUrl = null` (validated via `CorsPolicyHelper.IsOriginAllowed` in `UserController.Update` and `ProfileController.UpdateProfile`, matching `UserController.Register`).
  - When `dto.Email` differs from `user.Email`:
    - Check uniqueness against both `u.Email` and `u.PendingEmail` (case-insensitive, `u.Id != id`).
    - **If `!user.IsEmailVerified`:** update `user.Email = dto.Email`, keep `IsEmailVerified = false`, clear `PendingEmail`, generate fresh verification token, and enqueue verification email to `user.Email`.
    - **If `user.IsEmailVerified`:** keep `user.Email` and `user.IsEmailVerified = true` untouched; set `user.PendingEmail = dto.Email`, `user.PendingEmailRequestedAt = now`; generate fresh SHA-256 hashed `EmailVerificationToken` (24h expiry, invalidating any prior pending token); enqueue verification email to `dto.Email` AND security alert to `oldEmail`; do NOT sync unverified `PendingEmail` to FOMS; audit log the pending email change request.
  - Add `IUserService.CancelPendingEmailAsync(Guid id, Guid? requestUserId)` + `DELETE /api/User/{id:guid}/pending-email` in `UserController` (allowed for Manager or the account owner themselves) to clear `PendingEmail`, `PendingEmailRequestedAt`, `EmailVerificationToken`, and `EmailVerificationTokenExpiry` with audit logging.
- [x] **1.7** Verification Completion & Resend in `EmailVerificationService`:
  - In `VerifyEmailAsync(string token)`:
    - If `!string.IsNullOrWhiteSpace(user.PendingEmail)`: re-check uniqueness against `Users.Email`, atomically swap `user.Email = user.PendingEmail`, clear `PendingEmail` / `PendingEmailRequestedAt` / token / expiry, save with concurrency protection, sync updated verified email to FOMS (if configured and in `AllowedSystems`), enqueue completion alert to `oldEmail`, audit log `oldEmail -> newEmail`, and return success message confirming the email switch (without re-issuing temp credentials).
    - If `user.PendingEmail` is null: preserve existing initial onboarding verification flow untouched.
  - In `AdminResendVerificationAsync` and `ResendVerificationAsync`: allow resending when `!user.IsEmailVerified || !string.IsNullOrWhiteSpace(user.PendingEmail)`, targeting `user.PendingEmail ?? user.Email` (and using email-change template when `PendingEmail` is set), preserving the 60s cooldown and anti-enumeration generic response.
  - In `GetVerificationStatusAsync`: include `PendingEmail` and reflect `"Pending Email Change"` when `IsEmailVerified && PendingEmail != null`.
- [x] **1.8** Hard Notification Email Guardrails:
  - In `NotificationService.SendNotificationAsync` and `SendBulkNotificationAsync`: project `IsEmailVerified`, `IsDeactivated`, `IsArchived` in the existing query and only call `DispatchEmailAsync` when `IsEmailVerified && !IsDeactivated && !IsArchived`. (In-app `Notification` persistence remains intact.)
  - In `OverdueCheckService.CheckOverdueTasksAsync`: replace tracked full-entity load with `.AsNoTracking().Where(u => recipientIds.Contains(u.Id) && u.IsEmailVerified && !u.IsDeactivated && !u.IsArchived).Select(u => new { u.Email, u.FirstName, u.LastName })`.
- [x] **1.9** Backend Unit Tests:
  - Add comprehensive test suite `backend/Tests/UserAccountManagement/EmailChangeVerificationAndNotificationGuardrailTests.cs` covering:
    - Verified user email change (self + Manager) keeps `Email` unchanged, sets `PendingEmail`, enqueues verification to new email + security alert to old email, does not lock out user, does not sync unverified email to FOMS.
    - Unverified user email correction updates `Email` directly and sends verification to corrected email.
    - `VerifyEmailAsync` atomically swaps `PendingEmail -> Email`, clears pending fields, syncs FOMS, alerts old email, does not issue temp password, and blocks replay/concurrent redemption.
    - Duplicate email check against both `Email` and another user's `PendingEmail`.
    - `CancelPendingEmailAsync` clears pending state & invalidates token; unauthorized third party is rejected.
    - `AdminResendVerificationAsync` & `ResendVerificationAsync` resend to `PendingEmail` for verified accounts with a pending change.
    - `NotificationService` (`SendNotificationAsync` & `SendBulkNotificationAsync`) and `OverdueCheckService` NEVER send emails to unverified, deactivated, or archived users, and while a `PendingEmail` exists, notifications continue going ONLY to the verified `Email`.
  - Run `dotnet build` and `dotnet test` in `backend/`, commit, and merge `step-1-backend-pending-email-and-notification-guardrails` into `feature/email-change-verification-guardrails`.

> [!NOTE]
> **Phase 1 results (2026-12-10):**
> - New suite `EmailChangeVerificationAndNotificationGuardrailTests`: 27 tests, all passing. Full backend run: 2,155 passed, 1 failed. The failure was `KpiReportsIntegrationTests.Perf_SafeFormulaParser_1000CustomFormulaEvaluations_AreMemoizedAndFast`, a timing assertion that is unrelated to this change and passes 3 of 3 times when run alone.
> - `NotificationServiceOptimizationTests` seeded users without `IsEmailVerified`. Under the new verified-only guard, no email was queued and the test waited forever on `DequeueAsync`, hanging the full run. Its users are now marked verified (they are meant to be valid recipients), and the guard is unchanged.
> - EF Core cannot model an expression index, so `IX_Users_PendingEmail` (`LOWER("PendingEmail")`, partial) is created by migration SQL (`20261210070410_AddPendingEmailChange`) and `DatabaseStartupDdl`, matching `IX_Users_Lower_Email`. The EF model sets only `PendingEmail` max length.
> - `OverdueCheckService.CheckOverdueTasksAsync` is now `public` so the guard can be tested directly.
> - Re-submitting the current address or the address that is already pending changes nothing. This stops repeated saves from sending email after email; Resend, with its 60 s cooldown, is the way to send the link again.

---

### Phase 2: Frontend Fullstack Alignment (Manager & Self-Service Profile UIs)
**Branch:** `step-2-frontend-pending-email-ui-alignment` (from `feature/email-change-verification-guardrails`)

- [x] **2.1** Branch `step-2-frontend-pending-email-ui-alignment` from `feature/email-change-verification-guardrails`.
- [x] **2.2** Manager Employee Detail Panel (`frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`):
  - Add optional `pendingEmail?: string | null` and `pendingEmailRequestedAt?: string | null` to the employee profile type.
  - On save (`PUT /api/User/${userId}`), read `res.data?.data` so `profile.email` stays on the verified email and `profile.pendingEmail` is populated; show a clear toast when an email change requires verification (*"Verification email sent to `<newEmail>`. Notifications will remain on `<currentEmail>` until verified."*).
  - In the Personal Information Email Address row, when `profile.pendingEmail` is present, render a clean inline status badge/note (`Pending verification: <pendingEmail>`) with **Resend Verification** (`POST /api/email-verification/admin-resend/{id}`) and **Cancel Change** (`DELETE /api/User/{id}/pending-email`) actions.
- [x] **2.3** Manager Dashboard (`frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`):
  - Map `pendingEmail` and `pendingEmailRequestedAt` when loading the employee directory (`L5507` area) and when saving the employee edit modal (`L1844-1878`), preserving verified `email` from the server response.
  - In the Manager's own Profile edit handler (`L3682-3695`), read `res.data?.data` from `PUT /api/Profile/update-profile`: keep `setTabAuthItem('email', saved.email)` on the verified email, track `pendingEmail` in state (and tab auth/session if needed), display a clean pending-email notice with a **Cancel** action, and show an accurate toast.
- [x] **2.4** Self-Service Profile Dashboards (`frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` & `frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`):
  - In `performSave` (`OpAdmin_Dashboard.tsx:9525`, `OpEmployee_Dashboard.tsx:2201`), use the server response `res.data?.data` so `email` stays on the verified address when a change is pending, display the pending-email verification banner (explaining notifications still go to the verified email until confirmed), and provide a **Cancel** button wired to `DELETE /api/User/{id}/pending-email`.
  - Initialize `pendingEmail` from login/me response (`AuthResponseDTO`) or profile fetch so refreshing the page preserves the pending-change banner with zero extra API calls.
- [x] **2.5** Verify `frontend/src/Pages/email_verification_page/email_verification_page.tsx` cleanly displays the backend's email-change confirmation message and routes to the Unified Login Portal (no regressions to tab session isolation or preconnect).
- [x] **2.6** Frontend Tests:
  - Update/extend `frontend/src/test/EmployeeEmailAndCredentials.test.tsx` (and add focused tests for pending email display, Resend, Cancel, and preserving verified email on save).
  - Run `npm test` and `npm run build` in `frontend/`, commit, and merge `step-2-frontend-pending-email-ui-alignment` into `feature/email-change-verification-guardrails`.

> [!NOTE]
> **Phase 2 results (2026-12-10):**
> - New suite `frontend/src/test/PendingEmailChange.test.tsx`: 12 tests, all passing. They cover the toast helper, the Manager panel (pending display, Resend, Cancel, and a full save through the review and password gate that keeps the verified email), the self-service notice (Cancel only, plus its error path) and the email-change confirmation on `/verify-email`. `EmployeeEmailAndCredentials.test.tsx` passes unchanged (10 tests), so the new cases went into the focused suite instead.
> - Full frontend run: 953 passed, 1 failed. The failure is `AnnouncementExpiryAndArchive.test.tsx` › "Expiry Date must not precede the Effective Date", which hardcodes `2026-12-10T10:00` as a future date and has failed on every run since that time. It is pre-existing and not part of this change. `npm run build` succeeds. `npx tsc --noEmit` errors went from 236 to 223, with none in new code; the drop comes from adding the missing `id`/`isEmailVerified` fields to the panel's employee type.
> - One shared `components/PendingEmailNotice` (Cancel built in, Resend optional and Manager-only) and `utils/pendingEmail.ts` (toast text, tab cache) serve all four views, so the logic is written once.
> - Self-service views have no Resend button: `admin-resend` is Manager-only, and editing the email again re-sends the link. `pendingEmail` is cached in tab auth (it is in `AUTH_STORAGE_KEYS`, so logout and tab isolation clear it) from the login, `/me` and save responses. `/me` runs only when the profile is not cached **or** a change is pending, so a link verified or cancelled elsewhere is picked up. With nothing pending, no extra request is made. `DashboardLoadOptimization` FE-4 stays green.
> - Bug fixed along the way in the Manager's own profile save: once the password gate closed, a save error (for example "Email already exists") was written to the hidden gate. It now shows on the form.

---

### Phase 3: Regression, Edge-Case & Performance Verification, Archival, Report & PR
**Branch:** `step-3-verification-archive-report-and-pr` (from `feature/email-change-verification-guardrails`)

- [x] **3.1** Branch `step-3-verification-archive-report-and-pr` from `feature/email-change-verification-guardrails`.
- [x] **3.2** Run full **Backend Regression Suite** (`dotnet test`) and record exact pass/fail counts (confirming `DatabaseStartupDdlUserColumnsTests`, `EmailVerificationTests`, `NotificationCreationTests`, `EscalationRecipientTests`, `OverdueDetectionTests`, `UserSecurityTests`, and all new tests pass).
- [x] **3.3** Run full **Frontend Regression Suite** (`npm test`) and **Production Build** (`npm run build`), recording exact pass/fail counts and verifying zero new TypeScript or build errors.
- [x] **3.4** Verify all **Edge Cases**:
  - **EC-1 (Verified Self-Service Email Change):** User changes email → verified `Email` stays active, `PendingEmail` set, verification sent to new email, security alert sent to old email, user is NOT locked out of login.
  - **EC-2 (Verified Manager Email Change):** Manager changes employee's email → same verify-before-switch behavior; FOMS is NOT synced with the unverified email until confirmed.
  - **EC-3 (Notification Routing While Pending):** Triggering task/comment/bulk/overdue notifications while `PendingEmail` is set delivers emails ONLY to the verified `Email`, NEVER to `PendingEmail`.
  - **EC-4 (Unverified / Deactivated / Archived Notification Gate):** `SendNotificationAsync`, `SendBulkNotificationAsync`, and `OverdueCheckService` skip external email dispatch for unverified, deactivated, and archived users while still creating in-app notifications where applicable.
  - **EC-5 (Verification Completion & Atomic Swap):** Redeeming valid token swaps `PendingEmail -> Email`, clears `PendingEmail`, syncs FOMS, sends completion alert to `oldEmail`, does NOT issue temp password, and routes future notifications to the new verified email.
  - **EC-6 (Token Replay & Concurrency):** Redeeming the same email-change token twice or concurrently fails on the second attempt.
  - **EC-7 (Superseding Pending Email):** Requesting a second email change while one is pending replaces `PendingEmail` and invalidates the previous token.
  - **EC-8 (Pending Email Squatting / Uniqueness):** Attempting to change to an email already used as another user's `Email` OR `PendingEmail` is rejected.
  - **EC-9 (Cancel Pending Email):** Cancelling via `DELETE /api/User/{id}/pending-email` clears `PendingEmail`, invalidates the token, and prevents the old link from working; unauthorized users receive `403`.
  - **EC-10 (Unverified Account Typo Correction):** Manager editing an unverified employee's email updates `Email` directly and dispatches a fresh verification link without requiring a pending swap.
- [x] **3.5** Verify **Performance Metrics**:
  - Confirm `NotificationService` executes the exact same query count (0 extra round-trips) with the added boolean guard fields.
  - Confirm `OverdueCheckService` uses `.AsNoTracking()` scalar projection with DB-side `IsEmailVerified && !IsDeactivated && !IsArchived` filtering.
  - Confirm `UpdateAsync` enqueues dual emails via `IEmailBackgroundQueue` without blocking the HTTP response on SMTP I/O.
  - Confirm frontend dashboards make 0 extra API calls to display pending email state.
- [x] **3.6** Archive this completed plan (with all checkboxes checked) to `docs/archived_implementation_plans/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_PLAN.md`.
- [x] **3.7** Create comprehensive report at `docs/reports/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_REPORT.md` documenting all created/modified files, standards alignment, test/edge-case/performance results, and PR link.
- [x] **3.8** Commit, merge `step-3-verification-archive-report-and-pr` into `feature/email-change-verification-guardrails`, push `backup/main-before-email-change-verification-guardrails` and `feature/email-change-verification-guardrails` to `origin`, and open a PR to `origin/main` using `gh pr create` (with zero AI/Claude attribution).

> [!NOTE]
> **Phase 3 results (2026-12-10):**
> - Backend: 2,156 passed, 0 failed (the Phase 1 timing flake did not recur). The seven named classes plus the new guardrail suite: 68 passed, 0 failed.
> - Frontend: 953 passed, 1 failed (AnnouncementExpiryAndArchive hardcoded-date test, pre-existing and unrelated). 
pm run build succeeds. 	sc --noEmit reports 223 errors, the same as after Phase 2 and below the original 236.
> - EC-1 to EC-10 and the four performance points are mapped to tests and code in `docs/reports/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_REPORT.md`.
> - A stale local branch named `step-3-verification-archive-report-and-pr` (an earlier, already-merged plan) was deleted and recreated from the feature branch.