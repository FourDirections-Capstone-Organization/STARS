# Implementation Plan: Standards-Based MFA "Remember This Device" (Trusted Device) Refactoring

**Status:** COMPLETED (all steps verified; PRs opened)  
**Target Architecture:** Split-Token (`Selector.Validator`, 128-bit + 256-bit CSPRNG) `HttpOnly` First-Party Cookie (`__Host-stars_mfa_device`) + SHA-256 Hashed Storage (`TrustedDevices`) + Rotation-on-Use with Reuse/Theft Detection + Zero-DB Cache-First Pre-Validation (`ITrustedDeviceCache`) + 30-Day Absolute Non-Sliding Lifetime + 5-Device Bounded LRU Cap + Mandatory Revocation on Security Events + Self-Service `<TrustedDevicesCard />` Management UI  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `frontend/vercel.json`, `docs/**`) and **Capstone-Frontend-Integration** (`src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx`, `src/pages/LoginConfirmationPage.css`, `src/utils/mfaAuthFlow.ts`, `tests/**`)

---

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-mfa-trusted-device` | `feature/mfa-trusted-device` | `step-1-*` .. `step-5-*`, `step-7-*` |
| **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-mfa-trusted-device` | `feature/mfa-trusted-device` | `step-6-*`, `step-8-*` |

---

## 1. Current Architecture Analysis & Bottlenecks

### 1.1 Current MFA Login Flow (Friction & Opportunities Identified)
STARS now enforces both **Progressive Login Lockout** (`5` attempts/tier → `15m / 30m / 60m` cap) and **Multi-Method MFA** (RFC 6238 Authenticator App TOTP + Deferred Email OTP). However, every single sign-in from the same personal workstation or phone currently forces a full MFA challenge:

1. **Repeated MFA Friction After 15-Minute Inactivity Timeouts:** Because `SessionSettings.InactivityTimeoutInMinutes = 15`, employees signing back in multiple times a day on their own dedicated workstation must repeatedly open their Authenticator App or wait for an Email OTP.
2. **Unnecessary MFA DB + SMTP Overhead on Known Devices:** Every repeat sign-in on an already-verified browser currently runs:
   - `IssueMfaChallengeAsync` (queries prior pending `MfaChallenges`, inserts a new `MfaChallenge` row, stages an `AuditLog`, saves to PostgreSQL),
   - Optional `POST /api/Auth/mfa/send-email` (generates OTP, updates `MfaChallenge`, enqueues MailKit SMTP email — **1,500–4,000 ms** user wait), and
   - `POST /api/Auth/mfa/verify` (loads `MfaChallenge` + `User`, verifies code, inserts `UserSession`, saves to PostgreSQL).
3. **Misleading "Remember me" Checkbox in Unified Portal:** `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` currently has a `rememberMe` checkbox that **only saves the Employee ID in `localStorage`** (`speedex_remember_me` / `speedex_remembered_employee_id`). It does not establish cryptographic device trust or skip MFA.
4. **Cross-Origin Cookie Deployment Topology:**
   - **Unified Portal (`speedex-system.vercel.app`)** already proxies `/api/stars/*` same-origin via `vercel.json` (and `vite.config.ts` in dev), so adding `credentials: 'include'` makes `HttpOnly; Secure; SameSite=Lax` cookies 100% first-party with zero third-party cookie blocking (Safari ITP / Firefox ETP / Chrome).
   - **STARS Direct Frontend (`stars-two-chi.vercel.app`)** currently has `/api` proxied in `vite.config.ts` for dev, but calls `https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net` cross-origin in production (`vercel.json` has no `/api` rewrite). Adding a single `/api/(.*)` rewrite in `STARS/frontend/vercel.json` and sending `withCredentials: true` on same-origin `/api/Auth/*` requests eliminates cross-site cookie blocking cleanly without weakening `SameSite` or falling back to XSS-vulnerable `localStorage` tokens.

### 1.2 Guardrails & Execution Rules
- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or editing source code.
- **Fullstack Alignment (Zero Disconnected Layers):** Every contract change (`MfaVerifyRequestDTO.RememberDevice`, `AuthResponseDTO.TrustedDeviceUsed`, `AuthResponseDTO.TrustedDeviceExpiresAt`, `GET/DELETE /api/Auth/trusted-devices`, `HttpOnly` cookie handling, and UI checkboxes/cards) must be synchronized across **STARS Backend**, **STARS Frontend**, and **Capstone-Frontend-Integration**.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or npm packages** — reuse .NET 9 `RandomNumberGenerator`, `SHA256` (`TokenHasher`), `CryptographicOperations.FixedTimeEquals`, `IMemoryCache`, `DeviceInfoParser`, `IIpLocationResolver`, `AuditLogService`, and existing frontend `DataTable`/`StatusBadge`/`ConfirmationModal` components.
  - Mirror existing proven STARS patterns: `TrustedDeviceSettings` (like `LockoutSettings`/`MfaSettings`), `ITrustedDeviceCache` (like `ILoginLockoutCache`/`IMfaChallengeCache`), and `<TrustedDevicesCard />` (like `<AuthenticatorSetupCard />`).
  - Keep all device-trust validation, issuance, rotation, and revocation centralized in `AuthService` (and a small shared helper for `UserService` deactivation/archiving).
- **Non-Breaking for Existing Security Controls & Companion Systems:**
  - **Password check and Progressive Login Lockout (`AUTH_LOCKED_OUT`) ALWAYS execute before trusted-device evaluation.** A trusted device cookie NEVER bypasses password verification, account status checks (`IsArchived`, `IsDeactivated`, `IsActive`, `IsEmailVerified`), login lockouts, or active MFA lockouts (`MfaLockedUntil`).
  - Legacy DMS-only and FOMS-only fallback login paths in `Capstone-Frontend-Integration` remain 100% untouched.
  - Existing multi-session management (`UserSessions`, `SessionsTab`, 15-minute idle timeout) remains intact: normal single-session logout or idle timeout ends the active session while preserving the device's 30-day MFA trust (so the user still enters their password, then skips the MFA prompt).
  - Preserve all 21 security controls (`SEC-01` – `SEC-21`), especially `SEC-06` (hashed storage), `SEC-09` (no pre-auth enumeration), `SEC-17`/`SEC-20` (full revocation on password/account changes), and `SEC-18` (zero raw tokens or hashes in logs).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report with error logs and root cause, and notify the user so a dedicated fix session can resolve it instead of retrying blindly.
- **Git Branching, Backup Points & PR Discipline:**
  - Fetch `origin` and branch cleanly from `origin/main` in both repositories.
  - Create and push backup branches (`backup/main-before-mfa-trusted-device`) from `origin/main` in both repos **before** any code edits.
  - Use one isolated step branch (`step-N-<short-name>`) per step; merge each step into `feature/mfa-trusted-device` only after its verification passes.
  - After full verification, open PRs to `origin/main` using `gh pr create` (**strictly zero AI attribution** — never mention Claude, AI, or assistants in commits, PR titles, or PR bodies).
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_REMEMBER_ME_PLAN.md`.
  2. Create a comprehensive report at `docs/reports/MFA_TRUSTED_DEVICE_REMEMBER_ME_REPORT.md` documenting all created/modified files across both repos, regression test results, edge-case verification results, and performance benchmark results.

---

## 2. Standards & Credible Source Justification for Every Value

Every lifetime, entropy length, storage hash, cookie flag, rotation rule, device cap, and revocation trigger in this design is strictly grounded in authoritative NIST, OWASP, IETF, and enterprise IdP specifications — **zero invented or blindly guessed values**.

| Parameter / Policy | Concrete STARS Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Initial MFA Still Mandatory (Opt-In Only)** | Issued **only** after a verified MFA ceremony (`POST /api/Auth/mfa/verify` with valid TOTP or Email OTP) when `rememberDevice == true` (**unchecked by default**) | **NIST SP 800-63B-4** & **OWASP Multifactor Authentication Cheat Sheet** state that cookies/device tokens shall **never** substitute for initial MFA; trust may only be recorded after a verified MFA event. Default-unchecked opt-in prevents accidentally trusting shared/kiosk computers. | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) |
| **Trusted Device Lifetime (TTL)** | **`30` days** default (configurable in `TrustedDeviceSettings`, hard-clamped **`1..30` days**; **absolute / non-sliding** from issuance) | **Auth0 Universal Login MFA** standardizes on a 30-day "Remember this browser" window; **Okta** recommends 14–30 days for corporate users; **OWASP MFA Cheat Sheet** mandates a finite, hard-capped lifespan (e.g., 30 days) so users must re-prove possession of their second factor periodically. Non-sliding absolute expiry ensures trust cannot be extended indefinitely. | [Auth0 MFA Remember Browser](https://auth0.com/docs/secure/multi-factor-authentication/customize-mfa) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) · [Microsoft Entra Sign-In Frequency](https://learn.microsoft.com/en-us/entra/identity/conditional-access/howto-conditional-access-session-lifetime) |
| **Token Architecture & Entropy** | Split token `{selector}.{validator}`:<br/>• `Selector`: **`128` bits (`16` CSPRNG bytes)** Base64Url<br/>• `Validator`: **`256` bits (`32` CSPRNG bytes)** Base64Url | **OWASP ASVS v4.0.3 §3.2.1** & **OWASP Session Management Cheat Sheet** mandate ≥ 128 bits of CSPRNG entropy for persistent tokens (256 bits gives 2× security margin). The **OWASP Split-Token (Selector/Validator) Pattern** enables O(1) indexed DB lookup by `Selector` while preventing timing side-channels against the secret `Validator`. | [OWASP ASVS v4.0.3 §3.2.1](https://owasp.org/www-project-application-security-verification-standard/) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) |
| **Server-Side Storage & Constant-Time Comparison** | Store **only `SHA-256(validator)`** (`TokenHasher.HashToken`) in `TrustedDevices.ValidatorHash`; compare via `CryptographicOperations.FixedTimeEquals` (**never** store or log raw token — `SEC-06`, `SEC-18`) | **OWASP Session Management Cheat Sheet** & **OWASP ASVS v4.0.3 §3.5.3** require storing persistent tokens hashed with SHA-256 so a database leak cannot be replayed to bypass MFA, and comparing hashes in constant time to prevent timing attacks. Slow password KDFs (PBKDF2/Argon2) are unnecessary for 256-bit CSPRNG tokens. | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP ASVS v4.0.3 §3.5.3](https://owasp.org/www-project-application-security-verification-standard/) |
| **Cookie Security Flags & Prefix** | Cookie name **`__Host-stars_mfa_device`** (HTTPS) / `stars_mfa_device` (local HTTP dev); **`HttpOnly=true`**, **`Secure=true`** (HTTPS), **`SameSite=Lax`** (same-origin proxy), **`Path=/`**, no `Domain` attribute | **IETF RFC 6265bis §4.1.3.2 (`__Host-` prefix)** & **OWASP Session Management / Cookie Security Cheat Sheet**: `HttpOnly` blocks XSS token theft; `Secure` enforces TLS; `SameSite=Lax` prevents CSRF; `__Host-` locks the cookie to the exact host and prevents subdomain cookie tossing. | [IETF RFC 6265bis §4.1.3.2](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **Token Rotation on Use & Reuse/Theft Detection** | On every successful trusted-device login: **rotate `Validator`** (fresh 256-bit CSPRNG, keep original absolute `ExpiresAt`). If a known `Selector` arrives with a **mismatched `Validator`**: **immediately revoke the device**, clear the cookie, log `authn_trusted_device_mismatch`, and require full MFA | **OWASP Session Management Cheat Sheet** & **IETF RFC 9700 §4.14.2** recommend rotating long-lived tokens on use and revoking on mismatch/reuse detection so a stolen cookie is detected and neutralized immediately. | [IETF RFC 9700 §4.14.2](https://datatracker.ietf.org/doc/html/rfc9700) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **Contextual Device Binding** | Bound to **`UserId` + `Browser` + `OperatingSystem`** (`DeviceInfoParser`). Different `UserId` on shared browser → ignore cookie (require MFA, do not revoke User A's device). Same `UserId` + valid token but **changed OS or Browser family** → revoke device, log anomaly, force MFA. IP is logged for audit, **not** hard-bound | **OWASP MFA Cheat Sheet** & **NIST SP 800-63B-4 §4.3.3** recommend tying persistent trust tokens to stable browser/OS context to detect cookie exfiltration to another machine while avoiding brittle exact-IP locks that break roaming mobile/Wi-Fi users. | [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) · [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Max Active Trusted Devices per User** | **`5` active trusted devices** per user (configurable, clamped **`1..20`**); trusting a 6th automatically revokes the oldest least-recently-used (`LastUsedAt`) device | **OWASP ASVS v4.0.3 §3.3** recommends bounding concurrent persistent credentials per account to limit exposure surface and prevent unbounded database growth. 5 covers work desktop, laptop, phone, tablet, and backup browser. | [OWASP ASVS v4.0.3 §3.3](https://owasp.org/www-project-application-security-verification-standard/) |
| **Mandatory Revocation on Security Events** | Auto-revoke **all** user `TrustedDevices` on: **Password Change**, **Password Reset**, **Account Deactivation/Archiving**, **TOTP Disable**, **Admin TOTP Reset**, plus **Self-Service Revoke One / Revoke All** in Profile → Security. Normal logout/idle timeout **preserves** device trust | **NIST SP 800-63B-4 §4 (Authenticator Revocation & Compromise Response)** & **OWASP MFA Cheat Sheet** require invalidating all persistent device-trust artifacts whenever credentials or authenticators change or an account is disabled, and giving users full visibility/revocation control. | [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) |
| **Security Activity Logging (`AuditLog`)** | Log `TrustedDeviceAdded`, `Login (trusted device — MFA bypassed)`, `TrustedDeviceRevoked`, `TrustedDeviceMismatch` with userId, IP, deviceName, location (**zero raw tokens/hashes — `SEC-18`**) | **OWASP Logging Cheat Sheet**, **NIST SP 800-53 Rev. 5 AU-2**, and **OWASP ASVS v4.0.3 V7.2.1** mandate auditing device trust grants, MFA bypasses, revocations, and token anomalies. | [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [NIST SP 800-53 Rev. 5 AU-2](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AU-02) |

---

## 3. Performance-Optimal Target Architecture

### 3.1 End-to-End Trusted Device Issuance, Bypass & Rotation Flow

```mermaid
sequenceDiagram
    participant U as User Browser (Unified Portal / STARS Direct)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (ITrustedDeviceCache)
    participant DB as PostgreSQL (Users + TrustedDevices + UserSessions + AuditLogs)

    Note over U,DB: Flow A — First Login on Untrusted Browser (Opt-In After MFA)
    U->>API: POST /api/Auth/login { identifier, password } (no device cookie)
    Note over API: 0 extra DB queries, 0 cache lookups (0.00 ms overhead)
    API-->>U: 200 OK { requiresMfa: true, availableMfaMethods, ... }
    U->>API: POST /api/Auth/mfa/verify { challengeId, challengeToken, code, method, rememberDevice: true }
    API->>DB: Verify MFA + INSERT UserSession + INSERT TrustedDevice(Selector, SHA256(Validator), ExpiresAt=+30d) + Evict >5th LRU + Stage AuditLog (1 SaveChangesAsync)
    API->>Cache: Set(TrustedDeviceCacheEntry)
    API-->>U: 200 OK + Set-Cookie: __Host-stars_mfa_device={selector}.{validator}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000

    Note over U,DB: Flow B — Subsequent Login on Trusted Browser (Fast MFA Bypass + Rotation)
    U->>API: POST /api/Auth/login { identifier, password } + Cookie: __Host-stars_mfa_device={selector}.{validator}
    API->>API: Verify Lockout Cache + PBKDF2 Password + Account Status + MfaLockedUntil
    API->>Cache: TryGet(selector)
    alt Cache Hit — Revoked / Expired / Different UserId
        Note over API,Cache: < 0.1 ms, 0 DB queries -> Fall back to normal MFA challenge
        API-->>U: 200 OK { requiresMfa: true, ... }
    else Cache Hit (Valid) or Cache Miss (Indexed Lookup IX_TrustedDevices_Selector)
        API->>API: ConstantTimeEquals(SHA256(validator), ValidatorHash) + Check Browser/OS Binding
        alt Valid Trusted Device
            API->>DB: Rotate ValidatorHash + Update LastUsedAt/IpAddress + INSERT UserSession + Stage AuditLog (1 SaveChangesAsync)
            API->>Cache: Update(selector, newValidatorHash)
            Note over API,U: Skips MfaChallenge INSERT, SMTP Email, and /mfa/verify round-trip!
            API-->>U: 200 OK { requiresMfa: false, trustedDeviceUsed: true, accessToken, refreshToken, ... } + Set-Cookie (rotated validator, same absolute ExpiresAt)
        else Validator Mismatch or OS/Browser Anomaly (Possible Theft)
            API->>DB: Revoke TrustedDevice (RevokedReason="TokenMismatch" | "DeviceMismatch") + Stage Security Alert AuditLog (1 SaveChangesAsync)
            API->>Cache: MarkRevoked(selector)
            API-->>U: 200 OK { requiresMfa: true, ... } + Clear-Cookie(__Host-stars_mfa_device)
        end
    end
```

### 3.2 Key Performance Optimizations

| Optimization | Before (Current) | After (Refactored) | Impact |
| :--- | :--- | :--- | :--- |
| **1. Zero-Overhead Path When No Cookie Present** | Standard MFA login flow | Short-circuits immediately if cookie is absent or malformed | **0.00 ms** added latency, **0 extra DB queries** on untrusted logins |
| **2. Cache-First Rejection (`ITrustedDeviceCache`)** | N/A | `IMemoryCache` keyed by `Selector` with `AbsoluteExpiration = ExpiresAt` + `ConcurrentDictionary<Guid, HashSet<string>>` for O(1) user-level invalidation | **`< 0.1 ms`** rejection of revoked, expired, or cross-user cookies with **0 PostgreSQL queries** |
| **3. Full MFA Round-Trip Elimination on Trusted Devices** | `/login` (DB insert) + `/mfa/send-email` (DB update + SMTP) + `/mfa/verify` (DB load + verify + insert) | Single `POST /api/Auth/login` validates device, rotates validator, inserts `UserSession`, and stages `AuditLog` in **1 atomic `SaveChangesAsync()`** | Saves **2 HTTP round-trips**, **100% of SMTP work**, and **1,500–4,000 ms** email wait + user code-entry time |
| **4. O(1) Indexed Lookup (`IX_TrustedDevices_Selector`)** | N/A | Unique B-tree index on 22-char `Selector` + composite index `(UserId, RevokedAt, ExpiresAt)` | **`< 1 ms`** single-row lookup on cache miss; fast device listing & bulk revocation |
| **5. Fast SHA-256 + `FixedTimeEquals` Verification** | N/A | Single SHA-256 hash of 43-char high-entropy validator (~0.01 ms) vs slow KDF | **`< 0.05 ms`** cryptographic verification CPU |

### 3.3 Fullstack Contract Alignment

1. **Backend `TrustedDevice` Entity & Table (`TrustedDevices`):**
   - `Id` (`Guid` PK), `UserId` (`Guid` FK → `Users.Id` CASCADE), `Selector` (`string`, max 64, `UNIQUE`), `ValidatorHash` (`string`, max 128 — `SHA-256` hex), `DeviceName` (`string`, max 120), `DeviceType` (`string`, max 30), `Browser` (`string`, max 60), `OperatingSystem` (`string`, max 60), `IpAddress` (`string?`, max 64), `Location` (`string`, max 160), `CreatedAt` (`DateTime`), `LastUsedAt` (`DateTime`), `ExpiresAt` (`DateTime`), `RevokedAt` (`DateTime?`), `RevokedReason` (`string?`, max 60).
2. **Backend Request/Response DTO Extensions (100% backward compatible):**
   - `MfaVerifyRequestDTO`: add `public bool RememberDevice { get; set; } = false;`
   - `AuthResponseDTO`: add `public bool TrustedDeviceUsed { get; set; } = false;` and `public DateTime? TrustedDeviceExpiresAt { get; set; }` (nullable, omitted when null).
   - New DTOs in `SessionDTOs.cs`: `TrustedDeviceItemDTO` (`Id`, `DeviceName`, `DeviceType`, `Browser`, `OperatingSystem`, `IpAddress`, `Location`, `CreatedAt`, `LastUsedAt`, `ExpiresAt`, `IsCurrentDevice`) and `TrustedDevicesListResponseDTO` (`Devices`, `MaxTrustedDevices`, `TrustDurationDays`).
3. **Backend Cookie Contract (`AuthController`):**
   - `POST /api/Auth/login`: reads trusted device cookie (`__Host-stars_mfa_device` on HTTPS; `stars_mfa_device` fallback on local HTTP) and passes it to `AuthService.LoginAsync(...)`. If a rotated cookie token is returned, writes updated `Set-Cookie`; if a tampered/revoked cookie is flagged for clearing, deletes the cookie.
   - `POST /api/Auth/mfa/verify`: passes `dto.RememberDevice` to `AuthService.VerifyMfaOtpAsync(...)`. When a new trusted device token is issued, sets the `HttpOnly` cookie with `Expires = TrustedDeviceExpiresAt` (never exposes raw token in JSON body — `SEC-06`).
   - New `[Authorize]` Self-Service Endpoints on `AuthController`:
     - `GET /api/Auth/trusted-devices` → lists active non-expired, non-revoked trusted devices for the current user (marking `IsCurrentDevice` by matching the incoming cookie's `Selector`).
     - `DELETE /api/Auth/trusted-devices/{deviceId:guid}` → revokes one trusted device (clears cookie if it is the current device).
     - `POST /api/Auth/trusted-devices/revoke-all` → revokes all trusted devices for the current user and clears the current cookie.
4. **Frontend Alignment (Both Repos):**
   - **Unified Portal (`Capstone-Frontend-Integration`):**
     - `LoginPage.tsx`: add `credentials: 'include'` to `POST /api/Auth/login`; clarify the `/login` checkbox label to **"Remember Employee ID"** so it is distinct from MFA device trust.
     - `LoginConfirmationPage.tsx`: add `credentials: 'include'` to `POST /api/Auth/mfa/verify`; render an unchecked-by-default **"Trust this device for 30 days"** checkbox with helper text (*"Skip verification codes on this browser for 30 days. Don't enable on shared computers."*), sending `rememberDevice` in the verify payload.
   - **STARS Direct Frontend (`STARS/frontend`):**
     - `vercel.json`: add `/api/(.*)` rewrite to STARS Azure backend before the SPA catch-all so auth cookies are first-party on `stars-two-chi.vercel.app`.
     - `login.tsx`: use same-origin `/api/Auth/*` with `withCredentials: true` for `/login` and `/mfa/verify`; render the matching unchecked-by-default **"Trust this device for 30 days"** checkbox on the MFA verification step.
     - `<TrustedDevicesCard />`: mount right alongside `<AuthenticatorSetupCard />` inside Profile → Security on `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, and `OpEmployee_Dashboard.tsx` so all roles can view and revoke trusted devices.

---

## 4. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Points, Feature Branches & Pre-Implementation Baselines
- [x] **Step 1: Create Backup Branches, Feature Branches & Capture Baselines (Both Repos)**
  - **Actions:**
    1. In **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-trusted-device` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-trusted-device` from `origin/main`.
    2. In **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-trusted-device` from `origin/main`.
       - Create & checkout feature branch `feature/mfa-trusted-device` from `origin/main`.
    3. Record pre-implementation test baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm test` (in `Capstone-Frontend-Integration`)
  - **Result (2026-12-07):** Backup branches pushed to `origin` in both repos; `feature/mfa-trusted-device` created from `origin/main` in both. Baselines: backend **1,675 / 1,675** passed, STARS frontend **740 / 740** (77 files) passed, Unified Portal **89 / 89** passed.

---

### Phase 2: Backend Configuration, Schema, Migration & Cache Layer
- [x] **Step 2: Add `TrustedDeviceSettings`, `TrustedDevice` Model, `ITrustedDeviceCache`, Migration, Startup DDL & DTOs**
  - **Branch (STARS):** `step-1-trusted-device-settings-schema-and-cache` (from `feature/mfa-trusted-device`)
  - **Target Files:**
    - `[NEW] backend/Modules/AuthenticationAndCredentials/TrustedDeviceSettings.cs` — Strongly-typed configuration (`section "TrustedDeviceSettings"`) with standards-based clamps:
      - `Enabled = true`
      - `TrustDurationDays = 30` (clamped `1..30` per Auth0/Okta/OWASP)
      - `MaxDevicesPerUser = 5` (clamped `1..20` per OWASP ASVS §3.3)
      - `EnforceDeviceBinding = true` (Browser + OS match)
      - `RotateTokenOnUse = true` (per OWASP / RFC 9700)
    - `[NEW] backend/Models/TrustedDevice.cs` — Entity with `Id`, `UserId`, `User`, `Selector`, `ValidatorHash`, `DeviceName`, `DeviceType`, `Browser`, `OperatingSystem`, `IpAddress`, `Location`, `CreatedAt`, `LastUsedAt`, `ExpiresAt`, `RevokedAt`, `RevokedReason`.
    - `[NEW] backend/Modules/AuthenticationAndCredentials/ITrustedDeviceCache.cs` — `TrustedDeviceCacheEntry` + `ITrustedDeviceCache` + `MemoryTrustedDeviceCache`:
      - `TryGet(string selector, out TrustedDeviceCacheEntry? entry)`
      - `Set(TrustedDeviceCacheEntry entry)` (absolute expiration = `entry.ExpiresAt`, tracks `UserId -> HashSet<string>` selectors for O(1) bulk invalidation)
      - `MarkRevoked(string selector, Guid userId)` (negative-caches revoked selector until expiry so stale cookies never hit PostgreSQL)
      - `InvalidateUser(Guid userId)`
    - `[NEW] backend/Modules/AuthenticationAndCredentials/TrustedDeviceTokenHelper.cs` — Pure, zero-allocation-friendly helper:
      - `GenerateToken()` → `(Selector: 16 CSPRNG bytes Base64Url, Validator: 32 CSPRNG bytes Base64Url, ValidatorHash: SHA-256 hex, CookieValue: "{selector}.{validator}")`
      - `GenerateRotatedValidator(string existingSelector)` → `(Validator, ValidatorHash, CookieValue)`
      - `TryParseCookieValue(string? rawCookie, out string selector, out string validator)` (strict length & Base64Url character validation — rejects malformed cookies in `< 0.01 ms` before cache/DB).
    - `[MODIFY] backend/Data/AppDbContext.cs` — Add `DbSet<TrustedDevice> TrustedDevices`, configure `UNIQUE INDEX IX_TrustedDevices_Selector` and composite `INDEX IX_TrustedDevices_UserId_RevokedAt_ExpiresAt`, FK cascade delete on `UserId`.
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs` — Add idempotent `CREATE TABLE IF NOT EXISTS "TrustedDevices"` + both indexes.
    - `[NEW] backend/Migrations/*_AddTrustedDevices.cs` — Matching EF Core migration + `AppDbContextModelSnapshot.cs` update.
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs` — Add `bool TrustedDeviceUsed` and `DateTime? TrustedDeviceExpiresAt`; add internal `[JsonIgnore]` cookie transfer fields (`IssuedTrustedDeviceCookieValue`, `ClearTrustedDeviceCookie`) so raw tokens are NEVER serialized into JSON responses (`SEC-06`).
    - `[MODIFY] backend/Models/DTOs/SessionDTOs.cs` — Add `bool RememberDevice = false` to `MfaVerifyRequestDTO`; add `TrustedDeviceItemDTO` and `TrustedDevicesListResponseDTO`.
    - `[MODIFY] backend/Program.cs` & `[MODIFY] backend/appsettings.json` — Register `TrustedDeviceSettings` and `AddSingleton<ITrustedDeviceCache, MemoryTrustedDeviceCache>()`; add `"TrustedDeviceSettings"` section to `appsettings.json`.
    - `[NEW] backend/Tests/AuthenticationAndCredentials/TrustedDeviceSettingsAndCacheTests.cs` — Unit tests for settings clamping, split-token generation/entropy/parsing, constant-time hashing, and `MemoryTrustedDeviceCache` hit/expiry/revocation/user-invalidation.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TrustedDeviceSettingsAndCacheTests|FullyQualifiedName~DatabaseStartupDdlTests" --configuration Release` (0 failures).
    - `dotnet ef migrations has-pending-model-changes --project backend/Backend.csproj` (no pending changes).
  - **Result (2026-12-07):** Migration `20261207120000_AddTrustedDevices` (idempotent SQL, same as startup DDL, since DDL runs before `MigrateAsync()`). Targeted tests **71 / 71** passed; no pending model changes; full backend suite **1,742 / 1,742** passed (+67 new).

---

### Phase 3: Backend Trusted Device Issuance, Bypass, Rotation & Security Revocation
- [x] **Step 3: Integrate Trusted Device Lifecycle into `AuthService`, `AuthController` & `UserService`**
  - **Branch (STARS):** `step-2-backend-trusted-device-auth-and-revocation` (from `feature/mfa-trusted-device`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs`:
      - Update `LoginAsync(LoginDTO dto, string? ipAddress = null, string? userAgent = null, string? trustedDeviceToken = null)` (optional default `null` — 100% backward compatible with all existing tests!).
      - Update `VerifyMfaOtpAsync(Guid challengeId, string challengeToken, string otpCode, string? ipAddress = null, string method = MfaMethods.Email, bool rememberDevice = false)`.
      - Add `GetTrustedDevicesAsync(Guid userId, string? currentDeviceToken = null)`, `RevokeTrustedDeviceAsync(Guid userId, Guid deviceId, string? ipAddress = null)`, `RevokeAllTrustedDevicesAsync(Guid userId, string? ipAddress = null)`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Inject optional `IOptions<TrustedDeviceSettings>? trustedDeviceSettings = null` and `ITrustedDeviceCache? trustedDeviceCache = null` (backward-compatible constructor defaults).
      - **`LoginAsync` (after password verification, account checks, and `MfaLockedUntil` check):**
        - If `_trustedDeviceSettings.Enabled && !string.IsNullOrWhiteSpace(trustedDeviceToken)`:
          - Evaluate via `TryValidateAndRotateTrustedDeviceAsync(user, trustedDeviceToken, deviceInfo, ipAddress, location, now)`:
            - Parse `{selector}.{validator}`. If malformed → ignore (0 DB queries).
            - Check `_trustedDeviceCache.TryGet(selector, out var cached)`: if cached and (`cached.IsRevoked` or `cached.ExpiresAt <= now` or `cached.UserId != user.Id`) → reject in `< 0.1 ms` with **0 DB queries** (flag cookie clear only if owned by this user and revoked/expired).
            - Load `TrustedDevice` by `Selector` (`IX_TrustedDevices_Selector`). If missing/revoked/expired/different `UserId` → warm cache if appropriate and fall back to MFA.
            - Verify `ConstantTimeEquals(TokenHasher.HashToken(validator), device.ValidatorHash)`:
              - **Mismatch (possible theft/replay):** revoke device (`RevokedReason = "TokenMismatch"`), update cache `MarkRevoked`, stage `AuditLog` (`Security Alert (authn_trusted_device_mismatch)`), flag `ClearTrustedDeviceCookie = true`, fall back to MFA.
            - Verify contextual binding (`Browser` + `OperatingSystem` match when `EnforceDeviceBinding == true`):
              - **Mismatch:** revoke device (`RevokedReason = "DeviceMismatch"`), update cache `MarkRevoked`, stage `AuditLog` (`Security Alert (authn_trusted_device_context_mismatch)`), flag `ClearTrustedDeviceCookie = true`, fall back to MFA.
            - **Valid:** rotate validator (`GenerateRotatedValidator`), update `ValidatorHash`, `LastUsedAt = now`, `IpAddress`, `Location`; create `UserSession` + JWT + RefreshToken; stage `AuditLog` (`"User {fullName} logged in from {deviceName} (trusted device — MFA bypassed)"`); **1 atomic `SaveChangesAsync()`**; update cache; return `AuthResponseDTO` with `RequiresMfa = false`, `TrustedDeviceUsed = true`, `TrustedDeviceExpiresAt = device.ExpiresAt`, and `[JsonIgnore] IssuedTrustedDeviceCookieValue`.
      - **`VerifyMfaOtpAsync` (after MFA code succeeds):**
        - If `_trustedDeviceSettings.Enabled && rememberDevice`:
          - Generate fresh split token (`Selector`, `Validator`, `ValidatorHash`).
          - Enforce `EffectiveMaxDevicesPerUser` (default 5): if active count >= cap, revoke oldest least-recently-used device(s) (`RevokedReason = "DeviceLimitEvicted"`) and `MarkRevoked` in cache.
          - Insert `TrustedDevice` with `ExpiresAt = now.AddDays(_trustedDeviceSettings.EffectiveTrustDurationDays)` and stage `AuditLog` (`"Trusted device added: {deviceName} (valid for 30 days)"`) inside the **same `SaveChangesAsync()`** as `UserSession` creation.
          - Populate `_trustedDeviceCache` and attach `[JsonIgnore] IssuedTrustedDeviceCookieValue` + `TrustedDeviceExpiresAt` to `AuthResponseDTO`.
      - **Mandatory Revocation Hooks:**
        - Extend `RevokeAllSessionsAndPendingChallengesAsync` (called by `ChangePasswordAsync`, `ResetPasswordAsync`, `CompleteOnboardingAsync`, full `LogoutAsync`) with optional `bool revokeTrustedDevices = true` (set `false` ONLY for normal logout, `true` for password change/reset/onboarding!) to revoke all active `TrustedDevices` and invalidate `_trustedDeviceCache`.
        - In `DisableTotpAsync` and `AdminResetUserTotpAsync`: revoke all active `TrustedDevices` (`RevokedReason = "MfaMethodChanged"` / `"AdminTotpReset"`) and invalidate `_trustedDeviceCache`.
      - **Self-Service Trusted Device Management:**
        - `GetTrustedDevicesAsync`, `RevokeTrustedDeviceAsync`, `RevokeAllTrustedDevicesAsync` (each updates DB, updates `_trustedDeviceCache`, and logs `AuditLog`).
    - `[MODIFY] backend/Modules/UserAccountManagement/UserService.cs`:
      - Inject optional `ITrustedDeviceCache? trustedDeviceCache = null`.
      - In `RevokeUserSessionsAndPendingChallengesAsync` (called by `DeactivateAsync` and `ArchiveAsync`): revoke all active `TrustedDevices` (`RevokedReason = "AccountDeactivated"`) and invalidate `_trustedDeviceCache`.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Add small private cookie helpers: `ReadTrustedDeviceCookie()`, `SetTrustedDeviceCookie(string value, DateTime expiresAtUtc)`, `ClearTrustedDeviceCookie()` enforcing `__Host-stars_mfa_device` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`) on HTTPS and `stars_mfa_device` on local HTTP dev (with `SameSite=None; Secure` only if HTTPS cross-origin).
      - Wire cookie read/write/clear into `POST /api/Auth/login` and `POST /api/Auth/mfa/verify`.
      - Add `[Authorize]` endpoints:
        - `GET /api/Auth/trusted-devices`
        - `DELETE /api/Auth/trusted-devices/{deviceId:guid}`
        - `POST /api/Auth/trusted-devices/revoke-all`
    - `[NEW] backend/Tests/AuthenticationAndCredentials/TrustedDeviceAuthTests.cs` — Comprehensive backend tests covering `EC-01` through `EC-16`.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TrustedDevice|FullyQualifiedName~Mfa|FullyQualifiedName~AccountLockout" --configuration Release` (0 failures).
  - **Result (2026-12-07):** Targeted tests **262 / 262** passed; full backend suite **1,791 / 1,791** passed (+49 new in `TrustedDeviceAuthTests.cs`, EC-01 – EC-17 plus controller cookie contract and SEC-06/SEC-18 checks); no pending model changes. Implementation notes:
    - Shared bulk revocation lives in `[NEW] backend/Modules/AuthenticationAndCredentials/TrustedDeviceRevocation.cs` (used by `AuthService` and `UserService`); revoked selectors are negative-cached with `MarkRevoked` (fail closed) instead of a plain `InvalidateUser`.
    - `RevokeAllSessionsAndPendingChallengesAsync` takes an optional `trustedDeviceRevokedReason` (`PasswordReset` / `PasswordChanged`; onboarding uses `PasswordChanged`) instead of a bool, so the stored `RevokedReason` is exact; full logout passes none and keeps device trust.
    - `TrustedDevice.ValidatorHash` is an EF concurrency token (snapshot updated, no schema change): two simultaneous sign-ins with one cookie cannot both rotate it, and the loser gets a retryable error instead of a false theft revocation.
    - `RevokeTrustedDeviceAsync` takes the current cookie and returns `Data = true` when the revoked device is the calling browser, so the controller clears the cookie only then.
    - Cookies always use `SameSite=Lax` (both frontends use same-origin proxies; a cross-origin request simply falls back to MFA). HTTPS is detected via `Request.IsHttps` or `X-Forwarded-Proto: https` (Azure/Vercel TLS termination).
    - Existing Moq setups of `LoginAsync` / `VerifyMfaOtpAsync` gained the new trailing argument (expression trees cannot omit optional parameters).

---

### Phase 4: STARS Frontend Alignment (First-Party Proxy, Direct Login Opt-In & `<TrustedDevicesCard />`)
- [x] **Step 4: Update STARS `vercel.json` & Direct `login.tsx` for Trusted Device Cookie + Opt-In Checkbox**
  - **Branch (STARS):** `step-3-stars-frontend-trusted-device-login` (from `feature/mfa-trusted-device`)
  - **Target Files:**
    - `[MODIFY] frontend/vercel.json` — Add same-origin API rewrite `{ "source": "/api/(.*)", "destination": "https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net/api/$1" }` before the SPA catch-all so `__Host-stars_mfa_device` is a first-party cookie in production.
    - `[NEW] frontend/src/utils/authCookieConfig.ts` — Tiny helper returning `{ withCredentials: true, baseURL: ... }` so `/api/Auth/*` cookie-bearing requests use same-origin proxy on Vercel/localhost while preserving existing `api` behavior and tests.
    - `[MODIFY] frontend/src/Pages/login_page/login.tsx` & `login.css`:
      - Send `withCredentials: true` on `POST /api/Auth/login` and `POST /api/Auth/mfa/verify`.
      - Add `rememberDevice` boolean state (default `false`, reset on cancel/new challenge).
      - Render an accessible opt-in checkbox on the MFA verification step (`totp` and `email` input views): **"Trust this device for 30 days"** with concise helper text (*"Skip verification codes on this browser for 30 days. Don't check on shared computers."*).
      - Include `rememberDevice` in the `POST /api/Auth/mfa/verify` payload.
    - `[MODIFY] frontend/src/test/ConcurrentSessionHandling.test.tsx` — Add tests verifying `rememberDevice` defaults to `false`, passes `rememberDevice: true` when checked, and passes `withCredentials: true`.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures).
  - **Result (2026-12-07):** Full STARS frontend suite **742 / 742** passed (+2 new in `ConcurrentSessionHandling.test.tsx`); `npm run build` clean. Implementation notes:
    - `authCookieConfig` is `{ baseURL: '', withCredentials: true }`: the empty `baseURL` overrides the global Azure `axios.defaults.baseURL` so cookie-bearing `/api/Auth/login` and `/api/Auth/mfa/verify` calls go same-origin (Vercel rewrite in production, Vite proxy in dev). All other API calls are unchanged.
    - The helper text sits outside the checkbox `<label>` and is linked with `aria-describedby`, so the `Verification Code` label query stays unambiguous.
    - `rememberDevice` resets on cancel, terminal MFA errors and successful verify. Existing verify assertions gained `rememberDevice: false` and the cookie config.

- [x] **Step 5: Create Reusable `<TrustedDevicesCard />` & Mount in Profile Security Settings**
  - **Branch (STARS):** `step-4-stars-frontend-trusted-devices-card` (from `feature/mfa-trusted-device`)
  - **Target Files:**
    - `[NEW] frontend/src/components/TrustedDevicesCard/TrustedDevicesCard.tsx` & `TrustedDevicesCard.css` — Clean Speedex OneUI component mirroring `<AuthenticatorSetupCard />`:
      - Fetches `GET /api/Auth/trusted-devices` (with `withCredentials: true`).
      - Displays count badge (e.g., `2 / 5 trusted devices`) and clean list of active trusted devices: device icon (Desktop/Mobile/Tablet), `DeviceName`, `Location`, `Last Used`, `Expires On`, and a `"This device"` pill when `isCurrentDevice === true`.
      - Individual **Remove** button (`DELETE /api/Auth/trusted-devices/{id}`) and **Revoke All Trusted Devices** button (`POST /api/Auth/trusted-devices/revoke-all`) with `<ConfirmationModal />` and toast feedback.
      - Empty state copy explaining how to trust a browser during sign-in verification.
    - `[MODIFY] frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` — Mount `<TrustedDevicesCard />` directly below `<AuthenticatorSetupCard />` in Profile → Security.
    - `[MODIFY] frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` — Mount `<TrustedDevicesCard />` directly below `<AuthenticatorSetupCard />` in Profile → Security Settings.
    - `[MODIFY] frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx` — Mount `<TrustedDevicesCard />` directly below `<AuthenticatorSetupCard />` in Profile → Account & Security.
    - `[NEW] frontend/src/test/TrustedDevicesCard.test.tsx` — Vitest unit tests covering device list render, "This device" badge, single device revoke, revoke-all confirmation, and empty/error states.
  - **Verification:**
    - `npm --prefix frontend test` (0 failures).
    - `npm --prefix frontend run build` (0 TypeScript/Vite errors).
  - **Result (2026-12-07):** Full STARS frontend suite **748 / 748** passed (78 files, +6 new in `TrustedDevicesCard.test.tsx`); `npm run build` clean. Implementation notes:
    - Card uses `useToast` (no-op outside a provider) for success/error feedback and `ConfirmationModal` for both single remove and revoke-all; all three endpoints use `authCookieConfig` so the server can flag the current browser.
    - Mounted directly after `<AuthenticatorSetupCard />` in all three dashboards.

---

### Phase 5: Capstone-Frontend-Integration Alignment (Unified Portal `/login` & `/login/confirm`)
- [x] **Step 6: Align Unified Portal (`LoginPage.tsx`, `LoginConfirmationPage.tsx`, `mfaAuthFlow.ts`) & Tests**
  - **Branch (Capstone-Frontend-Integration):** `step-6-portal-trusted-device-remember-me` (from `feature/mfa-trusted-device`)
  - **Target Files:**
    - `[MODIFY] src/pages/LoginPage.tsx`:
      - Add `credentials: 'include'` to `fetch(\`${candidate}/api/Auth/login\`, ...)` so the browser automatically sends the `HttpOnly` `__Host-stars_mfa_device` cookie over the same-origin `/api/stars` proxy (and receives rotated/cleared cookies).
      - Update the existing `/login` checkbox label from `"Remember me"` to `"Remember Employee ID"` so users clearly distinguish pre-filling their Employee ID from trusting the browser for 30-day MFA bypass.
    - `[MODIFY] src/pages/LoginConfirmationPage.tsx` & `LoginConfirmationPage.css`:
      - Add `credentials: 'include'` to `postMfa(...)` (`fetch(\`${challenge.mfaBaseUrl}/api/Auth/mfa/${path}\`, ...)`).
      - Add `rememberDevice` boolean state (**unchecked by default**).
      - Render a styled Speedex checkbox directly above the Verify button (visible in both `totp` and `email` verification modes):
        - Label: **"Trust this device for 30 days"**
        - Helper note: *"Skip verification codes on this browser for 30 days. Do not enable on shared computers."*
      - Include `rememberDevice` in `postMfa('verify', { code, method: mode, rememberDevice })`.
    - `[MODIFY] tests/auth-routing-and-proxy.test.mjs` — Add tests verifying `credentials: 'include'` on `/api/Auth/login` and `/api/Auth/mfa/verify`, `rememberDevice` opt-in payload (default `false`), `"Remember Employee ID"` label clarity, and untouched DMS/FOMS fallback login paths.
  - **Verification:**
    - `npm test` (0 failures).
    - `npm run build` (0 TypeScript/Vite errors).
  - **Result (2026-12-07):** Unified Portal suite **92 / 92** passed (+3 new in `auth-routing-and-proxy.test.mjs`; two existing assertions updated for the new `rememberDevice` verify payload); `npm run build` clean. Implementation notes:
    - `credentials: 'include'` added only to the STARS `/api/Auth/login`, `/api/Auth/mfa/verify`, `/resend`, `/send-email` calls (shared `postMfa`); DMS/FOMS fallback fetches untouched (asserted by test). The `/mfa/cancel` beacon is unchanged.
    - `rememberDevice` defaults to `false`; the trust checkbox and helper text (linked via `aria-describedby`) render above Verify in both TOTP and email modes. `/login` checkbox relabelled **Remember Employee ID**.

---

### Phase 6: Full Regression, Edge-Case Verification, Security Audit & Performance Benchmarks
- [x] **Step 7: Run Full Regression Suites, Edge-Case Matrix, Security Audit & Performance Benchmarks**
  - **Branch (STARS):** `step-7-regression-security-and-perf-verification` (from `feature/mfa-trusted-device`)
  - **Branch (Capstone-Frontend-Integration):** `step-8-portal-regression-verification` (from `feature/mfa-trusted-device`)
  - **Actions:**
    1. **Backend Regression & Release Build:**
       - `dotnet build backend/Backend.csproj --configuration Release` (0 errors).
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures — verifying MFA TOTP/Email OTP, Incremental Login Lockout, Multi-Session, and Trusted Devices).
    2. **STARS Frontend Regression & Build:**
       - `npm --prefix frontend test` (100% pass, 0 failures).
       - `npm --prefix frontend run build` (0 errors).
    3. **Unified Portal (`Capstone-Frontend-Integration`) Regression & Build:**
       - `npm test` (100% pass, 0 failures).
       - `npm run build` (0 errors).
    4. **Performance Benchmarks (`[NEW] backend/Tests/AuthenticationAndCredentials/TrustedDevicePerformanceTests.cs`):**
       - Verify `TrustedDeviceTokenHelper.GenerateToken` + `TryParseCookieValue` + `TokenHasher.HashToken` + `FixedTimeEquals` p50 latency is **`< 0.5 ms`** over 1,000 iterations.
       - Verify cache-first rejection (`ITrustedDeviceCache`) of revoked, expired, and cross-user cookies executes in **`< 0.5 ms`** with **0 PostgreSQL queries** (disposed `DbContext` proof).
       - Verify login without a trusted-device cookie incurs **0 extra DB queries** and **0 cache lookups**.
    5. **Security Verification:**
       - Verify zero raw trusted-device tokens or `ValidatorHash` values appear in `AuditLog` entries, logs (`SEC-18`), or JSON HTTP response bodies (`SEC-06`).
       - Verify `Set-Cookie` headers strictly enforce `HttpOnly`, `Secure` (HTTPS), `SameSite=Lax`, `Path=/`, and `__Host-` prefix on HTTPS.
  - **Result (2026-12-07):** All green. Backend Release build 0 errors; backend suite **1,799 / 1,799** passed (+8 in `TrustedDevicePerformanceTests.cs`); STARS frontend **748 / 748** (78 files) and `npm run build` clean; Unified Portal **92 / 92** and `npm run build` clean. Implementation notes:
    - Benchmarks (1,000 iterations): token generate + parse + hash + `FixedTimeEquals` p50 **6.7 µs** (p99 18.5 µs); cache-first rejection of revoked / expired / cross-user cookies p50 **2.6 µs** with the `DbContext` disposed (any query would throw); no-cookie evaluation mean **1.7 µs** against a strict-mock cache (0 lookups) and a disposed `DbContext` (0 queries). All far under the 0.5 ms budget.
    - The cache-first path is measured by invoking the private `AuthService.EvaluateTrustedDeviceAsync` through reflection, because the surrounding `LoginAsync` must load the user and verify the password before any cookie is considered.
    - Security verification is covered by the existing `TrustedDeviceAuthTests.cs`: `RawTokens_AndHashes_NeverReachJsonOrAuditLogs` (SEC-06 / SEC-18) and the controller tests asserting `__Host-` prefix, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`, and the plain-HTTP development cookie. No production code changed in this step.
    - Capstone-Frontend-Integration needed no changes, so no `step-8-*` branch or commit was created there; its regression run was clean on `feature/mfa-trusted-device`.

---

### Phase 7: Plan Archival, Comprehensive Report & Pull Requests (`gh`)
- [x] **Step 8: Archive Plan, Generate Report & Open PRs to `origin/main`**
  - **Actions:**
    1. Confirm every checklist item above is `[x]` and all regression, edge-case, security, and performance tests passed.
    2. Move/archive this completed plan to `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_REMEMBER_ME_PLAN.md`.
    3. Write comprehensive report to `docs/reports/MFA_TRUSTED_DEVICE_REMEMBER_ME_REPORT.md` detailing all created/modified files across both **STARS** and **Capstone-Frontend-Integration**, standards references, regression test results, edge-case verification results, and performance benchmark results.
    4. Push feature branches (`feature/mfa-trusted-device`) in both repos (confirm backup branches `backup/main-before-mfa-trusted-device` exist on `origin`).
    5. Open PRs to `origin/main` in both repos via `gh pr create` (**strictly zero AI attribution** in commits, PR titles, or PR bodies).
  - **Result (2026-12-07):** Plan archived to `docs/archived_implementation_plans/`; report written to `docs/reports/MFA_TRUSTED_DEVICE_REMEMBER_ME_REPORT.md`; feature branches pushed and PRs opened to `main` in both repos (backup branches already on `origin`).

---

## 5. Edge-Case Verification Matrix (Mandatory Test Coverage)

| # | Edge Case | Expected Behavior |
| :-: | :--- | :--- |
| **EC-01** | **Opt-In Default (`rememberDevice: false`)** | Completing MFA without checking "Trust this device" issues **no** `TrustedDevice` row and sets **no** device cookie; next login still requires MFA. |
| **EC-02** | **Valid Trusted Device Login + Validator Rotation** | After MFA with `rememberDevice: true`, next login with valid password + cookie skips MFA (`requiresMfa: false`, `trustedDeviceUsed: true`), issues `UserSession` + JWT, rotates `ValidatorHash`, preserves original absolute `ExpiresAt`, and returns a refreshed `Set-Cookie`. |
| **EC-03** | **Old Rotated Validator Replay (Theft Detection)** | Replaying the pre-rotation cookie value on a subsequent login triggers `ValidatorHash` mismatch → immediately revokes the `TrustedDevice` (`RevokedReason = "TokenMismatch"`), clears the cookie, logs a `Security Alert`, and forces full MFA. |
| **EC-04** | **Absolute 30-Day Expiration (Non-Sliding)** | A trusted device used daily still expires strictly at `CreatedAt + 30 days`; login after `ExpiresAt` falls back to MFA, clears the cookie, and does not extend expiry. |
| **EC-05** | **Shared Browser — Different User Signs In** | User A trusts Browser X; User B logs into Browser X carrying User A's cookie → cookie is **silently ignored** for User B (User B must complete MFA), and **User A's trusted device is NOT revoked**. |
| **EC-06** | **Contextual Device Binding Mismatch (Cookie Copied to Another OS/Browser)** | Presenting User A's valid cookie from a different OS or browser family (e.g., Windows Chrome → Linux Firefox) fails binding check → revokes device (`RevokedReason = "DeviceMismatch"`), clears cookie, logs security alert, and requires MFA. |
| **EC-07** | **Wrong Password on Trusted Browser** | Trusted device cookie NEVER bypasses password verification; wrong password increments `FailedLoginAttempts` and triggers Progressive Login Lockout (`5` attempts → `15m / 30m / 60m`) normally. |
| **EC-08** | **Active Login Lockout (`AUTH_LOCKED_OUT`) or MFA Lockout (`MfaLockedUntil`)** | Trusted device cookie NEVER bypasses an active temporary login lockout (`429 AUTH_LOCKED_OUT`) or active MFA lockout (`429 MFA_LOCKED`). |
| **EC-09** | **Normal Single-Session Logout & 15-Min Inactivity Timeout** | Signing out or timing out after 15 minutes revokes the `UserSession`, but **preserves** the `TrustedDevice` so the next password sign-in still skips MFA for the remaining 30-day window. |
| **EC-10** | **Password Change (`ChangePasswordAsync`)** | Immediately revokes all active `TrustedDevices` (`RevokedReason = "PasswordChanged"`) and invalidates `ITrustedDeviceCache`; next login requires full MFA. |
| **EC-11** | **Self-Service Password Reset (`ResetPasswordAsync`)** | Immediately revokes all active `TrustedDevices` (`RevokedReason = "PasswordReset"`) and invalidates `ITrustedDeviceCache`; next login requires full MFA. |
| **EC-12** | **Account Deactivation / Archiving (`UserService`)** | Immediately revokes all active `TrustedDevices` (`RevokedReason = "AccountDeactivated"`) and invalidates `ITrustedDeviceCache`. |
| **EC-13** | **TOTP Disabled or Manager Admin TOTP Reset** | Immediately revokes all active `TrustedDevices` (`RevokedReason = "MfaMethodChanged"` / `"AdminTotpReset"`) and invalidates `ITrustedDeviceCache`. |
| **EC-14** | **5-Device Cap (LRU Eviction)** | Trusting a 6th device automatically revokes the oldest least-recently-used device (`RevokedReason = "DeviceLimitEvicted"`) in the same atomic save, keeping active count ≤ 5. |
| **EC-15** | **Self-Service Revoke One & Revoke All (`<TrustedDevicesCard />`)** | Revoking one device invalidates only that device (clearing cookie if `isCurrentDevice`); Revoke All revokes all devices for the user and clears the current cookie. |
| **EC-16** | **Malformed / Tampered / Missing Cookie** | Missing or syntactically invalid cookie is rejected before cache/DB lookup with **0 DB queries** and falls back cleanly to MFA. |
| **EC-17** | **Cache-First 0-DB Rejection** | A revoked or expired selector cached in `ITrustedDeviceCache` is rejected in `< 0.5 ms` with **0 PostgreSQL queries** (verified with disposed `DbContext`). |
| **EC-18** | **Legacy DMS-Only / FOMS-Only Accounts Untouched** | Non-STARS accounts in `Capstone-Frontend-Integration` keep their existing login fallback paths unaffected. |
