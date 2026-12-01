# Implementation Plan: Account Creation SMTP Reliability, Performance Optimization, Credential Resend, Aligned Frontend Optimizations & Temporary Verified-Account Email Change

**Status:** PLANNED (Awaiting Final User Approval — No Source Code Modified Yet)  
**Scope:**
1. **STARS Backend (`backend/**`, `backend/Tests/**`)** — SMTP reliability & pooling optimization, single-save registration, resend verification hardening, new Manager-only resend temporary login credentials endpoint, and isolated temporary verified-account email change endpoint.
2. **STARS Frontend (`frontend/src/Pages/SystemAdmin_Dashboard/**`, `frontend/src/test/**`)** — **ONLY** the 3 approved aligned frontend changes:
   - `FE-OPT-1`: Eliminate redundant `GET /api/User/employee-number/{empNum}` lookup on save by passing `id` (and `isEmailVerified`) from `GET /api/User`.
   - `FE-OPT-2`: Eliminate redundant `PATCH /api/Role/user/{userId}/role` call after `PUT /api/User/{userId}`.
   - `FE-UI-3`: Wire **Resend Credentials** (permanent) and **Temporary Email Change** (marked temporary, verified accounts only) into the Manager UI (`EmployeeDetailPanel.tsx`), strictly matching the existing `EmployeeDetailPanel.css` design system, `FormModal`, `ConfirmationModal`, and `lucide-react` icons.

**Target Documentation Deliverables:**
- Active Plan: `docs/SMTP_ACCOUNT_CREATION_AND_TEMP_EMAIL_PLAN.md`
- Temporary Removal Manifest (created during implementation): `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` *(covers both Backend AND Frontend temporary code)*
- Final Completion Report (after verification): `docs/reports/SMTP_ACCOUNT_CREATION_AND_TEMP_EMAIL_REPORT.md`
- Plan Archive Target (after completion): `docs/archive/plans/smtp-account-creation-and-temp-email.md`

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-smtp-account-fix` | `feature/smtp-account-creation-and-temp-email` | `step-1-*` .. `step-10-*` |

---

## 1. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this updated plan before creating branches or modifying any source code.
- **Keep It Straightforward & Optimal:** Only code the minimal, performance-optimal changes required. Reuse existing `EmailBackgroundQueue` / `EmailBackgroundWorker` (`System.Threading.Channels`), `MailKit` (`SmtpClient`), `FormModal`, `ConfirmationModal`, and `EmployeeDetailPanel.css` classes — **zero new NuGet or NPM dependencies**, no overengineered abstractions, and no spaghetti code.
- **Preserve All Existing Security Controls (`SEC-01` – `SEC-21`):**
  - Maintain SHA-256 verification/refresh token hashing (`SEC-06`).
  - Maintain uniform anti-enumeration response on anonymous `POST /api/email-verification/resend` (`SEC-09` / CWE-204).
  - Maintain session/refresh token revocation on password/credential regeneration (`SEC-17`).
  - Maintain zero plaintext password logging (`SEC-18` / CWE-532).
  - Maintain `[EnableRateLimiting("AuthRateLimit")]` on verification and resend endpoints (`SEC-19` / CWE-770).
  - Maintain strict Manager-only authorization (`AuthorizationPolicies.ManagerOnly`) on account registration, credential resend, and temporary email changing (`SEC-01`).
- **Temporary Feature Isolation (Backend + Frontend):** Every file, endpoint, DTO, service method, UI button/modal, audit tag, and test belonging to the **Temporary Verified-Account Email Change** feature must be explicitly marked with:
  `// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]`
  and cataloged with exact file paths, `#region` markers, and symbol names in `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md`.
- **Git Branching Discipline:**
  - Always branch cleanly from `origin/refactoring/bug-fix` (fetch/fast-forward first).
  - Create and push backup branch `backup/refactoring-bug-fix-before-smtp-account-fix` from `origin/refactoring/bug-fix` before any edits.
  - Work on `feature/smtp-account-creation-and-temp-email` using one isolated step branch (`step-N-<short-name>`) per step, merging into the feature branch only after tests pass.
  - **NEVER push directly to `origin/refactoring/bug-fix`** during development. Promote to `origin/refactoring/bug-fix` **only** after all phases pass verification, security/performance gates pass, and the user approves.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, keep the current diff intact, write a concise failure report detailing the errors and root cause, and present it to the user so a dedicated fix session can be started instead of retrying endlessly.
- **Archival & Comprehensive Reporting:** Once all phases are verified and every checkbox is ticked:
  1. Archive this plan to `docs/archive/plans/smtp-account-creation-and-temp-email.md`.
  2. Write the comprehensive report to `docs/reports/SMTP_ACCOUNT_CREATION_AND_TEMP_EMAIL_REPORT.md` including all created/modified files (Backend + Frontend), regression test results, live SMTP verification results, security audit results (`21/21`), and before-vs-after performance benchmarks.
  3. Push to `origin/refactoring/bug-fix` with verified backup point `backup/refactoring-bug-fix-before-smtp-account-fix`.

---

## 2. Root Cause Investigation

Tracing the end-to-end account creation and email delivery pipeline across `UserController.cs`, `UserService.cs`, `EmailVerificationController.cs`, `EmailVerificationService.cs`, `EmailService.cs`, `EmailBackgroundQueue.cs`, `EmailBackgroundWorker.cs`, `appsettings.json`, `Program.cs`, `SystemAdmin_Dashboard.tsx`, and `EmployeeDetailPanel.tsx` revealed **7 backend root causes** and **2 frontend round-trip inefficiencies**:

```mermaid
sequenceDiagram
    participant Mgr as Manager (Frontend)
    participant API as UserService.RegisterAsync
    participant DB as PostgreSQL
    participant EV as EmailVerificationService
    participant SMTP as EmailService (MailKit)

    Mgr->>API: POST /api/User/register
    API->>DB: INSERT User (SaveChanges #1)
    API->>DB: LoadAsync(Department), LoadAsync(JobPosition)
    API->>EV: SendVerificationEmailForUserAsync(user.Id)
    EV->>DB: SELECT User (FindAsync) + UPDATE Token (SaveChanges #2)
    EV->>SMTP: SendEmailVerificationAsync() [Sync SMTP Conn #1: 2-4s]
    Note over SMTP: BUG: Silently skips if placeholder/missing OR swallows<br/>TLS/Port/Auth/Timeout exception without returning false!
    EV->>DB: INSERT AuditLog (SaveChanges #3)
    API->>SMTP: SendWelcomeEmailAsync() [Sync SMTP Conn #2: 2-4s]
    Note over SMTP: BUG: Opens 2nd separate TCP+TLS+AUTH connection;<br/>swallows failure; FromEmail="noreply@stars.com" mismatch!
    API->>DB: INSERT AuditLog (SaveChanges #4)
    API-->>Mgr: 201 Created ("Verification email sent." — FALSE POSITIVE!)
```

### Detailed Root Cause Matrix

| ID | Defect / Bottleneck | Exact Code Location | Impact |
| :-: | :--- | :--- | :--- |
| **RC-1** | **Silent Failure Swallowing & Incomplete Placeholder Check** | `backend/Modules/Email/EmailService.cs` (L194–239) | `SendEmailAsync` returns `Task` (no success/failure signal), silently returns when `Password` contains `YOUR_SMTP_APP_PASSWORD` (and doesn't check `YOUR_SMTP_EMAIL_ADDRESS`!), and swallows all `Exception`s. Callers always report `"Verification email sent"` even when **zero** emails were sent. |
| **RC-2** | **Rigid TLS Mode, No Timeout, Unsafe Cert Callback, `FromEmail` Mismatch & Env Var Gaps** | `backend/Modules/Email/EmailService.cs` (L209–231), `backend/Program.cs` (L117) | (a) Hardcoded `StartTls` fails on Port 465 (`SslOnConnect`); (b) No `SmtpClient.Timeout` (defaults to 100s hang); (c) Cert validation bypassed in Production; (d) `FromEmail` defaults to `noreply@stars.com` which Gmail/DMARC rejects or spams when `Username` is a Gmail address; (e) No sanitized startup SMTP readiness log or `SMTP_*` env var fallbacks. |
| **RC-3** | **Synchronous Dual-Connection SMTP Blocking + Redundant DB Writes in `RegisterAsync`** | `backend/Modules/UserAccountManagement/UserService.cs` (L161–174), `EmailVerificationService.cs` (L240–291) | Account creation saves the user to PostgreSQL, then queries the same user *again* (`FindAsync`), saves a *second* time for the verification token, then opens **2 sequential synchronous SMTP connections** (**4–8+ seconds** blocking HTTP latency) with zero retry on transient errors. |
| **RC-4** | **`_frontendUrl` Inconsistency & Hardcoded `localhost:5173`** | `backend/Modules/UserAccountManagement/UserService.cs` (L45), `backend/Modules/Email/EmailService.cs` (L152) | `UserService` falls back to `http://localhost:5173` instead of the canonical frontend URL / allowed request origin; `SendTaskNotificationEmailAsync` hardcodes `http://localhost:5173`. |
| **RC-5** | **Cooldown Recorded Even When SMTP Fails or Is Skipped** | `backend/Modules/AuthenticationAndCredentials/EmailVerificationService.cs` (L183–185, L267–271) | If SMTP fails or is skipped, `RecordCooldown(...)` still locks out retries for 60 seconds. |
| **RC-6** | **Missing "Resend Temporary Login Credentials" Feature** | `backend/Controllers/UserController.cs`, `UserService.cs` | `SendWelcomeEmailAsync` is only called inside `RegisterAsync`. There is **no endpoint or UI button** for a Manager to regenerate and resend temporary login credentials. |
| **RC-7** | **No Safe Temporary Email Change for Verified Accounts** | `backend/Modules/UserAccountManagement/UserService.cs` (L406–416) | `PUT /api/User/{id}` sets `user.IsEmailVerified = false` whenever `Email` changes, locking out the verified test account instead of keeping it verified while freeing up the real email. |
| **FE-OPT-1** | **Redundant `GET /api/User/employee-number/{empNum}` Before `PUT`** | `EmployeeDetailPanel.tsx` (L412–415), `SystemAdmin_Dashboard.tsx` (L1675–1678) | `doSave` performs an extra HTTP + DB lookup just to retrieve `userId`, even though `GET /api/User` already returns `id` (and `isEmailVerified`). |
| **FE-OPT-2** | **Redundant `PATCH /api/Role/user/{id}/role` After `PUT`** | `EmployeeDetailPanel.tsx` (L444–456), `SystemAdmin_Dashboard.tsx` (L1707–1719) | `PUT /api/User/{id}` already updates `role` in `UserService.UpdateAsync`, making the immediately following `PATCH /api/Role/user/{id}/role` call redundant. |

---

## 3. Impact Verification: Is Changing a Verified Account's Email to a Fake Email Safe?

**Confirmed: YES — changing a verified account's email to a syntactically valid fake email (e.g., `test-archived-001@example.com` or `old-test-1@fake.local`) will NOT break anything in STARS.**

| System Component | Verification Result |
| :--- | :--- |
| **PostgreSQL Schema (`AppDbContext.cs:89, 96`)** | `Users.Email` is a `varchar(100)` with a **Unique Index** (`IX_Users_Email`). It is **not** a primary key or foreign key anywhere (all relations use `User.Id` GUID). Swapping it safely releases the original email in the unique index so you can immediately create a new test account with your valid email. |
| **Authentication & Sessions (`AuthService.cs`)** | Login supports `EmployeeNumber` (or `Email`) + password. Keeping `IsEmailVerified = true` ensures the existing verified account stays active and usable without re-verification. |
| **Validation (`User.cs:19`, `TempChangeEmailDTO`)** | `[EmailAddress]` only validates syntax (`name@domain.tld`), not mailbox deliverability — fake emails like `test-001@example.com` pass cleanly. |
| **Background SMTP Notifications (`EmailBackgroundWorker`)** | Any future notification sent to a non-existent fake email is caught and isolated per recipient in `EmailBackgroundWorker`, never crashing requests or blocking other emails. |
| **DMS Integration** | Keys off `EmployeeNumber`, not `Email` — completely unaffected. |
| **FOMS Integration (Minor Note)** | STARS-only and STARS+DMS accounts are 100% unaffected. Only if you previously provisioned that exact email into **FOMS** (`TargetSystems` includes `"FOMS"`), FOMS keeps its own email uniqueness check in FOMS's database — for STARS testing, keep `TargetSystems` on `STARS` (or `STARS`+`DMS`) when reusing the freed email. |

---

## 4. Proposed Architecture & Manager UI Design Alignment

### 4.1 Backend Pipeline (Zero New Dependencies)

```mermaid
flowchart LR
    subgraph HTTP["Fast HTTP Requests (< 150ms)"]
        REG["POST /api/User/register<br/>(Single SaveChanges with Token Hash)"]
        RESV["POST /api/email-verification/resend<br/>(SEC-09 Anti-Enumeration + SEC-19 Rate Limit)"]
        RESC["POST /api/User/{id}/resend-credentials<br/>(ManagerOnly + Temp Password Regen + SEC-17)"]
        TEMP["PATCH /api/User/{id}/temp-change-email<br/>[TEMPORARY — ManagerOnly, Verified Only]"]
    end

    subgraph QUEUE["In-Memory Bounded Channel (Existing EmailBackgroundQueue)"]
        CH["Channel&lt;EmailQueueItem&gt; (Capacity: 500)<br/>Verification + Welcome Credentials + Task Notifications"]
    end

    subgraph WORKER["Optimized EmailBackgroundWorker"]
        W["Batch-Drain Loop:<br/>1 Reused SmtpClient Session per Burst<br/>Smart TLS (465/587/Auto) + 15s Timeout<br/>2 Transient Retries (1s, 3s backoff)"]
    end

    REG -->|"Enqueue Verification + Welcome (2 items)"| CH
    RESV -->|"Enqueue Verification (1 item)"| CH
    RESC -->|"Enqueue Welcome Credentials (1 item)"| CH
    CH --> W
    W -->|"Single TCP+TLS+AUTH Handshake"| SMTP["SMTP Server (Gmail / Brevo / etc.)"]
```

### 4.2 Manager UI Design Match (`EmployeeDetailPanel.tsx` & `EmployeeDetailPanel.css`)

Scanning `EmployeeDetailPanel.tsx` (L1090–1250) and `EmployeeDetailPanel.css` (L20–175) confirmed the exact visual tokens and components to reuse so every new element fits natively:

- **Typography & Tokens:** `Montserrat`, `DesignSystem` CSS variables (`--bg-card`, `--bg-main`, `--border`, `--primary`, `--text-primary`, `--radius-md`), `lucide-react` icons (`size={14}`), `useToast()` notifications.
- **Action Bar (`div.ed-topbar-actions`):**
  - Existing buttons: `Activate/Deactivate` (`.ed-btn.ed-btn-ghost`), `Send Verification` (`.ed-btn.ed-btn-secondary`), `Edit Profile` (`.ed-btn.ed-btn-secondary`), `Archive` (`.ed-btn.ed-btn-warning`).
  - **New Permanent Button — `Resend Credentials`:** Placed directly beside `Send Verification` using the exact same `.ed-btn.ed-btn-secondary` class, `KeyRound` (`lucide-react`, `size={14}`), 60-second cooldown display (`Clock size={14}`), and `Loader2 size={14} className="spin"` loading state. Opens existing `ConfirmationModal` (`variant="info"`) explaining that a new temporary password will be generated and emailed to the employee.
- **Personal Information Card (`div.ed-card` → Email `.ed-info-row`):**
  - **New Temporary Button — `Change Email (Test)`** *(wrapped in `// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]`)*: Rendered **only** when `profile.isEmailVerified === true` and `profile.accountStatus !== 'Archived'`. Styled with `.ed-btn.ed-btn-warning` (compact amber pill matching the existing warning token) so it visually stands out as a temporary testing action without clashing with the UI.
  - Clicking opens the existing `FormModal` (`FormModal.tsx`) containing:
    - Read-only display of current verified email.
    - Single `New Email` input with placeholder `e.g. test-archived-001@example.com` and helper note explaining fake emails are accepted and verification status remains `Verified`.
    - Matching `.ed-btn.ed-btn-primary` submit button calling `PATCH /api/User/{id}/temp-change-email` and immediately updating `profile.email` + parent list state via `onEmployeeUpdated`.

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 0: Git Safety & Baseline Setup
- [x] **Step 0: Sync `origin/refactoring/bug-fix`, Create Backup Point & Feature Branch**
  - **Actions:**
    1. Fetch `origin` and align cleanly with `origin/refactoring/bug-fix`.
    2. Create and push backup branch `backup/refactoring-bug-fix-before-smtp-account-fix` from `origin/refactoring/bug-fix`.
    3. Create working feature branch `feature/smtp-account-creation-and-temp-email` from `origin/refactoring/bug-fix`.
    4. Run baseline backend (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) and frontend (`npm --prefix frontend test -- --run`) suites to verify a 100% green starting point.

---

### Phase 1: Backend SMTP Reliability, Diagnostics & Pooled Background Queue

- [x] **Step 1: Harden `EmailService` SMTP Connection, TLS, Timeout, `FromEmail`, Config Fallbacks & Delivery Result**
  - **Branch:** `step-1-smtp-service-hardening`
  - **Target Files:**
    - `backend/Modules/Email/IEmailService.cs`
    - `backend/Modules/Email/EmailService.cs`
    - `backend/Program.cs` (startup sanitized SMTP config binding + readiness log)
  - **Implementation Details:**
    1. Add `bool IsConfigured { get; }` and `Task<bool> SendRawEmailAsync(...)` plus reusable HTML builders (`BuildWelcomeEmail`, `BuildEmailVerificationEmail`) on `EmailService`, keeping all existing `IEmailService` methods 100% backward-compatible.
    2. Detect empty values OR `YOUR_SMTP_APP_PASSWORD` OR `YOUR_SMTP_EMAIL_ADDRESS`.
    3. Support fallback env vars (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_FROM_EMAIL`, `SMTP_FROM_NAME`) when `SmtpSettings:*` values are missing/placeholder, and log sanitized SMTP readiness on startup (Host, Port, FromEmail, Configured — **never** logging password).
    4. Select TLS mode by port: `465 => SecureSocketOptions.SslOnConnect`, `587 => SecureSocketOptions.StartTls`, else `SecureSocketOptions.Auto`.
    5. Set `client.Timeout = 15000` (15s) and restrict cert validation bypass to Development only.
    6. Align `FromEmail`: if blank or `noreply@stars.com` with `smtp.gmail.com` and a valid `Username`, fall back to `Username`.
    7. Replace hardcoded `http://localhost:5173` in `SendTaskNotificationEmailAsync` (line 152) with `_frontendUrl`.
  - **Verification Tests:** Unit tests in `backend/Tests/Email/EmailServiceTests.cs` covering placeholder checks, port-to-TLS mapping, `FromEmail` fallback, `_frontendUrl`, and `IsConfigured`.

- [x] **Step 2: Generalize `EmailBackgroundQueue` & `EmailBackgroundWorker` for Pooled Batch SMTP Dispatch + Retries**
  - **Branch:** `step-2-email-background-worker-pooling`
  - **Target Files:**
    - `backend/Modules/Email/EmailBackgroundQueue.cs`
    - `backend/Modules/Email/EmailBackgroundWorker.cs`
  - **Implementation Details:**
    1. Extend `EmailQueueItem` cleanly (preserving the existing 4-arg constructor for `SendTaskNotificationEmailAsync` so zero existing callers/tests break) to also carry Verification, Welcome Credentials, and Raw HTML email jobs.
    2. Upgrade `EmailBackgroundWorker.ExecuteAsync` to greedily drain immediately queued items (`TryDequeue` batch up to 10) over **1 reused `SmtpClient` session** (cutting account-creation handshakes by 50%), with up to **2 transient retries** (1s, 3s backoff) and per-recipient error isolation.
  - **Verification Tests:** Extend `backend/Tests/Email/EmailBackgroundQueueTests.cs` for backward compatibility, Verification + Welcome queued dispatch, batch draining, and retry/isolation behavior.

---

### Phase 2: Backend Account Creation, Resend Verification & Resend Login Credentials

- [x] **Step 3: Optimize `UserService.RegisterAsync` & `EmailVerificationService` (Single-Save + Async Queue Dispatch)**
  - **Branch:** `step-3-register-and-resend-optimization`
  - **Target Files:**
    - `backend/Modules/UserAccountManagement/UserService.cs`
    - `backend/Modules/AuthenticationAndCredentials/EmailVerificationService.cs`
    - `backend/Controllers/UserController.cs` (pass allowed request `Origin` via `CorsPolicyHelper`)
  - **Implementation Details:**
    1. Align `_frontendUrl` fallback in `UserService.cs` with `EmailVerificationController.cs`.
    2. In `UserService.RegisterAsync`: hash & attach `EmailVerificationToken` + `EmailVerificationTokenExpiry` **before** the initial `SaveChangesAsync()` (eliminates 1 redundant `SELECT` + 1 redundant `UPDATE`), then enqueue both Verification Email and Welcome Credentials Email onto `IEmailBackgroundQueue` (with graceful fallback to `_emailService` when queue is null in legacy unit tests).
    3. Record verification cooldown only when SMTP is configured and enqueue/send succeeds; include a clear non-fatal warning notice if `!_emailService.IsConfigured`.
    4. In `EmailVerificationService.ResendVerificationAsync`: preserve `SEC-09` uniform anti-enumeration response, dispatch via `IEmailBackgroundQueue` (eliminating timing side-channel and cutting latency to <50ms), and only record cooldown on successful dispatch.
  - **Verification Tests:** Unit tests in `backend/Tests/UserAccountManagement/UserRegistrationEmailTests.cs`.

- [x] **Step 4: Add Manager-Only "Resend Temporary Login Credentials" Endpoint**
  - **Branch:** `step-4-resend-login-credentials`
  - **Target Files:**
    - `backend/Controllers/UserController.cs`
    - `backend/Modules/UserAccountManagement/IUserService.cs`
    - `backend/Modules/UserAccountManagement/UserService.cs`
  - **Implementation Details:**
    1. Add `POST /api/User/{id:guid}/resend-credentials` with `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]` and `[EnableRateLimiting("AuthRateLimit")]`.
    2. Implement `ResendLoginCredentialsAsync(Guid userId, Guid? requestUserId = null)`: validates active/pending non-deactivated user, enforces 60s per-user cooldown, generates fresh OWASP-compliant 16-char temporary password, hashes via `PasswordHasher<User>`, sets `IsPasswordChanged = false`, revokes active session/refresh token (`SEC-17`), logs redacted audit entry (`SEC-18`), and queues/sends Welcome Credentials email.
  - **Verification Tests:** Unit tests covering Manager-only auth, password rotation, session revocation (`SEC-17`), cooldown, log redaction (`SEC-18`), and email enqueueing.

---

### Phase 3: Backend Temporary Verified-Account Email Change (Testing Only)

- [x] **Step 5: Implement Isolated Temporary Verified-Account Email Change Endpoint + Removal Manifest (Backend Part)**
  - **Branch:** `step-5-temp-verified-email-change`
  - **Target Files:**
    - `backend/Models/DTOs/TempChangeEmailDTO.cs` *(NEW — marked TEMPORARY)*
    - `backend/Controllers/UserController.cs` *(isolated `#region TEMPORARY_TESTING_EMAIL_CHANGE`)*
    - `backend/Modules/UserAccountManagement/IUserService.cs` *(marked TEMPORARY)*
    - `backend/Modules/UserAccountManagement/UserService.cs` *(isolated `#region TEMPORARY_TESTING_EMAIL_CHANGE`)*
    - `backend/Tests/UserAccountManagement/TempChangeEmailTests.cs` *(NEW — marked TEMPORARY)*
    - `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` *(NEW — Backend + Frontend removal checklist)*
  - **Implementation Details:**
    1. Create `TempChangeEmailDTO` (`[Required] [EmailAddress] [MaxLength(100)] public string NewEmail`) with `// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]` banner.
    2. Add `PATCH /api/User/{id:guid}/temp-change-email` with `[Authorize(Policy = AuthorizationPolicies.ManagerOnly)]`.
    3. Implement `TempChangeVerifiedAccountEmailAsync(Guid id, string newEmail, Guid? requestUserId = null)`:
       - Requires user exists, is not deactivated, and **`user.IsEmailVerified == true`**.
       - Accepts any syntactically valid email (including fake testing emails like `test-001@example.com`), auto-corrects standard typos, verifies uniqueness in `_db.Users`, updates `user.Email` **while keeping `user.IsEmailVerified = true`**, and logs a `[TEMPORARY TESTING]` audit entry.
    4. Create `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` cataloging every backend temporary artifact (and reserve the Frontend section populated in Step 7).
  - **Verification Tests:** Unit tests in `TempChangeEmailTests.cs` verifying verified account update (including fake email), rejection of unverified/deactivated/duplicate emails, preserved `IsEmailVerified = true`, and `ManagerOnly` authorization.

---

### Phase 4: Aligned Frontend Optimizations & Manager UI Wiring

- [ ] **Step 6: Frontend Aligned Optimizations (`FE-OPT-1` & `FE-OPT-2`)**
  - **Branch:** `step-6-frontend-save-optimizations`
  - **Target Files:**
    - `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`
    - `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`
  - **Implementation Details:**
    1. **`FE-OPT-1` (Eliminate Redundant Lookup):** Add optional `id?: string` and `isEmailVerified?: boolean` to `RecentEmployee` and map `id: e.id`, `isEmailVerified: Boolean(e.isEmailVerified)` when mapping `GET /api/User` in `SystemAdmin_Dashboard.tsx` (L5305–5329). In both `doSave` handlers (`EmployeeDetailPanel.tsx:412` and `SystemAdmin_Dashboard.tsx:1675`), use `profile.id` / `employee.id` directly when present, only falling back to `GET /api/User/employee-number/{empNum}` if `id` is absent.
    2. **`FE-OPT-2` (Eliminate Duplicate Role PATCH):** Remove the redundant `PATCH /api/Role/user/{userId}/role` call immediately following `PUT /api/User/{userId}` in both `doSave` handlers (since `PUT /api/User/{id}` already updates `role` in `UserService.UpdateAsync`).
  - **Verification Tests:** Run `npm --prefix frontend test -- --run` and verify existing employee tests pass with zero regressions.

- [ ] **Step 7: Wire Manager UI for "Resend Credentials" & Temporary "Change Email (Test)" + Update Removal Manifest**
  - **Branch:** `step-7-manager-ui-credentials-and-temp-email`
  - **Target Files:**
    - `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`
    - `frontend/src/test/EmployeeEmailAndCredentials.test.tsx` *(NEW — unit tests covering both permanent & temporary UI actions)*
    - `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` *(update with exact frontend lines/blocks/test to remove before production)*
  - **Implementation Details:**
    1. **Resend Credentials Button (Permanent):**
       - Add a matching `.ed-btn.ed-btn-secondary` button (`<KeyRound size={14} /> Resend Credentials`) beside `Send Verification` in `.ed-topbar-actions` (with 60s cooldown state + `Loader2` spinner + `ConfirmationModal` confirmation).
       - Resolves `userId` via `profile.id` (falling back to lookup only if absent) and calls `POST /api/User/${userId}/resend-credentials`.
    2. **Temporary Verified-Account Email Change UI (`// [TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION]`):**
       - Conditionally render a matching compact `.ed-btn.ed-btn-warning` button (`Change Email (Temp)`) inside the Personal Information Email row (or topbar) **only when `profile.isEmailVerified === true` and `profile.accountStatus !== 'Archived'`**.
       - Opens the existing `FormModal` with current email (read-only), `New Email` input (supporting fake testing emails like `test-archived-001@example.com`), clear "Temporary Testing Feature" notice, and `.ed-btn.ed-btn-primary` submit calling `PATCH /api/User/${userId}/temp-change-email`.
       - Updates `profile.email` and parent employee list via `onEmployeeUpdated` immediately on success.
    3. Update `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` with exact frontend file paths, comment markers, and removal verification command.
  - **Verification Tests:** Frontend Vitest tests in `EmployeeEmailAndCredentials.test.tsx` verifying:
    - `Resend Credentials` confirmation modal → `POST /api/User/{id}/resend-credentials` → toast + cooldown.
    - `Change Email (Temp)` button visible **only** for verified accounts (`isEmailVerified: true`), hidden for unverified accounts, submits `PATCH /api/User/{id}/temp-change-email` with a fake email, and updates displayed email.

---

### Phase 5: Full Regression, Live SMTP, Security Audit & Performance Verification

- [ ] **Step 8: Full Automated Regression Suite & Live SMTP End-to-End Verification**
  - **Branch:** `step-8-regression-and-smtp-verification`
  - **Actions:**
    1. Run full backend test suite: `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (Target: 100% pass, 0 failures, exceeding 1,123+ baseline).
    2. Run full frontend test suite: `npm --prefix frontend test -- --run` (Target: 100% pass, exceeding 573+ baseline) and `npm --prefix frontend run build`.
    3. Verify live SMTP end-to-end (with configured SMTP credentials):
       - Account creation (`POST /api/User/register`) → confirm **both** Verification Email and Temporary Login Credentials Email arrive in inbox.
       - Resend verification (`POST /api/email-verification/resend`) → confirm fresh link arrives and verifies cleanly.
       - Resend login credentials (`POST /api/User/{id}/resend-credentials`) → confirm fresh temporary credentials email arrives and logs in cleanly.
       - Temporary Manager email change (`PATCH /api/User/{id}/temp-change-email`) → confirm verified account updates to a fake email while staying `Verified`, and the freed real email immediately registers a new test account.

- [ ] **Step 9: Security Audit & Performance Benchmark Verification**
  - **Branch:** `step-9-security-and-perf-gates`
  - **Actions:**
    1. Run automated security audit script: `node scripts/generate-security-audit-pdf.mjs` — verify **21/21 security domains** remain `COMPLIANT / REMEDIATED` (`SEC-01`, `SEC-06`, `SEC-09`, `SEC-17`, `SEC-18`, `SEC-19`).
    2. Run performance tests:
       - Benchmark `RegisterAsync`, `ResendVerificationAsync`, `ResendLoginCredentialsAsync`, and `EmailBackgroundWorker` pooled batch dispatch (before vs. after latency & DB round-trip comparison).
       - Run `node scripts/perf-test-runner.mjs` and compare against `docs/STARS_Performance_Benchmark_Report.pdf` & `docs/STARS_Performance_Comparison_Report.pdf` to confirm zero regressions and measurable latency improvement.

- [ ] **Step 10: Archival, Comprehensive Report & Gated Promotion to `origin/refactoring/bug-fix`**
  - **Actions:**
    1. Confirm every checkbox in this plan is marked `[x]`.
    2. Archive this completed plan to `docs/archive/plans/smtp-account-creation-and-temp-email.md`.
    3. Create comprehensive final report at `docs/reports/SMTP_ACCOUNT_CREATION_AND_TEMP_EMAIL_REPORT.md` containing:
       - Complete inventory of created and modified files (Backend + Frontend).
       - Root cause summary and architectural before/after comparison.
       - Regression test counts (Backend + Frontend).
       - Live SMTP verification results (Account Creation, Resend Verification, Resend Credentials, Temporary Email Change).
       - Security Audit results (21/21 domains) and Performance Test results.
       - Reference to `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md`.
    4. Present results to user and, upon explicit approval, merge `feature/smtp-account-creation-and-temp-email` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix` (with `backup/refactoring-bug-fix-before-smtp-account-fix` verified on `origin`).

---

## 6. Risk & Escalation Checklist

- **If SMTP still fails to deliver during live testing after Step 8:** Check exact SMTP server response in structured logs (e.g., Gmail App Password vs account password, 2FA requirement, Azure outbound port 587/465 firewall, or `SmtpSettings__*` App Service settings).
- **3-Failure Escalation Trigger:** If any build or test step fails **3 consecutive attempts**, stop immediately, preserve the diff, and output a structured failure report for the user.
