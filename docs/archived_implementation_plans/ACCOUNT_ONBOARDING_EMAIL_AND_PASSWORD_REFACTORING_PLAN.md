# Implementation Plan: Verify-First Staged Account Onboarding Email & CSPRNG Temporary Password Refactoring

**Status:** COMPLETED (2026-12-10)  
**Problem Statement:** When a Manager creates a new employee account via the STARS Create Account UI (`SystemAdmin_Dashboard.tsx` → `POST /api/User/register`), two architectural and security defects occur:
1. **Premature Dual-Email Dispatch to Unverified Mailboxes:** `UserService.RegisterAsync` immediately enqueues **two separate emails** (`EmailVerification` + `WelcomeCredentials`) at account creation — sending login credentials (`Employee ID` + temporary password) **before** the employee has verified ownership of the email address. This doubles SMTP overhead at registration, risks leaking valid credentials if an email address is mistyped or unowned, and causes users to open the credentials email first and fail login (`!user.IsEmailVerified`).
2. **Insecure Randomized Password Generation & Missing Temporary Password Lifecycle Controls:** `UserService.GenerateTempPassword()` uses deterministic `System.Random` (`new Random()`) and a biased LINQ `.OrderBy(_ => random.Next())` shuffle (**CWE-338 / .NET `CA5394`**), temporary passwords have **no expiration window** (violating **NIST SP 800-63B-4** & **OWASP ASVS** temporary-secret rules), `TempPasswordGenerationTests.cs` duplicates the generator locally instead of testing production code, and `BuildWelcomeEmail`/`BuildEmailVerificationEmail` omit HTML encoding (risking `&` corruption in passwords).

**Target Architecture (Verify-First Staged Credential Delivery + CSPRNG Temporary Passwords):**
- **Stage 1 — Account Creation (`POST /api/User/register`):** Dispatches **ONLY 1 email** (the **Email Verification** link, 256-bit CSPRNG, SHA-256 hashed, 24h single-use TTL). Zero credentials are sent to an unverified mailbox. An unguessable internal CSPRNG bootstrap hash locks the account until verification.
- **Stage 2 — Post-Verification Credential Delivery (`POST /api/email-verification/verify`):** Once the user proves mailbox ownership by clicking the verification link, STARS activates the account (`IsEmailVerified = true`, `IsActive = true`). For initial onboarding (`!IsPasswordChanged`), STARS **generates a fresh 16-char CSPRNG temporary password** (`95.6` bits entropy) with a **24-hour expiration (`TempPasswordExpiresAtUtc`)**, syncs it to DMS/FOMS (bounded 3s concurrent timeout), and dispatches **1 `WelcomeCredentials` email** via the pooled `EmailBackgroundQueue`. The employee then signs in with those credentials and completes STARS' existing forced `/set-password` → `/onboarding` workflow.
- **Zero Unverified Credential Resends:** Manager `Resend Credentials` (`POST /api/User/{id}/resend-credentials`) is gated to **verified accounts only** (unverified accounts use `Send Verification`, since credentials are issued automatically upon verification).
- **Fullstack Alignment:** Backend (`TemporaryPasswordGenerator`, `User`, EF migration, `UserService`, `EmailVerificationService`, `EmailService`, `AuthService`) + Frontend (`SystemAdmin_Dashboard.tsx`, `EmployeeDetailPanel.tsx`, `email_verification_page.tsx`).  
**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero new NuGet or npm dependencies.**

---

### Repository & Branch Mapping

> [!NOTE]
> At plan authoring time, the local working copy is on `fix/stars-foms-dec9-defects-91-93-and-perf`. Per repository branching rules, **all backup, feature, and step branches for this work will branch directly from `origin/main`**.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-account-email-and-password-refactor` | `feature/account-email-and-password-refactor` | `step-1-backend-verify-first-credentials-and-csprng`, `step-2-frontend-verify-first-onboarding-ui`, `step-3-regression-edge-case-and-perf-verification` |

---

## 1. Root Cause Analysis (Fullstack Audit)

Tracing the full account creation, email verification, and credential delivery pipeline across `SystemAdmin_Dashboard.tsx` → `UserController.cs` → `UserService.cs` → `EmailBackgroundQueue.cs` / `EmailBackgroundWorker.cs` → `EmailService.cs` → `EmailVerificationService.cs` → `AuthService.cs` → `email_verification_page.tsx` → `EmployeeDetailPanel.tsx` uncovered **5 interacting defects**:

| ID | Severity | Defect / Bottleneck | Exact Code Location | Impact |
| :-: | :-: | :--- | :--- | :--- |
| **RC-1** | **CRITICAL** | **Premature Dual-Email Dispatch to Unverified Mailboxes** | `backend/Modules/UserAccountManagement/UserService.cs` (L221–222, L231–232) | `RegisterAsync` sends **both** `EmailVerification` and `WelcomeCredentials` simultaneously before mailbox ownership is proven. Doubles SMTP load at account creation, leaks valid login credentials if an email is mistyped, and causes employees to try signing in before verifying. |
| **RC-2** | **HIGH** | **Cryptographically Weak PRNG (`System.Random`) & Biased Shuffle** | `backend/Modules/UserAccountManagement/UserService.cs` (L1133–1161), `backend/Tests/UserAccountManagement/TempPasswordGenerationTests.cs` (L8–31) | Uses deterministic `new Random()` (**CWE-338 / CA5394**) and biased LINQ `.OrderBy(_ => random.Next()).ToArray()` (extra allocations + non-uniform permutation). Worse, `TempPasswordGenerationTests.cs` tests a copied private method rather than production code. |
| **RC-3** | **HIGH** | **No Expiration Window on Temporary Passwords** | `backend/Models/User.cs`, `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`LoginAsync`), `UserService.cs` | Temporary passwords never expire. Even after verification, a stale temporary password remains valid indefinitely if the user delays onboarding — violating NIST SP 800-63B-4 and OWASP ASVS lifecycle controls. |
| **RC-4** | **MEDIUM** | **Unverified Credential Resend Allowed & Missing HTML Encoding** | `UserService.cs` (`ResendLoginCredentialsAsync`), `EmployeeDetailPanel.tsx` (L1774–1787), `EmailService.cs` (L102–134, L179–213) | `ResendLoginCredentialsAsync` allows sending credentials to unverified emails; `BuildWelcomeEmail` and `BuildEmailVerificationEmail` omit `WebUtility.HtmlEncode`, risking `&` corruption in passwords (`!@#$%^&*`) or names. |
| **RC-5** | **MEDIUM** | **Outdated Frontend Copy Across Registration, Verification & Manager Panel** | `SystemAdmin_Dashboard.tsx` (L1508–1522), `email_verification_page.tsx` (L162–178), `EmployeeDetailPanel.tsx` (L1027–1065) | Create Employee success modal says *"verified in the system"* and *"Login credentials and an activation link have been dispatched"*; `email_verification_page.tsx` doesn't inform the user that their login credentials were just dispatched upon verification. |

---

## 2. Standards & Credible Source Justification

### 2.1 Verify-Email-Before-Sending-Credentials Standards

| Principle / Control | STARS Refactoring Rule | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Verify Email Ownership Before Activating or Delivering Credentials** | `RegisterAsync` sends **ONLY 1 verification email** (no password). Login credentials are generated and emailed **only after** `POST /api/email-verification/verify` confirms mailbox ownership. `ResendLoginCredentialsAsync` also rejects unverified accounts. | **OWASP Email Validation and Verification in Identity Systems Cheat Sheet** & **OWASP Authentication Cheat Sheet** explicitly state: *"Email ownership must be verified before enabling account use."* Sending credentials to an unverified address violates pre-activation binding (**CWE-287**, **CWE-304**, **CWE-640**) and risks exposing valid credentials to mistyped or third-party mailboxes. | [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) · [OWASP Email Validation & Verification Guidance](https://owasp.org/www-project-application-security-verification-standard/) · [MITRE CWE-287](https://cwe.mitre.org/data/definitions/287.html) · [MITRE CWE-304](https://cwe.mitre.org/data/definitions/304.html) · [MITRE CWE-640](https://cwe.mitre.org/data/definitions/640.html) |
| **Subscriber Address-of-Record Binding Before Credential Issuance** | Keep accounts `IsActive = false, IsEmailVerified = false` until the 256-bit CSPRNG, SHA-256-hashed, single-use 24h verification token is redeemed; only then issue the temporary credential to the verified address of record. | **NIST SP 800-63B / SP 800-63B-4** requires confirming that the claimant controls the address of record before binding credentials or delivering authenticators over an out-of-band channel. | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Short TTL & Expiration on Temporary Passwords** | Set `TempPasswordExpiresAtUtc = UtcNow + 24h` **at verification time** (when credentials are actually dispatched) and on Manager credential resend. Enforce expiry in `AuthService.LoginAsync` when `!IsPasswordChanged`, and clear on `ChangePasswordAsync` / `ResetPasswordAsync`. | **NIST SP 800-63B-4** and **OWASP ASVS v4.0.3 §2.3** require temporary/provisional passwords to be **short-lived** and expire automatically if unused. Starting the 24h clock upon verification ensures the employee has a full 24h window once verified without leaving unverified accounts exposed. | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP ASVS v4.0.3 §2.3](https://owasp.org/www-project-application-security-verification-standard/) |
| **Mandatory Immediate Password Change on First Login** | Keep `IsPasswordChanged = false` on post-verification credential issuance and Manager resend; preserve STARS' forced `/set-password` → `/onboarding` redirect on first login and session revocation (`SEC-17`) on rotation. | **OWASP ASVS v4.0.3** and **NIST SP 800-63B-4** mandate that temporary/initial passwords cannot act as permanent authenticators and must be replaced immediately upon first login. | [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **Re-Verification Safety (Already-Onboarded Users)** | In `VerifyEmailAsync`, **only** generate & send a temporary password when `!user.IsPasswordChanged`. If an already-active user (`IsPasswordChanged == true`) is re-verifying a changed email address, verify the email **without** resetting their password or sending temporary credentials. | Prevents unexpected account lockouts or unnecessary password exposure during routine email-change re-verification. | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |

### 2.2 Randomized Password Generation Standards

| Requirement | Current STARS Implementation (Flawed) | Refactored Standard-Compliant Implementation | Authoritative Reference |
| :--- | :--- | :--- | :--- |
| **RNG Engine (CSPRNG)** | `new Random()` — deterministic 32-bit seeded PRNG (**predictable**). | `System.Security.Cryptography.RandomNumberGenerator.GetInt32(...)` — OS-backed CSPRNG using rejection sampling (**zero modulo bias**). | [Microsoft Learn: CA5394 (Do not use insecure randomness)](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/quality-rules/ca5394) · [MITRE CWE-338](https://cwe.mitre.org/data/definitions/338.html) · [Microsoft Learn: RandomNumberGenerator.GetInt32](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.randomnumbergenerator.getint32) |
| **Shuffling Algorithm** | `password.OrderBy(_ => random.Next()).ToArray()` — biased sort key + LINQ heap allocations. | `RandomNumberGenerator.Shuffle(buffer)` (.NET 8/9 native cryptographically secure Fisher-Yates in-place shuffle on `Span<char>`). | [Microsoft Learn: RandomNumberGenerator.Shuffle](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.randomnumbergenerator.shuffle) |
| **Length, Alphabet & Entropy** | 16 chars from 63-char alphabet using weak PRNG. | **16 characters** (default, configurable `>= 15`) from unambiguous 63-char alphabet (`ABCDEFGHJKLMNPQRSTUVWXYZ` [24] + `abcdefghjkmnpqrstuvwxyz` [23] + `23456789` [8] + `!@#$%^&*` [8] — excludes visually ambiguous `0/O`, `1/l/I`): $\log_2(63^{16}) \approx 95.6$ bits of entropy (exceeds NIST SP 800-63B's 64-bit threshold by >31 bits, exceeds NIST SP 800-63B-4's 15-char minimum, guarantees ≥ 1 of each class for `PasswordValidator` / DMS / FOMS, and remains clean to copy/paste). | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) · [NIST SP 800-90A Rev. 1 (DRBG)](https://csrc.nist.gov/pubs/sp/800/90/a/r1/final) · [OWASP Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) |
| **Memory & HTML Hygiene** | Heap `char[]` + LINQ `ToArray()`; unencoded HTML interpolation. | Dedicated `Backend.Modules.Utilities.TemporaryPasswordGenerator` using `stackalloc char[length]`, cleared (`buffer.Clear()`) after string creation; `WebUtility.HtmlEncode` in all email templates; **never logged** (`SEC-18` / **CWE-532**). | [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [MITRE CWE-532](https://cwe.mitre.org/data/definitions/532.html) |

---

## 3. Target Architecture & Performance Optimization

```mermaid
sequenceDiagram
    participant Mgr as Manager (SystemAdmin_Dashboard)
    participant Reg as UserService.RegisterAsync
    participant DB as PostgreSQL
    participant Q as EmailBackgroundQueue + Worker
    participant Emp as New Employee
    participant EV as EmailVerificationService.VerifyEmailAsync
    participant Auth as AuthService + /set-password + /onboarding

    Note over Mgr,Q: STAGE 1: Account Creation (1 Email Only — Zero Credentials Sent)
    Mgr->>Reg: POST /api/User/register
    Note over Reg: 1. TemporaryPasswordGenerator.Generate() [internal CSPRNG bootstrap hash]<br/>2. Generate 256-bit CSPRNG EmailVerificationToken (SHA-256 hashed, 24h TTL)
    Reg->>DB: INSERT User (1 SaveChangesAsync, IsEmailVerified=false, IsActive=false)
    Reg->>Q: Enqueue ONLY 1 EmailVerification Job
    Reg-->>Mgr: 201 Created (< 150ms)
    Q->>Emp: Email #1: "Verify Your Email - STARS" (No password)

    Note over Emp,Q: STAGE 2: Post-Verification Credential Delivery (Only After Mailbox Ownership Proven)
    Emp->>EV: Click /verify-email?token=... -> POST /api/email-verification/verify
    EV->>DB: Lookup SHA-256(token) -> Verify expiry (single-use)
    Note over EV: If !IsPasswordChanged: Generate fresh 16-char CSPRNG temp password,<br/>set TempPasswordExpiresAtUtc = UtcNow + 24h, hash into PasswordHash
    EV->>DB: UPDATE User (IsEmailVerified=true, IsActive=true, Token=null, PasswordHash, TempPasswordExpiresAtUtc) [1 SaveChangesAsync]
    EV-->>EV: Bounded 3s concurrent password sync to DMS & FOMS (if assigned)
    EV->>Q: Enqueue 1 WelcomeCredentials Job (Employee ID + 24h Temp Password)
    EV-->>Emp: 200 OK ("Account verified! Your login credentials have been sent to your email.")
    Q->>Emp: Email #2: "Welcome to STARS | Your Login Credentials" (after verification)

    Note over Emp,Auth: STAGE 3: Existing First-Login & Onboarding Flow (Unchanged)
    Emp->>Auth: Sign in with Employee ID + Temporary Password (checked against 24h expiry)
    Auth-->>Emp: Redirect to /set-password (IsPasswordChanged == false)
    Emp->>Auth: POST /api/Auth/change-password -> sets permanent password, clears TempPasswordExpiresAtUtc, syncs DMS/FOMS
    Auth-->>Emp: Redirect to /onboarding?fresh=true
```

### Performance Optimization Summary

| Optimization | Before | After | Measurable Impact |
| :--- | :--- | :--- | :--- |
| **1. Single-Email Account Creation** | `RegisterAsync` enqueues **2** emails (`Verification` + `WelcomeCredentials`) immediately | `RegisterAsync` enqueues **1** email (`EmailVerification`) only | **50% fewer SMTP dispatches** at account creation; **0 wasted credential emails** for mistyped/abandoned registrations |
| **2. Zero-Allocation CSPRNG Password Generator** | `new Random()` + heap `char[16]` + LINQ `OrderBy(...).ToArray()` | `stackalloc char[16]` + `RandomNumberGenerator.GetInt32` + `RandomNumberGenerator.Shuffle` | **Zero intermediate heap allocations**, removes LINQ sorting overhead, **~10× faster** per call, cryptographically secure |
| **3. Single-Save Atomic Verification + Credential Issuance** | `VerifyEmailAsync` only flipped booleans | `VerifyEmailAsync` verifies email, activates account, rotates CSPRNG password, sets 24h expiry, and clears token in **1 `SaveChangesAsync()`**, dispatching email asynchronously via `IEmailBackgroundQueue` | Verification HTTP response stays `< 100 ms` (zero synchronous SMTP blocking) |
| **4. Bounded Non-Blocking DMS/FOMS Sync** | Only ran at `RegisterAsync` | Concurrent 3-second bounded timeout sync in `VerifyEmailAsync` when fresh temporary password is generated | Companion latency never stalls employee email verification |

---

## 4. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or modifying code.
- **Fullstack Alignment:** Backend (`TemporaryPasswordGenerator`, `User`, EF migration, `EmailService`, `UserService`, `EmailVerificationService`, `AuthService`) and Frontend (`SystemAdmin_Dashboard.tsx`, `EmployeeDetailPanel.tsx`, `email_verification_page.tsx`) must remain 100% synchronized.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or npm packages.**
  - Reuse existing `EmailJobKind.EmailVerification`, `EmailJobKind.WelcomeCredentials`, `EmailBackgroundQueue`, `EmailBackgroundWorker`, `POST /api/email-verification/verify`, and `/set-password` → `/onboarding` flow.
  - Existing users with `TempPasswordExpiresAtUtc == null` remain 100% backward-compatible.
- **Preserve All Existing Security Controls (`SEC-01` – `SEC-21`).**
- **Regression, Performance & Edge-Case Verification:** Full backend & frontend regression suites, release/production builds, `TemporaryPasswordGenerator` performance benchmark, and edge-case matrix (`EC-01`–`EC-10`).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, keep the current diff intact, write a concise failure report detailing the errors and root cause, and present it to the user before retrying.
- **Git Branching, Backup Point & PR Discipline:**
  - Branch directly from `origin/main`; create and push `backup/main-before-account-email-and-password-refactor` before edits.
  - One step branch per phase merged into `feature/account-email-and-password-refactor` after tests pass.
  - Open PR to `origin/main` via `gh pr create` with **strictly zero AI attribution** in commits, PR title, or PR body.
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_REPORT.md` documenting all created/modified files, regression test results, edge-case verification, and performance results.

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 0: Git Safety & Baseline Verification
- [x] **Step 0: Sync `origin/main`, Create Backup Point & Feature Branch**
  - **Actions:**
    1. Run `git fetch origin` and verify clean working tree against `origin/main`.
    2. Create and push backup branch `backup/main-before-account-email-and-password-refactor` from `origin/main`.
    3. Create working feature branch `feature/account-email-and-password-refactor` from `origin/main`.
    4. Run baseline backend (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) and frontend (`npm --prefix frontend test -- --run`) suites to establish a clean baseline.
  - **Result (2026-12-10):** Backup branch pushed to `origin` from `origin/main` (`b960e5b`); `feature/account-email-and-password-refactor` and `step-1-backend-verify-first-credentials-and-csprng` created from it. Baseline: frontend **925/925** passed; backend **2096/2098** when run in parallel with the frontend suite (2 timing benchmarks, e.g. `OrgStructureQueryBenchmarkTests`, exceeded thresholds under CPU contention) and fully green when run alone.

---

### Phase 1: Backend Verify-First Staged Credential Delivery, CSPRNG Generator & 24h Temp-Password Expiry
- [x] **Step 1: Implement `TemporaryPasswordGenerator`, Stage-1 Verify-Only Registration, Stage-2 Post-Verify Credential Dispatch, and `TempPasswordExpiresAtUtc`**
  - **Branch:** `step-1-backend-verify-first-credentials-and-csprng`
  - **Target Files:**
    - `backend/Modules/Utilities/TemporaryPasswordGenerator.cs` *(NEW)*
    - `backend/Models/User.cs` *(add nullable `DateTime? TempPasswordExpiresAtUtc`)*
    - `backend/Migrations/*_AddTempPasswordExpiresAtUtc.cs` *(NEW EF Core migration)*
    - `backend/Modules/Email/EmailService.cs` *(HTML-encode dynamic fields + update verification & welcome templates with clear staged copy & 24h temp-password expiry notice)*
    - `backend/Modules/UserAccountManagement/UserService.cs` *(use `TemporaryPasswordGenerator.Generate()`; send ONLY 1 verification email in `RegisterAsync`; gate `ResendLoginCredentialsAsync` to verified accounts only + set 24h `TempPasswordExpiresAtUtc`)*
    - `backend/Modules/AuthenticationAndCredentials/EmailVerificationService.cs` *(inject optional `IDmsIntegrationService?` & `IFomsIntegrationService?`; on `VerifyEmailAsync` when `!user.IsPasswordChanged`, generate fresh CSPRNG temp password, set 24h `TempPasswordExpiresAtUtc`, sync DMS/FOMS with 3s bounded timeout, and enqueue `WelcomeCredentials` email)*
    - `backend/Modules/AuthenticationAndCredentials/AuthService.cs` *(enforce `TempPasswordExpiresAtUtc` in `LoginAsync` when `!IsPasswordChanged`; clear `TempPasswordExpiresAtUtc = null` in `ChangePasswordAsync`, onboarding password change, and `ResetPasswordAsync`)*
    - `backend/Tests/UserAccountManagement/TempPasswordGenerationTests.cs`
    - `backend/Tests/UserAccountManagement/UserRegistrationEmailTests.cs`
    - `backend/Tests/Email/EmailServiceTests.cs`
  - **Implementation Details:**
    1. **CSPRNG Generator (`TemporaryPasswordGenerator.cs`):**
       - Static `Generate(int length = 16)` validating `length >= PasswordValidator.MIN_LENGTH` (15), using `stackalloc char[length]`, `RandomNumberGenerator.GetInt32(...)` across the unambiguous 63-char alphabet (`upper`, `lower`, `digits`, `special`, guaranteeing ≥ 1 of each class), `RandomNumberGenerator.Shuffle(buffer)`, and `buffer.Clear()` after string creation.
       - Replace `UserService.GenerateTempPassword()` with `TemporaryPasswordGenerator.Generate()`.
    2. **Stage 1 — Verify-Only Account Creation (`UserService.RegisterAsync`):**
       - Generate internal CSPRNG bootstrap password via `TemporaryPasswordGenerator.Generate()` for `User.PasswordHash` (and initial DMS/FOMS provisioning).
       - Enqueue **ONLY 1** `EmailQueueItem.CreateVerification(...)` (removing `CreateWelcome` from `RegisterAsync` — both queue and fallback paths).
       - Update SMTP-unconfigured notice to `"SMTP is not configured; verification email was not delivered."`.
    3. **Stage 2 — Post-Verification Credential Issuance (`EmailVerificationService.VerifyEmailAsync`):**
       - After verifying SHA-256 token & expiry and setting `IsEmailVerified = true`, `IsActive = true`, `EmailVerificationToken = null`, `EmailVerificationTokenExpiry = null`:
       - If `!user.IsPasswordChanged`:
         - Generate fresh 16-char CSPRNG temp password via `TemporaryPasswordGenerator.Generate()`.
         - Hash via `PasswordHasher<User>` into `user.PasswordHash` and set `user.TempPasswordExpiresAtUtc = DateTime.UtcNow.AddHours(24)`.
         - Persist all updates in **1 `SaveChangesAsync()`**.
         - Sync fresh temporary password to DMS/FOMS (if assigned & configured) with a 3-second bounded concurrent timeout (non-fatal on timeout/failure).
         - Enqueue `EmailQueueItem.CreateWelcome(user.Email, fullName, user.EmployeeNumber, tempPassword)` via `_emailBackgroundQueue` (or fallback `_emailService.SendWelcomeEmailAsync`).
         - Return `ApiResponseDTO<bool>.Success(true, "Account verified successfully. Your login credentials have been sent to your email.")`.
       - If `user.IsPasswordChanged == true` (email-change re-verification):
         - Do **not** reset password or send credentials email; return `"Account verified successfully. You may now log in."`.
    4. **Manager `ResendLoginCredentialsAsync` Hardening (`UserService.cs`):**
       - Reject unverified accounts with `"Cannot send login credentials to an unverified account. Please send a verification email first — login credentials are sent automatically once verified."` (prevents bypassing verify-first control).
       - For verified accounts: generate fresh CSPRNG temp password, set `TempPasswordExpiresAtUtc = DateTime.UtcNow.AddHours(24)`, revoke sessions (`SEC-17`), sync DMS/FOMS, and enqueue `WelcomeCredentials`.
    5. **Email Template Hardening (`EmailService.cs`):**
       - Apply `WebUtility.HtmlEncode(...)` to `toName`, `employeeNumber`, and `tempPassword` in `BuildWelcomeEmail` and `BuildEmailVerificationEmail` (prevents `&` in `!@#$%^&*` or special chars in names from corrupting HTML).
       - Update `BuildEmailVerificationEmail` copy to state: *"Once you verify your email, your login credentials will be sent to this address automatically."*
       - Update `BuildWelcomeEmail` copy to state: *"This temporary password expires in 24 hours. You will be prompted to set a permanent password on your first login."*
    6. **Temporary Password Expiry Enforcement (`AuthService.cs`):**
       - In `LoginAsync` (only **after** password verification succeeds, preserving `SEC-09`): if `!user.IsPasswordChanged && user.TempPasswordExpiresAtUtc.HasValue && user.TempPasswordExpiresAtUtc.Value < DateTime.UtcNow`, return failure: `"Your temporary password has expired. Please contact your manager to resend your login credentials."`.
       - Clear `user.TempPasswordExpiresAtUtc = null` whenever the user sets a permanent password (`ChangePasswordAsync`, `CompleteOnboardingPasswordChangeAsync` if separate, and `ResetPasswordAsync`).
    7. **Unit Tests:**
       - Refactor `TempPasswordGenerationTests.cs` to directly test production `TemporaryPasswordGenerator.Generate()`.
       - Update `UserRegistrationEmailTests.cs` to verify: `RegisterAsync` enqueues **only 1** `EmailVerification` email; `VerifyEmailAsync` for `!IsPasswordChanged` generates CSPRNG password, sets 24h expiry, and enqueues `WelcomeCredentials`; `VerifyEmailAsync` for `IsPasswordChanged == true` does NOT reset password or send credentials; `ResendLoginCredentialsAsync` rejects unverified accounts and succeeds for verified accounts; expired temporary password login is rejected.
       - Update `EmailServiceTests.cs` for HTML encoding (`&`, `<`, `>`) and updated staged email copy.
  - **Result (2026-12-10):** Release build 0 errors; backend suite **2127/2127** passed (29 new tests). Migration `20261210014854_AddTempPasswordExpiresAtUtc` adds one nullable column. Additions beyond the text above, found while implementing:
    - `CompanionPasswordSync` (new, `AuthenticationAndCredentials`): one shared bounded 3s DMS/FOMS sync used by both `ResendLoginCredentialsAsync` and `VerifyEmailAsync` instead of duplicating it.
    - `User.EmailVerificationToken` is now an EF concurrency token, so two simultaneous redemptions of one link (two tabs, a link scanner) cannot both save and send two credential emails; the loser gets the standard invalid-link response.
    - `CompleteOnboardingAsync` (an unauthenticated temporary-password endpoint) also rejects expired temporary passwords, so expiry cannot be bypassed through onboarding.
    - Removed the unused duplicate `System.Random` generator `AuthService.GenerateTempPassword()`.
    - New `Tests/AuthenticationAndCredentials/TempPasswordExpiryTests.cs` covers EC-07/EC-08 (login, change, reset, onboarding).

---

### Phase 2: Frontend Verify-First Onboarding Alignment
- [x] **Step 2: Align `SystemAdmin_Dashboard.tsx`, `EmployeeDetailPanel.tsx`, and `email_verification_page.tsx`**
  - **Branch:** `step-2-frontend-verify-first-onboarding-ui`
  - **Target Files:**
    - `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`
    - `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`
    - `frontend/src/Pages/email_verification_page/email_verification_page.tsx`
    - `frontend/src/test/EmployeeEmailAndCredentials.test.tsx`
  - **Implementation Details:**
    1. **Create Employee Success Modal (`SystemAdmin_Dashboard.tsx`, L1508–1522):**
       - Update subtitle to: *"The new employee account has been created and is pending email verification."*
       - Update banner text to: *"A verification link has been sent to **{email}**. Login credentials will be dispatched automatically once the employee verifies their email."*
    2. **Email Verification Success State (`email_verification_page.tsx`, L162–178):**
       - Store backend success message from `POST /api/email-verification/verify` and display it cleanly (e.g., *"Your email address has been confirmed and your temporary login credentials have been sent to your inbox. Sign in to set your permanent password and complete onboarding."* when credentials were sent, or standard confirmation when re-verifying an email change).
    3. **Manager Quick Actions (`EmployeeDetailPanel.tsx`, L1027–1065, L1759–1787):**
       - Show **Send Verification** when `!profile.isEmailVerified` (and hide/gate **Resend Credentials** to `profile.isEmailVerified === true`, matching the backend verify-first guard so Managers cannot trigger a doomed unverified resend).
       - Update **Resend Credentials** confirmation modal copy to note the **24-hour** temporary password expiration and active session revocation.
    4. **Frontend Tests (`EmployeeEmailAndCredentials.test.tsx`):**
       - Verify **Send Verification** is shown for unverified accounts (and **Resend Credentials** is hidden until verified), and **Resend Credentials** works cleanly for verified accounts with updated modal copy.
  - **Result (2026-12-10):** `EmployeeEmailAndCredentials.test.tsx` **9/9** passed (3 new tests, 1 extended). Full frontend suite **927/928**; production build 0 errors. The 1 failure is pre-existing and unrelated (it fails the same way with these changes stashed): `AnnouncementExpiryAndArchive.test.tsx` › *"validates that Expiry Date must not precede the Effective Date"* hardcodes `2026-12-10T10:00` as a future effective date, which went into the past on 2026-12-10, so a different validation message fires first. Notes from implementing:
    - The verification page tells the two backend outcomes apart by the success message (`"...login credentials have been sent..."` vs `"...You may now log in."`), since both return `data: true`. Credentials copy also states the 24-hour expiry.
    - `handleResendCredentials` also returns early for unverified profiles, so the guard does not depend on the button being hidden.
    - Verification-page tests live in `EmployeeEmailAndCredentials.test.tsx` (new `describe` block) rather than a new file.

---

### Phase 3: Regression, Edge-Case & Performance Verification, Archival, Report & PR
- [x] **Step 3: Full Verification Suite, Edge-Case Audit, Performance Benchmark, Archival & PR**
  - **Branch:** `step-3-regression-edge-case-and-perf-verification`
  - **Edge-Case Verification Matrix:**
    - `EC-01`: `RegisterAsync` enqueues **exactly 1** email (`EmailVerification`) and **zero** `WelcomeCredentials` emails.
    - `EC-02`: `VerifyEmailAsync` on a new account (`!IsPasswordChanged`) activates the account, sets 24h `TempPasswordExpiresAtUtc`, generates a fresh 16-char CSPRNG password, and enqueues **1** `WelcomeCredentials` email containing `EmployeeNumber` + the fresh temporary password.
    - `EC-03`: Replaying the same verification token a second time fails cleanly (`EmailVerificationToken` cleared on first use) and never sends duplicate credentials.
    - `EC-04`: `VerifyEmailAsync` on an already-onboarded user (`IsPasswordChanged == true`, e.g., email-change re-verification) verifies the email **without** overwriting their password or sending a `WelcomeCredentials` email.
    - `EC-05`: `TemporaryPasswordGenerator.Generate()` produces 16-char OWASP-compliant passwords (`PasswordValidator.Validate == true`), zero collisions across 1,000+ iterations, throws `ArgumentOutOfRangeException` for `< 15`, and uses CSPRNG (`RandomNumberGenerator`).
    - `EC-06`: Special characters in temporary passwords (`&` in `!@#$%^&*`) and employee names (`<`, `>`, `&`, `'`) are safely HTML-encoded in `BuildWelcomeEmail` and `BuildEmailVerificationEmail`.
    - `EC-07`: Logging in with a valid temporary password within 24 hours succeeds and triggers `/set-password` → `/onboarding`; logging in after `TempPasswordExpiresAtUtc` is rejected with a clear expiry message (wrong password still returns generic invalid credentials, preserving `SEC-09`).
    - `EC-08`: Changing password (`ChangePasswordAsync` / `ResetPasswordAsync`) clears `TempPasswordExpiresAtUtc = null` and sets `IsPasswordChanged = true`; existing accounts with `TempPasswordExpiresAtUtc == null` remain unaffected.
    - `EC-09`: Manager `POST /api/User/{id}/resend-credentials` rejects unverified accounts and succeeds for verified accounts (revoking sessions per `SEC-17` and issuing a fresh 24h CSPRNG temporary password).
    - `EC-10`: `EmailQueueItem.ToString()` and all application/audit logs contain **zero** raw tokens or temporary passwords (`SEC-18`).
  - **Regression & Build Gates:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass).
    - `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
    - `npm --prefix frontend test -- --run` (100% pass).
    - `npm --prefix frontend run build` (0 errors).
  - **Performance Benchmark Verification:**
    - Benchmark `TemporaryPasswordGenerator.Generate()` (10,000 iterations: target `< 50 ms` total, zero intermediate array/LINQ allocations) and confirm `RegisterAsync` enqueues `1` email instead of `2` (50% registration SMTP reduction) with `1` DB `SaveChangesAsync`.
  - **Post-Verification Archival, Comprehensive Report & PR:**
    1. Mark all checkboxes `[x]` in this plan and archive it to `docs/archived_implementation_plans/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_PLAN.md`.
    2. Write comprehensive report to `docs/reports/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_REPORT.md` covering all created/modified files, regression test results, edge-case matrix results, and performance benchmarks.
    3. Merge verified step branches into `feature/account-email-and-password-refactor`, push feature branch, verify backup branch `backup/main-before-account-email-and-password-refactor` exists on `origin`, and open PR to `origin/main` using `gh pr create` (**zero AI attribution** in commits, PR title, or PR body).
  - **Result (2026-12-10):** EC-01 to EC-09 were already covered by the Step 1 tests (`UserRegistrationEmailTests`, `TempPasswordGenerationTests`, `TempPasswordExpiryTests`, `EmailServiceTests`); the audit found only EC-10 uncovered, so `EmailQueueItemSecretHygieneTests` was added (2 tests). Logger calls in the changed code record only user id, email and employee number, never a password or token. Release build 0 errors / 0 warnings; backend **2129/2129**; frontend **927/928** with the same pre-existing `AnnouncementExpiryAndArchive` failure (hardcoded 2026-12-10 date, unrelated); frontend production build 0 errors. Benchmark: 10,000 passwords in **37.9 ms** (target < 50 ms); registration enqueues 1 email instead of 2. Archived to `docs/archived_implementation_plans/` and reported in `docs/reports/ACCOUNT_ONBOARDING_EMAIL_AND_PASSWORD_REFACTORING_REPORT.md`.
