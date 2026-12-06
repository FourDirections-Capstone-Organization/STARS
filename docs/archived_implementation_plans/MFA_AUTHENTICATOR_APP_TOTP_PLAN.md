# Implementation Plan: Multi-Method MFA — Authenticator App (RFC 6238 TOTP) & Deferred Email OTP Chooser

**Status:** COMPLETED  
**Target Architecture:** RFC 6238 TOTP Authenticator App Layer (Google Authenticator, Microsoft Authenticator, Authy, 1Password compatible) + Deferred-Dispatch Method Chooser (`/login/confirm` & STARS `/login`) + AES-256-GCM Encrypted Secret Storage (NIST SP 800-38D) + Self-Service Enrollment UI (`AuthenticatorSetupCard`) + Shared NIST SP 800-63B-4 Rate Limiting & Lockout  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`) and **Capstone-Frontend-Integration** (`src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx`, `src/pages/LoginConfirmationPage.css`, `src/utils/mfaAuthFlow.ts`, `tests/**`)

---

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/main` | `backup/main-before-mfa-authenticator-app` | `feature/mfa-authenticator-app-totp` | `step-1-*` .. `step-5-*`, `step-7-*` |
| **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-mfa-authenticator-app` | `feature/mfa-authenticator-app-totp` | `step-6-*`, `step-8-*` |

---

## 1. Feasibility Assessment & Guardrails

### 1.1 Is the Pre-Send Method Chooser + Authenticator App Layer Viable?
**Yes — 100% viable, architecturally clean, and faster than the current single-method Email OTP flow.**

1. **Deferred Email Dispatch Eliminates Unnecessary SMTP Work:**
   - Currently, `POST /api/Auth/login` immediately generates a 6-digit Email OTP and enqueues an email into `IEmailBackgroundQueue`.
   - By splitting challenge creation (`POST /api/Auth/login`) from email dispatch (`POST /api/Auth/mfa/send-email`), the server creates a lightweight `MfaChallenge` (`EmailOtpSentAt = null`, `OtpCodeHash = ""`) with **0 SMTP work**.
   - When `/login/confirm` (or STARS direct `/login`) opens, the user is **first asked to choose their verification method**:
     - **Verify using Authenticator App** (available when enrolled; instant local 6-digit input, **0 email latency**, `< 0.05 ms` HMAC-SHA1 verification on the server).
     - **Send a code to Email (`k***n@speedex.com`)** (triggers `POST /api/Auth/mfa/send-email`, dispatches the 6-digit Email OTP via `IEmailBackgroundQueue`, and starts the 5-minute validity timer + 60-second resend cooldown).
   - For users who have **not yet enrolled** an authenticator app, the chooser still appears before sending an email: Email OTP is ready to send on click, while the Authenticator App option is clearly shown as *"Not set up — enable in Profile → Security after signing in"*. This guarantees **0 wasted SMTP emails** on abandoned logins or bot probes.
2. **Full Compatibility with Multi-Device Sessions:**
   - Existing `UserSessions`, `SessionsTab`, and per-session 15-minute idle timeout (`SessionTimeoutMiddleware`) remain completely intact. Users can sign in concurrently on multiple devices using either their Authenticator App or Email OTP.
3. **Zero New Backend NuGet Dependencies:**
   - .NET 9 (`net9.0`) natively provides `HMACSHA1`, `AesGcm`, `HKDF.DeriveKey`, `RandomNumberGenerator`, and `CryptographicOperations.FixedTimeEquals`. RFC 4648 Base32 encoding/decoding is ~35 lines of pure, unit-tested C#.
   - Only **one** lightweight, zero-runtime-dependency client-side package (`qrcode` + `@types/qrcode`) is added to `STARS/frontend` so QR codes are rendered 100% locally in the browser as SVG/DataURL without ever transmitting the TOTP secret to an external QR API.

### 1.2 Guardrails & Execution Rules
- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or modifying any source code.
- **Fullstack Alignment (Zero Disconnected Layers):** Every contract addition (`AuthResponseDTO`, `MfaVerifyRequestDTO.Method`, `POST /api/Auth/mfa/send-email`, `GET/POST /api/Auth/mfa/totp/*`) must be synchronized across **STARS Backend**, **STARS Frontend** (`login.tsx`, `AuthenticatorSetupCard`), and **Capstone-Frontend-Integration** (`LoginPage.tsx`, `LoginConfirmationPage.tsx`, `mfaAuthFlow.ts`).
- **Optimal & Straightforward (Zero Overengineering):**
  - Keep `TotpHelper` and `TotpSecretProtector` as small, pure, static/injected utilities with zero reflection or third-party auth frameworks.
  - Reuse a single shared `<AuthenticatorSetupCard />` component across `SystemAdmin_Dashboard`, `OpAdmin_Dashboard`, and `OpEmployee_Dashboard` rather than duplicating setup UI three times.
  - Reuse the existing `MfaChallenge`, `IMfaChallengeCache`, `MfaSettings`, `IEmailBackgroundQueue`, and `MfaConsecutiveFailedAttempts` / `MfaLockedUntil` infrastructure.
- **Non-Breaking for DMS & FOMS:**
  - In `Capstone-Frontend-Integration`, legacy DMS-only and FOMS-only fallback login paths remain 100% untouched.
  - Companion DMS/FOMS logins remain strictly deferred until AFTER `POST /api/Auth/mfa/verify` succeeds (via either TOTP or Email OTP).
- **Preserve All 21 Security Controls (`SEC-01` – `SEC-21`):**
  - `SEC-06`: TOTP secrets are encrypted at rest with AES-256-GCM (never stored plaintext).
  - `SEC-09`: No pre-auth enumeration — `AvailableMfaMethods` is only returned *after* password verification succeeds.
  - `SEC-17` / `SEC-20`: Password change, password reset, onboarding, lockout, deactivation, and archiving immediately revoke all sessions, cancel all pending `MfaChallenges`, and clear any unconfirmed `TotpPendingSecretEncrypted`.
  - `SEC-18`: Never log plaintext TOTP secrets, `otpauth://` URIs, or 6-digit OTP/TOTP codes.
- **Git Branching & PR Discipline:**
  - Fetch `origin` and branch cleanly from `origin/main` in both repositories.
  - Create and push backup branches (`backup/main-before-mfa-authenticator-app`) in both repos **before** any code edits.
  - Use one isolated step branch (`step-N-<short-name>`) per implementation step; merge each step into `feature/mfa-authenticator-app-totp` only after tests pass.
  - Once verified, open PRs to `origin/main` using `gh pr create` (**strictly zero AI attribution** — never mention Claude, AI, or assistants in commits, PR titles, or PR bodies).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report with error logs and root cause, and notify the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/MFA_AUTHENTICATOR_APP_TOTP_REPORT.md` containing all created/modified files, regression test results, edge-case verification results, security audit results (21/21 domains), and performance benchmarks.

---

## 2. Standards & Credible Source Justification for Every Value

Every cryptographic parameter, timer, retry limit, and URI field in this design is strictly derived from authoritative IETF, NIST, OWASP, and Google Authenticator specifications — **zero invented values**.

| Parameter / Value | Concrete STARS Value | Authoritative Standard & Rationale | Credible Reference Link |
| :--- | :--- | :--- | :--- |
| **TOTP Time Step (`X`)** | **`30` seconds** | Recommended default time-step size in RFC 6238 §4 & §5.2; required for Google Authenticator compatibility. Balances typing usability with short exposure window. | [IETF RFC 6238 §4–§5.2](https://datatracker.ietf.org/doc/html/rfc6238#section-5.2) |
| **TOTP Epoch (`T0`)** | **`0`** (Unix epoch, 1970-01-01T00:00:00Z) | Standard default initial counter time in RFC 6238 §4 used by all standard authenticator apps. | [IETF RFC 6238 §4](https://datatracker.ietf.org/doc/html/rfc6238#section-4) |
| **TOTP Hash Algorithm** | **`HMAC-SHA-1`** (`algorithm=SHA1`) | Default algorithm in RFC 6238 & Google Authenticator Key URI Format. Google Authenticator iOS/Android ignores non-SHA1 algorithms on legacy/certain builds; HMAC-SHA-1 remains cryptographically sound for TOTP because HMAC does not rely on collision resistance. | [Google Authenticator Key URI Format](https://github.com/google/google-authenticator/wiki/Key-URI-Format) · [IETF RFC 6238 §1.2](https://datatracker.ietf.org/doc/html/rfc6238#section-1.2) |
| **TOTP Code Length (`digits`)** | **`6` digits** | Standard dynamic truncation output in RFC 4226 §5.3 & NIST SP 800-63B-4 §3.1.3.1 (minimum ≥ 6 decimal digits). Matches existing 6-box UI. | [IETF RFC 4226 §5.3](https://datatracker.ietf.org/doc/html/rfc4226#section-5.3) · [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Shared Secret Entropy** | **`160` bits (`20` CSPRNG bytes)** | RFC 4226 §4 (R6) mandates ≥ 128 bits and **strongly recommends 160 bits**; RFC 6238 §5.1 recommends key length matching the HMAC-SHA-1 output (20 bytes); exceeds NIST SP 800-63B-4 minimum 112-bit symmetric key strength. Encodes cleanly to 32 Base32 characters with zero padding (`=`). | [IETF RFC 4226 §4](https://datatracker.ietf.org/doc/html/rfc4226#section-4) · [IETF RFC 6238 §5.1](https://datatracker.ietf.org/doc/html/rfc6238#section-5.1) · [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Secret Encoding for Provisioning** | **RFC 4648 Base32** (`A-Z`, `2-7`, unpadded) | Mandatory encoding for the `secret` parameter in the Google Authenticator `otpauth://` Key URI Format and manual entry keys. | [IETF RFC 4648 §6](https://datatracker.ietf.org/doc/html/rfc4648#section-6) · [Google Authenticator Key URI Format](https://github.com/google/google-authenticator/wiki/Key-URI-Format) |
| **Clock Skew Tolerance Window** | **`±1` time-step** (`T - 1`, `T`, `T + 1`; max 90s span) | RFC 6238 §5.2 recommends validating at most 1 time-step backward/forward to account for network latency and minor device clock drift without overly widening the attack window. | [IETF RFC 6238 §5.2](https://datatracker.ietf.org/doc/html/rfc6238#section-5.2) |
| **TOTP Replay Prevention** | **Strictly monotonic `TotpLastUsedTimeStep`** (`matchedStep > lastUsedStep`) | RFC 6238 §5.2 mandates that a verifier MUST NOT accept a second OTP generated for the same (or earlier) time-step, neutralizing replay attacks within the `±1` skew window. | [IETF RFC 6238 §5.2](https://datatracker.ietf.org/doc/html/rfc6238#section-5.2) |
| **Secret Encryption at Rest** | **AES-256-GCM** with **`96`-bit (`12`-byte) CSPRNG IV**, **`128`-bit (`16`-byte) Auth Tag**, and **`UserId` AAD** | OWASP MFA Cheat Sheet mandates encrypting TOTP seeds at rest with AEAD and binding ciphertext to user identity (AAD) to block cross-row substitution. NIST SP 800-38D §5.2.1.1 & §8.2.2 specify 96-bit unique IVs and 128-bit tags as optimal for AES-GCM. | [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) · [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) |
| **Encryption Key Derivation** | **HKDF-SHA-256 (`32`-byte / `256`-bit key)** with domain label `"STARS-MFA-TOTP-AES256GCM-V1"` | RFC 5869 cryptographically separates the AES-256-GCM TOTP encryption key from any master secret (`MfaSettings:TotpEncryptionKey` or fallback `JwtSettings:SecretKey`). | [IETF RFC 5869](https://datatracker.ietf.org/doc/html/rfc5869) |
| **Consecutive Failed Attempts Cap & Lockout** | **`5` consecutive failures** (hard-clamped `1..100`), **`15`-minute lockout**, **shared across TOTP & Email OTP** | NIST SP 800-63B-4 §3.2.2 mandates throttling low-entropy (< 64-bit) 6-digit OTP outputs to ≤ 100 consecutive failures. Retaining STARS's stricter 5-attempt cap and sharing it across both methods prevents doubling an attacker's guess budget. | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) |
| **Email OTP Lifetime / Resend Cooldown / Max Resends** | **`300` s** (clamped `60..600` s) / **`60` s** cooldown / **`3` resends** | Unchanged from existing NIST SP 800-63B-4 §3.1.3.2 implementation (`MFA_EMAIL_OTP_REFACTORING_REPORT.md`). | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Enrollment Re-Authentication** | **Current password required** before `setup` & `disable`, plus **live TOTP verification** before `confirm` | OWASP MFA Cheat Sheet requires re-authentication before enrolling/modifying/disabling MFA factors and proving possession of a valid code before activation. | [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) |

---

## 3. Target Performance-Optimal Architecture

### 3.1 End-to-End Multi-Method MFA Login Flow (Deferred Email Dispatch)

```mermaid
sequenceDiagram
    participant U as User Browser (/login -> /login/confirm)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (IMfaChallengeCache)
    participant Q as IEmailBackgroundQueue (Pooled MailKit SMTP)
    participant DB as PostgreSQL (Users + MfaChallenges + UserSessions)

    U->>API: POST /api/Auth/login (identifier + password)
    API->>DB: Verify credentials, account flags & MfaLockedUntil
    API->>DB: Supersede prior Pending challenge + INSERT MfaChallenge (EmailOtpSentAt=null, OtpCodeHash="") + Stage AuditLog (1 SaveChangesAsync)
    API->>Cache: Store MfaChallengeCacheSnapshot (EmailCodeSent=false, AvailableMethods)
    Note over API,Q: 0 SMTP emails queued on /login!
    API-->>U: 200 OK { requiresMfa: true, mfaChallengeId, mfaChallengeToken, maskedEmail, availableMfaMethods: ["totp","email"] | ["email"], emailCodeSent: false, mfaExpiresAt, remainingSeconds: 300 }

    Note over U: /login/confirm shows Method Chooser:<br/>1) Verify with Authenticator App<br/>2) Send Code to Email (k***n@speedex.com)

    alt User selects Authenticator App (Zero-SMTP Fast Path)
        Note over U: Switches immediately to 6-digit TOTP input (0 extra HTTP calls!)
        U->>API: POST /api/Auth/mfa/verify { challengeId, challengeToken, code, method: "totp" }
        API->>Cache: Fast-path check (token hash, expiry, status, totp allowed) -> 0 DB queries on invalid!
        API->>DB: Load Challenge + User -> Decrypt AES-256-GCM secret -> RFC 6238 HMAC-SHA1 (±1 step) + check matchedStep > TotpLastUsedTimeStep
        API->>DB: Atomic: Mark Challenge Verified (VerifiedMethod="totp"), set User.TotpLastUsedTimeStep, reset MfaConsecutiveFailedAttempts=0, INSERT UserSession, stage AuditLog (1 SaveChangesAsync)
        API-->>U: 200 OK { AuthResponseDTO(JWT_sid, RT, sessionId) }
    else User selects Send Code to Email (Deferred Dispatch)
        U->>API: POST /api/Auth/mfa/send-email { challengeId, challengeToken }
        API->>DB: Generate 6-digit CSPRNG OTP, set OtpCodeHash, EmailOtpSentAt=now, ExpiresAt=now+300s, ResendAvailableAt=now+60s (1 SaveChangesAsync)
        API->>Cache: Update snapshot (EmailCodeSent=true, ResendAvailableAt)
        API->>Q: Enqueue EmailJobKind.MfaOtpCode (non-blocking, < 1ms)
        API-->>U: 200 OK { expiresAt, remainingSeconds: 300, resendCooldownSeconds: 60, resendsRemaining: 3 }
        U->>API: POST /api/Auth/mfa/verify { challengeId, challengeToken, code, method: "email" }
        API->>DB: Atomic verify & issue UserSession (1 SaveChangesAsync)
        API-->>U: 200 OK { AuthResponseDTO(JWT_sid, RT, sessionId) }
    end
```

### 3.2 Performance Optimizations

| Optimization | Impact |
| :--- | :--- |
| **1. Zero-SMTP Login & TOTP Fast Path** | `POST /api/Auth/login` no longer queues an SMTP email. Users with Authenticator App enabled complete full MFA with **0 SMTP emails**, **0 email delivery wait (saves 1,500–4,000 ms)**, and **0 extra round-trips** before entering their 6-digit code. |
| **2. Zero-Allocation Span-Based RFC 6238 Verification** | `TotpHelper` computes HMAC-SHA-1 over stack-allocated 8-byte big-endian counters (`Span<byte>`) and compares codes via `CryptographicOperations.FixedTimeEquals` in **`< 0.05 ms`**. |
| **3. Cache-First Pre-Validation (`IMfaChallengeCache`)** | Extended `MfaChallengeCacheSnapshot` (`EmailCodeSent`, `TotpEnabled`) rejects expired challenges, bad tokens, replays, un-dispatched `method="email"` attempts, unauthorized `method="totp"` attempts, and early `/send-email` or `/resend` clicks in **`< 0.5 ms` with 0 PostgreSQL queries**. |
| **4. Single-Atomic-Save Verification** | Both TOTP and Email OTP verification update `MfaChallenge`, `User` (`TotpLastUsedTimeStep`, `MfaConsecutiveFailedAttempts = 0`), insert `UserSession`, and stage `AuditLog` in **1 `SaveChangesAsync()`** round-trip. |
| **5. 100% Local Client-Side QR Rendering** | `qrcode` renders SVG QR codes locally in `< 2 ms` in the browser — 0 network calls, 0 third-party dependency downtime, and 0 exposure of the user's TOTP secret outside the encrypted HTTPS channel. |

### 3.3 Where & How Users Get Their Authenticator App Code (Enrollment UX)

Users obtain their rotating 6-digit Authenticator App codes by pairing their phone once inside STARS **Profile → Security** (available to every role across `SystemAdmin_Dashboard`, `OpAdmin_Dashboard`, and `OpEmployee_Dashboard` via the shared `<AuthenticatorSetupCard />` component):

1. **Navigate to Profile → Security:** Click the profile menu in `GlobalHeader` → **My Profile** → **Security** card → **Authenticator App (2FA)** → **Set Up Authenticator App**.
2. **Confirm Current Password (Re-Authentication):** Enter current password to authorize generating a new secret (`POST /api/Auth/mfa/totp/setup`).
3. **Pair the Authenticator App (QR Code OR Manual Setup Key):**
   - **Scan QR Code (Primary):** The frontend renders a high-contrast QR code **100% locally in the browser** (`qrcode` library) encoding `otpauth://totp/Speedex%20STARS:{email}?secret={BASE32}&issuer=Speedex%20STARS&algorithm=SHA1&digits=6&period=30`. Users open **Google Authenticator** (or Microsoft Authenticator, Authy, 1Password), tap `+` → **Scan a QR code**, and scan the screen.
   - **Enter Setup Key Manually (Fallback):** Directly below the QR code, the UI displays:
     - **Account:** `{user.Email}` (Issuer: `Speedex STARS`)
     - **Manual Setup Key:** The 32-character RFC 4648 Base32 secret formatted in readable 4-character groups (e.g., `JBSW Y3DP EHPK 3PXP ...`) with a one-click **Copy Key** button
     - **Key Type:** `Time-based (30s, 6 digits)` — matching Google Authenticator's default **"Enter a setup key"** form.
4. **Verify & Activate:** The user enters the live 6-digit code shown in their authenticator app into the confirmation input (`POST /api/Auth/mfa/totp/confirm`). Only after the server verifies this live code does `IsTotpEnabled` become `true` (so abandoning setup never locks out the user).
5. **Subsequent Sign-Ins:** On every future login, `/login/confirm` (Unified Portal) and `/login` (STARS Direct) show the Method Chooser first; clicking **Authenticator App** lets the user type the current 6-digit code from Google Authenticator immediately with **0 emails sent**.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Feature Branches & Pre-Implementation Baselines
- [x] **Step 1: Create Backup Branches, Feature Branches & Capture Baselines (Both Repos)**
  - **Actions:**
    1. In **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-authenticator-app` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-authenticator-app-totp` from `origin/main`.
    2. In **Capstone-Frontend-Integration** (`E:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-authenticator-app` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-authenticator-app-totp` from `origin/main`.
    3. Record pre-implementation baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `node --test tests/auth-routing-and-proxy.test.mjs tests/tab-isolation-and-sso-handoff.test.mjs` (in `Capstone-Frontend-Integration`)

---

### Phase 2: Backend Cryptography, Schema, Settings & Cache Extension
- [x] **Step 2: Implement RFC 6238 `TotpHelper`, AES-256-GCM `TotpSecretProtector`, Schema Migration, `MfaSettings` & `IMfaChallengeCache` Extension**
  - **Branch (STARS):** `step-1-totp-crypto-schema-and-settings` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[NEW] backend/Modules/AuthenticationAndCredentials/TotpHelper.cs` — Pure .NET 9 RFC 6238 / RFC 4226 / RFC 4648 implementation:
      - `GenerateSecret()` (20 CSPRNG bytes = 160 bits), `ToBase32(ReadOnlySpan<byte>)`, `FromBase32(string)`.
      - `ComputeTotpCode(ReadOnlySpan<byte> secret, long timeStep, int digits = 6)` (HMAC-SHA-1 + RFC 4226 dynamic truncation).
      - `TryVerifyTotp(ReadOnlySpan<byte> secret, string code, DateTime utcNow, int periodSeconds, int skewSteps, long? lastUsedTimeStep, out long matchedTimeStep)` (checks `T - skew .. T + skew` using `FixedTimeEquals`, enforces `matchedTimeStep > lastUsedTimeStep` for replay prevention).
      - `BuildOtpAuthUri(string issuer, string accountLabel, string base32Secret, int digits = 6, int periodSeconds = 30)` conforming strictly to Google Authenticator Key URI Format.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/TotpSecretProtector.cs` — AES-256-GCM AEAD protector (`ITotpSecretProtector`):
      - Derives 256-bit key via `HKDF.DeriveKey(HashAlgorithmName.SHA256, masterKeyBytes, 32, salt, "STARS-MFA-TOTP-AES256GCM-V1")` using `MfaSettings:TotpEncryptionKey` (or fallback `JwtSettings:SecretKey`).
      - `Protect(Guid userId, ReadOnlySpan<byte> secret)` → `v1:{base64(nonce[12] || tag[16] || ciphertext[20])}` with `userId.ToByteArray()` as AAD.
      - `Unprotect(Guid userId, string protectedPayload)` → decrypts & authenticates tag + AAD; fails closed on any tamper or cross-user copy.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/MfaSettings.cs` — Add TOTP settings with RFC 6238 clamps:
      - `TotpIssuer = "Speedex STARS"`, `TotpPeriodSeconds = 30` (clamped `30..30` for Google Authenticator compatibility), `TotpAllowedClockSkewSteps = 1` (clamped `0..2`), `TotpSecretBytes = 20` (clamped `20..32`), `TotpEncryptionKey = ""`.
    - `[MODIFY] backend/Models/User.cs` — Add:
      - `bool IsTotpEnabled { get; set; } = false;`
      - `string? TotpSecretEncrypted { get; set; }` (`[MaxLength(256)]`)
      - `string? TotpPendingSecretEncrypted { get; set; }` (`[MaxLength(256)]`)
      - `DateTime? TotpEnrolledAt { get; set; }`
      - `long? TotpLastUsedTimeStep { get; set; }`
    - `[MODIFY] backend/Models/MfaChallenge.cs` — Add:
      - `DateTime? EmailOtpSentAt { get; set; }` (null until `POST /api/Auth/mfa/send-email` is invoked)
      - `string? VerifiedMethod { get; set; }` (`[MaxLength(20)]`: `"totp"` | `"email"`)
      - Update `OtpCodeHash` to allow empty string while awaiting method choice (no longer `[Required]`).
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IMfaChallengeCache.cs` — Extend `MfaChallengeCacheSnapshot` with `bool EmailCodeSent` and `bool TotpEnabled` so cache fast-path rejects un-dispatched email verifications and non-enrolled TOTP verifications with **0 DB queries**.
    - `[MODIFY] backend/Data/AppDbContext.cs` & `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Idempotent `ALTER TABLE "Users"` and `ALTER TABLE "MfaChallenges"` DDL for the new columns.
    - `[NEW] backend/Migrations/*_AddTotpAuthenticatorMfa.cs` — Matching idempotent EF Core migration + model snapshot update.
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs` — Add `List<string>? AvailableMfaMethods` (`["totp", "email"]` or `["email"]`) and `bool EmailCodeSent`.
    - `[MODIFY] backend/Models/DTOs/SessionDTOs.cs` — Add `string Method { get; set; } = "email";` to `MfaVerifyRequestDTO`; add `MfaSendEmailRequestDTO`, `TotpStatusResponseDTO`, `TotpSetupRequestDTO`, `TotpSetupResponseDTO`, `TotpConfirmRequestDTO`, `TotpDisableRequestDTO`.
    - `[MODIFY] backend/Program.cs` & `[MODIFY] backend/appsettings.json` — Register `ITotpSecretProtector` singleton and add default `MfaSettings` TOTP keys.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/TotpCryptoAndProtectorTests.cs` — Unit tests verifying RFC 6238 test vectors, Base32 round-trip, ±1 skew window, replay rejection, AES-256-GCM tamper & cross-user AAD rejection, and HKDF domain separation.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TotpCryptoAndProtectorTests" --configuration Release` (0 failures).

---

### Phase 3: Backend Deferred-Dispatch MFA & TOTP Verification Flow
- [x] **Step 3: Refactor `AuthService` & `AuthController` for Deferred Email Dispatch + Dual-Method (`totp` / `email`) Verification**
  - **Branch (STARS):** `step-2-backend-deferred-mfa-and-totp-auth` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs` — Update `VerifyMfaOtpAsync(..., string method = "email")`; add `SendMfaEmailOtpAsync(Guid challengeId, string challengeToken, string? ipAddress = null)`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - **`IssueMfaChallengeAsync`:** Create `MfaChallenge` with `EmailOtpSentAt = null`, `OtpCodeHash = string.Empty`, `ResendAvailableAt = now` (ready for immediate first send), `ExpiresAt = now.AddSeconds(EffectiveOtpLifetimeSeconds)`. **Do NOT enqueue an email.** Return `AvailableMfaMethods = user.IsTotpEnabled ? ["totp", "email"] : ["email"]`, `EmailCodeSent = false`.
      - **`SendMfaEmailOtpAsync` (`POST /api/Auth/mfa/send-email`):**
        - If `challenge.EmailOtpSentAt == null`: generates first 6-digit CSPRNG OTP, sets `OtpCodeHash`, `EmailOtpSentAt = now`, `LastSentAt = now`, `ExpiresAt = now + OtpLifetimeSeconds`, `ResendAvailableAt = now + ResendCooldownSeconds`, `ResendCount = 0`, saves, caches, enqueues `EmailJobKind.MfaOtpCode`, returns `MfaResendResponseDTO` (`ResendsRemaining = EffectiveMaxResendsPerChallenge`).
        - If `challenge.EmailOtpSentAt != null`: delegates to the exact `ResendMfaOtpAsync` throttle/rotation logic (60s cooldown, max 3 resends, never resets `MfaConsecutiveFailedAttempts`).
      - **`ResendMfaOtpAsync` (`POST /api/Auth/mfa/resend`):** Works seamlessly whether called after `send-email` or as a fallback.
      - **`VerifyMfaOtpAsync` (`POST /api/Auth/mfa/verify`):**
        - Normalize `method` (`"totp"` or `"email"`). Reject unknown method with `MFA_INVALID_REQUEST`.
        - Cache fast-path rejects bad token, expired, terminal status, `method == "totp" && !cached.TotpEnabled` (`MFA_TOTP_NOT_ENABLED`), or `method == "email" && !cached.EmailCodeSent` (`MFA_EMAIL_NOT_SENT`) in `< 0.5 ms` with **0 DB queries**.
        - For `method == "totp"`: decrypt `user.TotpSecretEncrypted` with `user.Id` AAD, call `TotpHelper.TryVerifyTotp(...)`:
          - If code matches a step `<= user.TotpLastUsedTimeStep`: return `MFA_TOTP_ALREADY_USED` (replay blocked per RFC 6238 §5.2 — does not leak secret, increments failure counter if invalid).
          - If mismatch: call shared `RegisterFailedOtpAttemptAsync` (increments `User.MfaConsecutiveFailedAttempts`, enforces 5-failure / 15-min lockout across both methods).
          - If valid: set `user.TotpLastUsedTimeStep = matchedTimeStep`, `challenge.VerifiedMethod = "totp"`, consume challenge atomically, issue `UserSession` + JWT + RT in **1 `SaveChangesAsync()`**.
        - For `method == "email"`: require `challenge.EmailOtpSentAt.HasValue`, verify `HMAC-SHA256`, set `challenge.VerifiedMethod = "email"`, consume challenge atomically in **1 `SaveChangesAsync()`**.
      - **`RevokeAllSessionsAndPendingChallengesAsync`:** Also clears `user.TotpPendingSecretEncrypted = null` on password change/reset/deactivation (`SEC-17` / `SEC-20`).
    - `[MODIFY] backend/Controllers/AuthController.cs` — Add `[AllowAnonymous] [HttpPost("mfa/send-email")] [EnableRateLimiting("AuthRateLimit")]`; pass `dto.Method` in `POST /api/Auth/mfa/verify`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/MfaTestHelper.cs` & existing MFA tests — Update helper to support both `LoginSendEmailAndVerifyAsync` and `LoginAndVerifyTotpAsync`.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/MfaTotpFlowTests.cs` — Comprehensive backend tests for deferred email dispatch, TOTP verification, ±1 clock skew, replay prevention, cross-method shared 5-attempt lockout, switching from TOTP to Email OTP mid-challenge, and cache-first 0-DB rejections.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).

---

### Phase 4: Backend Authenticated TOTP Enrollment & Management Endpoints
- [x] **Step 4: Implement Self-Service TOTP Enrollment (`status`, `setup`, `confirm`, `disable`) & Manager Recovery Reset**
  - **Branch (STARS):** `step-3-backend-totp-enrollment-endpoints` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs` & `AuthService.cs` — Add:
      - `GetTotpStatusAsync(Guid userId)` → `{ isEnabled, enrolledAt, issuer }`.
      - `BeginTotpSetupAsync(Guid userId, string currentPassword)` → verifies current password, generates 160-bit CSPRNG secret, encrypts into `user.TotpPendingSecretEncrypted` (leaves `IsTotpEnabled` unchanged until confirmed), returns `{ manualEntryKey, otpauthUri, issuer, digits: 6, periodSeconds: 30 }`. Never logs secret or URI (`SEC-18`).
      - `ConfirmTotpSetupAsync(Guid userId, string code, string? ipAddress = null)` → verifies 6-digit code against `TotpPendingSecretEncrypted`, promotes to `TotpSecretEncrypted`, sets `IsTotpEnabled = true`, `TotpEnrolledAt = now`, `TotpLastUsedTimeStep = matchedStep`, clears `TotpPendingSecretEncrypted`, logs `AuditLog`, saves atomically.
      - `DisableTotpAsync(Guid userId, string currentPassword, string? totpCode, string? ipAddress = null)` → verifies current password + valid TOTP code, clears all TOTP columns, logs `AuditLog`, saves atomically.
      - `AdminResetUserTotpAsync(Guid targetUserId, Guid actorUserId, string? ipAddress = null)` → Manager-only recovery reset for lost phones (clears TOTP columns, revokes pending MFA challenges, logs `AuditLog`).
    - `[MODIFY] backend/Controllers/AuthController.cs` — Add `[Authorize]` endpoints:
      - `GET /api/Auth/mfa/totp/status`
      - `POST /api/Auth/mfa/totp/setup` (`[EnableRateLimiting("AuthRateLimit")]`)
      - `POST /api/Auth/mfa/totp/confirm` (`[EnableRateLimiting("MfaVerifyRateLimit")]`)
      - `POST /api/Auth/mfa/totp/disable` (`[EnableRateLimiting("AuthRateLimit")]`)
    - `[MODIFY] backend/Controllers/UserController.cs` — Add `[Authorize(Policy = "ManagerOnly")] [HttpPost("{id:guid}/reset-totp")]` for lost-phone admin recovery.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/TotpEnrollmentTests.cs` — Tests for setup requiring password, unconfirmed setup not activating TOTP, valid confirm activating TOTP, wrong confirm rejected, disable requiring password + code, and Manager recovery reset.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (0 failures).

---

### Phase 5: STARS Frontend — Direct Login Method Chooser & Authenticator Setup UI
- [x] **Step 5: Upgrade STARS Direct `login.tsx` with Pre-Send Method Chooser & TOTP Verification**
  - **Branch (STARS):** `step-4-stars-frontend-login-method-chooser` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx` & `login.css`:
      - Store `availableMethods: ('totp' | 'email')[]`, `selectedMethod: 'choose' | 'totp' | 'email'`, `emailCodeSent: boolean` in `MfaChallengeState`.
      - When `POST /api/Auth/login` returns `requiresMfa: true`, show the **Method Chooser** first (before sending any email!):
        - **Authenticator App** card/button (active when `'totp'` in `availableMethods`; muted with *"Not set up"* note when not enrolled). Clicking immediately shows the 6-digit Authenticator App code input (0 extra network calls).
        - **Send Code to Email** card/button (shows `maskedEmail`). Clicking calls `POST /api/Auth/mfa/send-email` and opens the 6-digit Email OTP input with the 5-minute countdown and 60s resend cooldown.
      - Include a **"Use another verification method"** link on both input views so users can switch between Authenticator App and Email OTP seamlessly within the same challenge.
      - Send `{ challengeId, challengeToken, code, method }` to `POST /api/Auth/mfa/verify`.
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx` — Add tests for method chooser, deferred `/mfa/send-email`, TOTP verification, and method switching.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures).

- [x] **Step 6: Create Reusable `<AuthenticatorSetupCard />` & Mount in Profile Security Settings**
  - **Branch (STARS):** `step-5-stars-frontend-authenticator-setup-ui` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[MODIFY] frontend/package.json` — Install lightweight local QR renderer `qrcode` + `@types/qrcode`.
    - `[NEW] frontend/src/components/AuthenticatorSetupCard/AuthenticatorSetupCard.tsx` & `AuthenticatorSetupCard.css` — Clean Speedex OneUI component mounted inside the Profile Security section of all dashboards:
      - Displays current status (`Enabled` badge + enrolled date, or `Not Configured` badge).
      - **Step 1 (Re-Auth):** Current password input → calls `POST /api/Auth/mfa/totp/setup`.
      - **Step 2 (QR Code + Manual Key Display):**
        - Renders a crisp scannable QR code **100% locally** in the browser via `qrcode.toDataURL(otpauthUri)` (zero external QR API calls).
        - Displays a collapsible/always-visible **"Can't scan? Enter setup key manually"** box showing the **formatted 4-character grouped Base32 secret** (e.g., `XXXX XXXX ...`), one-click **Copy Key** button with copied feedback, **Issuer (`Speedex STARS`)**, **Account (`email`)**, and **Type (`Time-based, 30s`)** so users can pair Google Authenticator, Microsoft Authenticator, Authy, or 1Password with or without a camera.
      - **Step 3 (Verify & Activate):** 6-digit numeric confirmation input → calls `POST /api/Auth/mfa/totp/confirm` → activates `IsTotpEnabled = true` and wipes the secret/QR from React state immediately.
      - **Disable Flow:** Password + current 6-digit TOTP code confirmation → calls `POST /api/Auth/mfa/totp/disable` (returns user to Email OTP).
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` — Mount `<AuthenticatorSetupCard />` inside the Profile `Security` card.
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` — Mount `<AuthenticatorSetupCard />` inside the Profile `Security Settings` card.
    - `[MODIFY] frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx` — Mount `<AuthenticatorSetupCard />` inside the Profile `Account & Security` card.
    - `[NEW] frontend/src/test/AuthenticatorSetupCard.test.tsx` — Unit tests for status load, QR + manual key setup, confirm activation, and disable flow.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures).
    - `npm --prefix frontend run build` (0 TypeScript/Vite errors).

---

### Phase 6: Unified Portal (`Capstone-Frontend-Integration`) — Method Chooser & TOTP on `/login/confirm`
- [x] **Step 7: Upgrade `LoginPage.tsx`, `mfaAuthFlow.ts` & `LoginConfirmationPage.tsx` with Pre-Send Method Chooser + Authenticator App Mode**
  - **Branch (Capstone-Frontend-Integration):** `step-6-portal-mfa-method-chooser-and-totp` (from `feature/mfa-authenticator-app-totp`)
  - **Target Files:**
    - `[MODIFY] src/utils/mfaAuthFlow.ts` — Add `availableMfaMethods: Array<'totp' | 'email'>` and `emailCodeSent: boolean` to `PendingMfaChallenge`.
    - `[MODIFY] src/pages/LoginPage.tsx` — Pass `availableMfaMethods` (defaulting to `['email']` if omitted) and `emailCodeSent` from STARS `/api/Auth/login` into `setPendingMfaChallenge(...)` before navigating to `/login/confirm`.
    - `[MODIFY] src/pages/LoginConfirmationPage.tsx` & `LoginConfirmationPage.css`:
      - Wrap inside `<AuthHeroLayout>` with exact Speedex palette (`#0B1437`, `#00776D`/`#00A99D`, `#F8FAFC`, `Montserrat`/`Inter`).
      - **Step A — Method Chooser View (shown immediately on arrival when `emailCodeSent === false`):**
        - Heading: `Choose Verification Method`
        - Option 1: **Authenticator App** (`Smartphone` / `ShieldCheck` icon, `"Enter the 6-digit code from Google Authenticator or your authenticator app"`). Enabled when `availableMfaMethods.includes('totp')` (with `Instant` pill); when not enrolled, shown clearly disabled with helper text (`"Not set up yet — enable in Profile → Security"`). Clicking transitions immediately to the 6-box TOTP input (`mode = 'totp'`).
        - Option 2: **Email Verification Code** (`Mail` icon, `"Send a 6-digit code to {maskedEmail}"`). Clicking calls `POST {mfaBaseUrl}/api/Auth/mfa/send-email`, sets `emailCodeSent = true`, syncs the 5-minute expiry & 60s resend timers from the server response, and transitions to the 6-box Email OTP input (`mode = 'email'`).
      - **Step B — 6-Box Verification Input View (`mode === 'totp'` or `mode === 'email'`):**
        - Reuses the existing accessible 6-box numeric input (auto-advance, Backspace, clipboard paste, `one-time-code`).
        - In `totp` mode: subtitle says `"Open your authenticator app (e.g. Google Authenticator) and enter the 6-digit code."`, hides email resend controls, shows challenge session expiry timer, and offers a secondary link **"Send a code to my email instead"** (which calls `/mfa/send-email` if not sent yet, or switches directly if already sent).
        - In `email` mode: retains exact 5-minute code countdown, 60-second resend cooldown, and offers **"Use Authenticator App instead"** when `availableMfaMethods.includes('totp')`.
        - Submits `{ challengeId, challengeToken, code, method: mode }` to `POST {mfaBaseUrl}/api/Auth/mfa/verify`.
        - On success: calls shared `completeStarsLogin(...)` (companion DMS/FOMS auth still strictly post-MFA!).
    - `[MODIFY] tests/auth-routing-and-proxy.test.mjs` — Add tests for `availableMfaMethods` handoff, pre-send chooser state, deferred `/mfa/send-email`, TOTP `method: "totp"` verification, method switching, and untouched DMS/FOMS fallback paths.
  - **Verification:**
    - `node --test tests/auth-routing-and-proxy.test.mjs tests/tab-isolation-and-sso-handoff.test.mjs` (0 failures).
    - `npm run build` (0 TypeScript/Vite errors).

---

### Phase 7: Full Regression, Edge-Case Verification, Security Audit & Performance Benchmarks
- [x] **Step 8: Run Full Regression Suites, Edge-Case Matrix, 21/21 Security Audit & Performance Benchmarks**
  - **Branch (STARS):** `step-7-regression-security-and-perf-verification` (from `feature/mfa-authenticator-app-totp`)
  - **Branch (Capstone-Frontend-Integration):** `step-8-portal-regression-verification` (from `feature/mfa-authenticator-app-totp`)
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
       - Run `node scripts/generate-security-audit-pdf.mjs` and verify **21/21 security domains** remain `COMPLIANT / VERIFIED`.
       - Verify zero plaintext TOTP secrets or `otpauth://` URIs appear in logs (`SEC-18`) or unencrypted DB columns (`SEC-06`).
    5. **Performance Verification (`MfaPerformanceTests`):**
       - Verify `POST /api/Auth/login` triggers **0 SMTP / email queue calls** before the user chooses Email OTP.
       - Verify `TotpHelper.TryVerifyTotp` + `TotpSecretProtector.Unprotect` p50 latency is **`< 0.5 ms`** over 500 iterations.
       - Verify cache-first rejection of un-dispatched `method="email"`, non-enrolled `method="totp"`, expired, and bad-token requests executes with **0 PostgreSQL queries** (disposed `DbContext` proof) and p50 **`< 1 ms`**.

---

### Phase 8: Plan Archival, Comprehensive Report & Pull Requests (`gh`)
- [x] **Step 9: Archive Plan, Generate Report & Open PRs to `origin/main`**
  - **Actions:**
    1. Confirm all steps above are checked `[x]` and all tests/builds/audits passed.
    2. Move/archive this plan to `docs/archived_implementation_plans/MFA_AUTHENTICATOR_APP_TOTP_PLAN.md`.
    3. Write comprehensive report to `docs/reports/MFA_AUTHENTICATOR_APP_TOTP_REPORT.md` documenting all created/modified files across both **STARS** and **Capstone-Frontend-Integration**, regression test results, edge-case matrix results, security audit results (21/21), and performance benchmarks.
    4. Push feature branches (`feature/mfa-authenticator-app-totp`) in both repos (backup branches `backup/main-before-mfa-authenticator-app` already verified on `origin`).
    5. Create PRs to `origin/main` in both repos using `gh pr create` (**strictly zero AI attribution** in commits, titles, or descriptions).

---

## 5. Edge-Case Verification Matrix (Mandatory Test Coverage)

| # | Edge Case | Expected Behavior |
| :-: | :--- | :--- |
| **EC-1** | **Deferred Email Dispatch on `/login`** | `POST /api/Auth/login` returns `requiresMfa: true`, `emailCodeSent: false`, and queues **0** emails until `POST /api/Auth/mfa/send-email` is explicitly called. |
| **EC-2** | **Valid TOTP Code (Current Step `T` & Clock Skew `T-1`, `T+1`)** | Succeeds via `POST /api/Auth/mfa/verify` (`method: "totp"`), records `TotpLastUsedTimeStep`, creates `UserSession`, resets `MfaConsecutiveFailedAttempts = 0`, marks challenge `Verified` (`VerifiedMethod = "totp"`), issues JWT + RT. |
| **EC-3** | **TOTP Replay Attack Within Same 30s Window (RFC 6238 §5.2)** | Logging in again within the same 30-second step (or skew window) and re-submitting the already-used TOTP code is rejected (`MFA_TOTP_ALREADY_USED`) because `matchedStep <= user.TotpLastUsedTimeStep`. |
| **EC-4** | **Verify Email OTP Before Clicking "Send Code to Email"** | Calling `/mfa/verify` with `method: "email"` while `EmailOtpSentAt == null` is rejected immediately (`MFA_EMAIL_NOT_SENT`) from `IMfaChallengeCache` with **0 DB queries**. |
| **EC-5** | **Verify TOTP When User Has Not Enrolled Authenticator App** | Calling `/mfa/verify` with `method: "totp"` when `user.IsTotpEnabled == false` is rejected immediately (`MFA_TOTP_NOT_ENABLED`) from `IMfaChallengeCache` with **0 DB queries**. |
| **EC-6** | **Shared Consecutive Failure Counter Across Methods (NIST SP 800-63B-4)** | User enters 3 wrong TOTP codes → switches to Email OTP → enters 2 wrong Email OTP codes (total 5) → **MFA lockout triggers** (`MfaLockedUntil = now + 15m`), blocking both TOTP and Email OTP. |
| **EC-7** | **Mid-Challenge Method Switching** | User starts on TOTP screen, clicks "Send a code to my email instead" → `/mfa/send-email` sends email OTP → user verifies with Email OTP (or switches back to TOTP and verifies). Both paths work cleanly on the same `MfaChallenge`. |
| **EC-8** | **Abandoned TOTP Enrollment Does Not Lock Out User** | User calls `/mfa/totp/setup` (storing `TotpPendingSecretEncrypted`) and closes the browser without calling `/mfa/totp/confirm`. `IsTotpEnabled` remains `false`; user still signs in normally with Email OTP. |
| **EC-9** | **AES-256-GCM Ciphertext Tamper & Cross-User AAD Protection** | Modifying any byte of `TotpSecretEncrypted` or copying User A's encrypted blob into User B's row fails decryption immediately (`CryptographicException` → handled safely without leaking secrets). |
| **EC-10** | **Lost Phone Recovery (Email Fallback + Manager Reset)** | A TOTP-enrolled user who loses their phone can still sign in by choosing Email OTP on `/login/confirm`, and a Manager can reset their TOTP enrollment via `POST /api/User/{id}/reset-totp` (audited). |
| **EC-11** | **Password Change / Reset / Deactivation While Setup or Challenge Pending (`SEC-17`/`SEC-20`)** | Cancels all `Pending` `MfaChallenges`, clears `TotpPendingSecretEncrypted`, revokes all `UserSessions`, and evicts `IMfaChallengeCache`. |
| **EC-12** | **Multi-System Portal Flow & Legacy DMS/FOMS Isolation** | Multi-system users (STARS + DMS + FOMS) still fire companion auth **only** after TOTP or Email OTP verification succeeds; DMS-only and FOMS-only accounts remain 100% untouched; direct `/login/confirm` without challenge redirects to `/login`. |
| **EC-13** | **All Existing Email OTP & Multi-Session Flows Intact** | Existing `UserSessions`, `SessionsTab`, 15-min per-session idle timeout, 60s email resend cooldown, 3-resend cap, and single-use concurrent replay guard (`MfaChallenge.Status` concurrency token) continue passing 100%. |

---

## 6. Post-Merge CI Fix (Frontend + Docker Images)

**Findings**
- After PR #90 merged, `Continuous Integration / Frontend` and `Docker Images` failed on `main` (auto-opened issues #93 and #94). The backend job, Vercel and the CD build passed.
- Both failed at `npm ci` with `Missing: @emnapi/core@2.0.0-beta.2 from lock file` and the same for `@emnapi/runtime`.
- Cause: `frontend/package-lock.json` was regenerated locally with npm 11 (Node 24) when `qrcode` was added in Step 6. npm 11 leaves out the optional peer dependencies `@emnapi/core` and `@emnapi/runtime` of `@napi-rs/wasm-runtime`. CI and the frontend Dockerfile use Node 22 (npm 10.9.x), whose `npm ci` requires them and rejects the lock as out of sync.
- This was not caught locally because the local `npm ci` uses npm 11, which accepts the lock.

**Files modified**
- `frontend/package-lock.json`

**Fix**
- Regenerated the lock with npm 10.9.9 (`npx npm@10.9.9 install --package-lock-only --ignore-scripts`). It adds the `@emnapi/core` and `@emnapi/runtime` entries (2.0.0-beta.2, optional, dev) and normalizes some `peer` flags. No `package.json` or dependency version changes.
- Verified with `npx npm@10.9.9 ci --dry-run` (passes).
- Lesson: regenerate the lock with npm 10 (matching CI and Docker) rather than the local npm 11.
