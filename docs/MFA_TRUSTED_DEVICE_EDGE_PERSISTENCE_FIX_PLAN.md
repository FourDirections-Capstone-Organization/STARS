# Implementation Plan: MFA Trusted Device Persistence & Edge Reliability Refactoring

**Status:** PLANNED (awaiting user approval — do not code yet)  
**Problem Statement:** On **Microsoft Edge** (and potentially other Chromium browsers), even when **"Trust this device for 30 days"** is enabled on the browser/tab, signing out and signing back in intermittently forgets, expires, or revokes the trusted device and forces the MFA method selection screen (**Authenticator App** vs **Email Verification Code**). On **Firefox / Zen**, the trusted device persists reliably unless cookies are explicitly cleared.  
**Target Architecture:** Rotation Grace Window (`PreviousValidatorHash` + `PreviousValidatorExpiresAt`, 60s same-device window) + Client-Hints-Aware Device Binding (`Sec-CH-UA` / `Sec-CH-UA-Platform` + `User-Agent`) + Strict `Cache-Control: no-store, private` / `Vary: Cookie` Auth Headers + Same-Origin Proxy Retry & Protection in Unified Portal + Same-Browser Row Deduplication + Zero-Token-Leak Diagnostics (`SEC-18`) + Aligned `<TrustedDevicesCard />` UX  
**Scope:** Fullstack across **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `frontend/vite.config.ts`, `docs/**`) and **Capstone-Frontend-Integration** (`src/pages/LoginPage.tsx`, `src/pages/LoginConfirmationPage.tsx`, `src/utils/mfaAuthFlow.ts`, `vite.config.ts`, `tests/**`)

---

### Repository & Branch Mapping

> [!IMPORTANT]
> **Base Branch Pre-Step (Confirmed by User):** At plan authoring time, `feature/mfa-trusted-device` is ahead of `origin/main`. In **Step 1**, verify there are no merge conflicts or failing checks and merge `feature/mfa-trusted-device` into `origin/main` first in both repositories (pushing `origin/main`), then create both `backup/main-before-mfa-trusted-device-edge-fix` and `feature/mfa-trusted-device-edge-fix` directly from the updated `origin/main`.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-mfa-trusted-device-edge-fix` | `feature/mfa-trusted-device-edge-fix` | `step-1-*`, `step-2-*`, `step-3-*`, `step-5-*` |
| **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`) | `origin/main` | `backup/main-before-mfa-trusted-device-edge-fix` | `feature/mfa-trusted-device-edge-fix` | `step-4-*`, `step-6-*` |

---

## 1. Root Cause Analysis (Why Microsoft Edge Forgets / Weirdly Revokes Trusted Devices)

A fullstack audit of `AuthService.cs`, `AuthController.cs`, `DeviceInfoParser.cs`, `ITrustedDeviceCache.cs`, `STARS/frontend`, and `Capstone-Frontend-Integration` identified **6 concrete, interacting defects** that explain why Microsoft Edge intermittently loses or revokes 30-day device trust while Firefox/Zen does not:

### RC-1 (CRITICAL): Zero-Grace Single-Use Token Rotation Causes Permanent Self-Revocation (`TokenMismatch`)
- **Where:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`EvaluateTrustedDeviceAsync` L2477–L2483, `CompleteTrustedDeviceLoginAsync` L2530–L2580).
- **What Happens:** Every trusted-device login immediately overwrites `TrustedDevice.ValidatorHash` (`V1 → V2`) in PostgreSQL and sends `Set-Cookie: __Host-stars_mfa_device={S}.{V2}` with **zero grace window** for `V1`.
- **Why Edge Hits This:** If two tabs submit login near-simultaneously, a user double-submits, Edge aborts/retries an in-flight fetch (e.g., `AbortController` in `LoginPage.tsx` L226–L230), Vercel drops the response after DB commit, or Edge suspends/navigates (`window.location.href` redirect to subsystem) before the rotated `Set-Cookie` commits, the browser still sends `V1` on the next sign-in.
- **Result:** `ValidatorMatches(V1, H(V2))` fails → `RevokeCompromisedTrustedDevice(..., TokenMismatch)` **permanently revokes the 30-day device**, negative-caches the selector in `ITrustedDeviceCache`, deletes the cookie (`ClearTrustedDeviceCookie = true`), and forces the MFA method chooser.

### RC-2 (CRITICAL): Silent Cross-Origin Failover in Unified Portal Drops the First-Party Cookie
- **Where:** `Capstone-Frontend-Integration/src/utils/loadBalancer.ts` (L70–L77) & `Capstone-Frontend-Integration/src/pages/LoginPage.tsx` (L244–L344).
- **What Happens:** `getBackendCandidates('stars')` returns `['/api/stars', 'https://stars-h8bgfbhghzbdc9fd.southeastasia-01.azurewebsites.net']`. On any transient Vercel rewrite error (502/503/504 during Azure cold start, timeout, or non-JSON gateway page), `LoginPage.tsx` silently falls over to the direct Azure URL.
- **Why Edge Hits This:**
  1. The direct Azure request is **cross-site** (`speedex-system.vercel.app` → `azurewebsites.net`). Because `__Host-stars_mfa_device` is `SameSite=Lax` and host-locked to `speedex-system.vercel.app`, Edge **does not send it** → backend forces MFA selection.
  2. `mfaBaseUrl` is then locked to `azurewebsites.net`. When the user re-checks **"Trust this device for 30 days"**, `Set-Cookie` comes from a third-party origin, which **Microsoft Edge Tracking Prevention (Balanced/Strict by default)** blocks/isolates and `/api/stars` will never send on future logins.

### RC-3 (HIGH): Missing `Cache-Control: no-store, private` & `Vary: Cookie` on Auth Responses Through Vercel Proxy
- **Where:** `backend/Controllers/AuthController.cs` (`Login` L26–L40, `VerifyMfa` L42–L56, `GetTrustedDevices` / `Revoke*` L388–L430).
- **What Happens:** Unlike `BeginTotpSetup` (L130), `Login` and `VerifyMfa` return `Set-Cookie: __Host-stars_mfa_device=...` without `Cache-Control: no-store, private`, `Pragma: no-cache`, or `Vary: Cookie`.
- **Impact:** Responses carrying `Set-Cookie` through Vercel's edge rewrite layer (`vercel.json`) and Chromium/Edge's HTTP cache/network stack must explicitly opt out of caching/sharing so `Set-Cookie` is never stripped or mishandled.

### RC-4 (HIGH): Brittle Legacy `User-Agent`-Only Device Binding (`DeviceMismatch` False Revocation in Edge)
- **Where:** `backend/Modules/AuthenticationAndCredentials/DeviceInfoParser.cs` (L14–L102) & `AuthService.cs` (`MatchesDeviceBinding` L2486–L2501).
- **What Happens:** `DeviceInfoParser` only inspects the legacy `User-Agent` header (`Edg/`, `EdgA/`, `EdgiOS/`). Microsoft Edge (Chromium) applies User-Agent Reduction, dynamic site-compatibility UA overrides, and mode toggles where `Edg/` can be omitted (falling back to `Chrome/...`), while **Firefox/Zen** keep a static `Firefox/` UA and do not send Client Hints.
- **Result:** If a trusted device was recorded as `Edge on Windows` and a later request parses as `Chrome on Windows` (or `Unknown Browser`), `MatchesDeviceBinding` returns `false` → **permanently revokes the device (`DeviceMismatch`)** and deletes the cookie.

### RC-5 (MEDIUM): Duplicate Device Rows, 5-Device Cap Self-Eviction & Dual-Origin Host Split
- **Where:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`AddTrustedDeviceAsync` L2589–L2639) & `STARS/frontend/src/components/TrustedDevicesCard/TrustedDevicesCard.tsx`.
- **What Happens:**
  1. Re-trusting the same browser always inserts a new `TrustedDevice` row instead of updating/replacing the existing active row when the browser already presents a selector belonging to the same user, accelerating LRU eviction (`DeviceLimitEvicted`) of active devices at the 5-device cap.
  2. `speedex-system.vercel.app` (Portal) and `stars-two-chi.vercel.app` (STARS Direct) are separate `*.vercel.app` public-suffix origins. `__Host-stars_mfa_device` is host-locked to whichever origin issued it, so opening `<TrustedDevicesCard />` on STARS Direct after signing in via Portal does not show `"This device"` without any explanation.

### RC-6 (MEDIUM): Dev Proxy HTTPS/HTTP Cookie Mismatch & Zero Diagnostic Observability
- **Where:** `STARS/frontend/vite.config.ts`, `Capstone-Frontend-Integration/vite.config.ts`, `AuthService.cs`.
- **What Happens:**
  1. `STARS/frontend/vite.config.ts` runs `https: true` proxying to `http://localhost:5100` without `xfwd: true`, so backend sees plain HTTP and issues `stars_mfa_device` without `Secure`.
  2. `Capstone-Frontend-Integration/vite.config.ts` runs plain HTTP (`http://localhost:4173`) proxying to HTTPS Azure without `cookieDomainRewrite: ''`, causing Edge to mishandle `__Host-` / `Secure` cookies during local testing.
  3. `EvaluateTrustedDeviceAsync` emits no structured non-sensitive diagnostic reason when falling back to MFA, making browser-specific regressions invisible in server logs.

---

## 2. Standards & Credible Source Justification for Every Finding & Fix

Every defect diagnosis, grace-window bound, HTTP caching header, Client-Hints rule, proxy retry policy, and diagnostic control in this plan is grounded in authoritative IETF, OWASP, NIST, Microsoft Edge, Auth0, and Public Suffix List specifications — **zero invented or ad-hoc values**.

| Finding / Parameter | Concrete STARS Fix / Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-1: Rotation Grace Window (Leeway / Reuse Interval)** | `RotationGraceWindowSeconds = 60` default (configurable, clamped **`0..300s`**); stores **only the immediately preceding (`PreviousValidatorHash`)** hash with `PreviousValidatorExpiresAt`, valid **only** when `Browser + OS` binding matches. Any 3rd-generation, forged, or post-window replay immediately revokes (`TokenMismatch`). | **Auth0 Refresh Token Rotation (Reuse Interval / Leeway)** explicitly defines a short leeway window (e.g., 3–60s) accepting the second-to-last rotated token to prevent false-positive theft revocation during network dropouts, aborted responses, or concurrent SPA/multi-tab requests. **IETF RFC 9700 §4.14.2** requires rotation with reuse detection so theft outside the grace window is still neutralized immediately. | [Auth0 Refresh Token Rotation](https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation) · [Auth0 Configure Rotation & Reuse Interval](https://auth0.com/docs/secure/tokens/refresh-tokens/configure-refresh-token-rotation) · [IETF RFC 9700 §4.14.2](https://datatracker.ietf.org/doc/html/rfc9700) |
| **RC-2: Same-Origin First-Party Proxy Retry vs Cross-Origin Failover** | Retry same-origin `/api/stars` **once (400 ms backoff)** on transient `502`/`503`/`504` or network errors before falling back to direct `*.azurewebsites.net`. Never silently pretend a cross-site `Set-Cookie` was stored if fallback occurs. | **Microsoft Edge Tracking Prevention** (default **Balanced** mode) restricts cross-site storage/cookies on unvisited third-party origins (`*.azurewebsites.net`). **IETF RFC 6265bis §4.1.3.2 (`__Host-`)** & **`SameSite=Lax`** lock the cookie to the exact issuing host and withhold it on cross-site `fetch()` calls — so keeping auth on the same-origin proxy is mandatory for Edge persistence. | [Microsoft Edge Tracking Prevention](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/tracking-prevention) · [IETF RFC 6265bis §4.1.3.2](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) |
| **RC-3: Auth Response Cache-Control & Vary Headers** | Emit `Cache-Control: no-store, private`, `Pragma: no-cache`, and `Vary: Cookie` on `/api/Auth/login`, `/api/Auth/mfa/verify`, and `/api/Auth/trusted-devices*`. | **IETF RFC 9111 §5.2.2.5 (`no-store`) & §5.2.2.7 (`private`)** explicitly warn that *"`Set-Cookie` does not inhibit caching"* and require `Cache-Control: no-store` on credential/cookie-issuing responses traversing shared proxies (Vercel Edge) and browser caches. **OWASP Session Management Cheat Sheet** mandates `no-store` on auth responses. | [IETF RFC 9111 (HTTP Caching)](https://datatracker.ietf.org/doc/html/rfc9111) · [MDN Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Cache-Control) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **RC-4: User-Agent Client Hints (`Sec-CH-UA` & `Sec-CH-UA-Platform`)** | Parse low-entropy **`Sec-CH-UA`** (`"Microsoft Edge"`, `"Opera"`, `"Google Chrome"`) and **`Sec-CH-UA-Platform`** first, falling back to legacy `User-Agent` (including `Edg/`, `EdgA/`, `EdgiOS/`, `Edge/`). Keep strict cross-OS and cross-browser-engine revocation (`EC-06`). | **Microsoft Edge User-Agent Guidance** recommends **User-Agent Client Hints** (`Sec-CH-UA`, `Sec-CH-UA-Platform`, sent automatically over HTTPS) over brittle legacy `User-Agent` parsing under Chromium UA reduction and site-compat overrides. **NIST SP 800-63B-4** & **OWASP MFA Cheat Sheet** require contextual device binding that detects exfiltration without breaking legitimate browsers. | [Microsoft Edge User-Agent Guidance](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance) · [MDN Sec-CH-UA](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Sec-CH-UA) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) · [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **RC-5: Same-Browser Row Deduplication & Public-Suffix Origin Clarity** | Refresh/rotate an existing active `TrustedDevice` row in-place when `VerifyMfaOtpAsync` receives an existing selector for the same `UserId` (keeping the 5-device cap intact). Show an explicit origin-scope helper note in `<TrustedDevicesCard />` when no row matches the current origin. | **OWASP ASVS v4.0.3 §3.3** mandates bounding persistent credentials per account (5 devices); deduplicating same-browser re-trusts prevents evicting other legitimate devices. The **Public Suffix List** lists `vercel.app` as a public suffix, so `speedex-system.vercel.app` and `stars-two-chi.vercel.app` are distinct sites that cannot share `__Host-` cookies by browser security design. | [OWASP ASVS v4.0.3 §3.3](https://owasp.org/www-project-application-security-verification-standard/) · [Public Suffix List](https://publicsuffix.org/list/public_suffix_list.dat) |
| **RC-6: Non-Sensitive Diagnostic Logging & Dev Proxy TLS Parity** | Emit structured `Debug`/`Information` reason codes (`NoCookie`, `MalformedCookie`, `CacheRevoked`, `GraceRetrySuccess`, `TokenMismatch`, `DeviceMismatch`, etc.) with **zero raw tokens/hashes (`SEC-18`)** and zero pre-auth client leakage (`SEC-09`). Forward `X-Forwarded-Proto` (`xfwd: true`) in STARS Vite dev proxy and `cookieDomainRewrite: ''` in Portal Vite dev proxy. | **OWASP Logging Cheat Sheet** & **NIST SP 800-53 Rev. 5 AU-2** mandate auditable authentication event diagnostics while forbidding secret/credential material in logs. Matching HTTPS/TLS forwarding in local dev proxies ensures `__Host-` + `Secure` cookie behavior matches production per **IETF RFC 6265bis**. | [OWASP Logging Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) · [NIST SP 800-53 Rev. 5 AU-2](https://csrc.nist.gov/projects/cprt/catalog#/cprt/framework/version/SP_800_53_5_1_1/home?element=AU-02) · [IETF RFC 6265bis](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) |

---

## 3. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or modifying any code.
- **Fullstack Alignment (Zero Disconnected Layers):** Backend (`AuthService`, `AuthController`, `DeviceInfoParser`, `TrustedDevice`, `ITrustedDeviceCache`), STARS Frontend (`vite.config.ts`, `TrustedDevicesCard`), and Unified Portal (`LoginPage.tsx`, `LoginConfirmationPage.tsx`, `mfaAuthFlow.ts`, `vite.config.ts`) must remain 100% synchronized.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero new NuGet or npm packages.**
  - Keep `EvaluateTrustedDeviceAsync` method signature compatible with existing reflection-based performance tests (`TrustedDevicePerformanceTests.cs`).
  - Keep all security controls intact (`SEC-06` hashed storage, `SEC-09` no pre-auth leakage, `SEC-17`/`SEC-20` full revocation on credential/account changes, `SEC-18` zero raw tokens/hashes in logs).
  - Never weaken `SameSite=Lax`, `HttpOnly`, `Secure`, `__Host-` prefix, or cross-OS/cross-engine theft revocation (`EC-06`).
- **Regression, Performance & Edge-Case Verification:**
  - Run full backend (`dotnet test`), STARS frontend (`npm --prefix frontend test`), and Unified Portal (`npm test`) regression suites.
  - Run performance benchmarks (`TrustedDevicePerformanceTests`) confirming cache-first rejection `< 0.5 ms` (0 DB queries), token crypto `< 0.5 ms`, Client-Hints parsing `< 0.05 ms`, and grace-window verification `< 0.5 ms`.
  - Verify all new Edge/rotation/failover edge cases (`EC-E01` .. `EC-E14`) plus all existing `EC-01` .. `EC-18`.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report documenting the error logs and root cause, and inform the user so a fresh fix session can address it instead of retrying in a loop.
- **Git Branching, Backup Points & PR Discipline:**
  - Always fetch `origin` and branch from `origin/main` in both repos.
  - Create & push backup branches (`backup/main-before-mfa-trusted-device-edge-fix`) from `origin/main` in both repos **before** any edits.
  - Use one step branch (`step-N-<short-name>`) per implementation step; merge into `feature/mfa-trusted-device-edge-fix` only after verification passes.
  - Open PRs to `origin/main` via `gh pr create` with **strictly zero AI attribution** (never mention Claude, AI, or assistants in commits, PR titles, or PR bodies).
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_PLAN.md`.
  2. Write a comprehensive report at `docs/reports/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_REPORT.md` listing every created/modified file across both repos, regression results, edge-case results, and performance results.

---

## 4. Performance-Optimal Target Architecture

### 4.1 Resilient Trusted-Device Login Flow (Grace Window + Client Hints + Same-Origin Retry)

```mermaid
sequenceDiagram
    participant Edge as Microsoft Edge (Unified Portal / STARS Direct)
    participant Proxy as Same-Origin Proxy (/api/stars or /api)
    participant API as STARS Backend (AuthController + AuthService)
    participant Cache as IMemoryCache (ITrustedDeviceCache)
    participant DB as PostgreSQL (TrustedDevices + UserSessions)

    Edge->>Proxy: POST /api/Auth/login (Cookie: __Host-stars_mfa_device=S.V1, UA + Sec-CH-UA)
    alt Transient Proxy 502/503/504 (Cold Start)
        Note over Edge,Proxy: Retry same-origin /api/stars once (400ms backoff) before any cross-origin fallback!
        Edge->>Proxy: Retry POST /api/Auth/login (Cookie preserved!)
    end
    Proxy->>API: Forward request + Cookie + UA + Sec-CH-UA + Sec-CH-UA-Platform
    API->>API: Parse DeviceInfo (Sec-CH-UA > User-Agent, < 5 us, 0 allocations)
    API->>Cache: TryGet(S)
    alt Cache Hit: Revoked / Expired / Different UserId
        Note over API,Cache: < 0.1 ms, 0 DB queries
        API-->>Edge: 200 OK (Cache-Control: no-store, private) { requiresMfa: true }
    else Valid Candidate
        API->>DB: Indexed lookup IX_TrustedDevices_Selector
        alt Matches ValidatorHash (V2) OR PreviousValidatorHash (V1) within 60s Grace Window + DeviceBinding OK
            API->>DB: Save PreviousValidatorHash=current, PreviousValidatorExpiresAt=now+60s, ValidatorHash=H(V3), LastUsedAt=now + INSERT UserSession (1 SaveChangesAsync)
            API->>Cache: Update(S, H(V3), prev=H(V2), prevExp=now+60s)
            API-->>Edge: 200 OK + Cache-Control: no-store, private + Vary: Cookie + Set-Cookie: __Host-stars_mfa_device=S.V3
        else Forged Validator OR Stale Replay After 60s Grace Window OR OS/Engine Mismatch
            API->>DB: Revoke TrustedDevice (TokenMismatch | DeviceMismatch) + Security Alert AuditLog
            API->>Cache: MarkRevoked(S)
            API-->>Edge: 200 OK + Cache-Control: no-store, private + Clear-Cookie { requiresMfa: true }
        end
    end
```

### 4.2 Performance Optimization Summary

| Optimization | Current Behavior | Refactored Behavior | Impact |
| :--- | :--- | :--- | :--- |
| **1. Previous-Validator Grace Window (60s)** | Any missed `Set-Cookie` or 2-tab race causes `TokenMismatch` → permanent revocation → full MFA + SMTP round-trip (1,500–4,000 ms) | Accepts previous validator within `RotationGraceWindowSeconds` (default `60s`, clamped `0..300s`) when `Browser + OS` match; rotates cleanly to fresh validator | Eliminates false revocations & avoids unnecessary MFA + SMTP round-trips |
| **2. Zero-Allocation Client Hints Parsing** | Legacy `User-Agent` string parsing only (`Edg/` missed under UA reduction/cloaking) | Reads `Sec-CH-UA` & `Sec-CH-UA-Platform` first with `OrdinalIgnoreCase` span/substring checks, falling back to `User-Agent` | `< 0.01 ms` overhead; eliminates Edge `DeviceMismatch` false revocations |
| **3. Same-Origin Proxy Retry on Cold Start** | Single transient 502/504 immediately fails over to cross-origin Azure URL (drops `SameSite=Lax` cookie) | Retries `/api/stars` once (400 ms backoff) on 502/503/504/network error before cross-origin fallback | Preserves first-party cookie across Azure cold starts; saves full MFA round-trip |
| **4. Same-Browser Row Reuse on Re-Trust** | Re-checking "Trust this device" always inserts a new row and triggers LRU eviction at 5 | If the caller already holds a selector for the same `UserId`, updates/rotates that row in-place instead of creating a duplicate | Eliminates unnecessary `DELETE`/eviction churn and keeps `TrustedDevices` compact |
| **5. Cache-First Rejection Preserved** | `< 0.1 ms`, 0 DB queries on revoked/expired/cross-user | Unchanged; cache entry also carries `PreviousValidatorHash` + `PreviousValidatorExpiresAt` | Maintains `< 0.5 ms` p50 budget with 0 DB queries on dead cookies |

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 1: Merge Prerequisite Feature, Backup Points, Feature Branches & Baselines
- [x] **Step 1: Merge `feature/mfa-trusted-device` into `origin/main` (If Clean), Create Backup/Feature Branches & Capture Baselines (Both Repos)**
  - **Result:** `feature/mfa-trusted-device` was already merged in both repos (STARS PR #97, Capstone-Frontend-Integration PR #13); STARS `origin/main` tree is identical to the feature branch. Backup branches pushed and feature branches created from `origin/main` in both repos.
  - **Baselines:** backend `dotnet test` 1799/1799 passed · STARS frontend `npm --prefix frontend test` 748/748 passed (78 files) · Portal `npm test` 92/92 passed.
  - **Actions:**
    1. In both **STARS** and **Capstone-Frontend-Integration**, fetch `origin` and check whether `feature/mfa-trusted-device` merges cleanly into `main` (`origin/main`) with zero conflicts and green tests/PR checks:
       - If clean and unmerged, merge `feature/mfa-trusted-device` into `main` (or merge its open PR via `gh pr merge`) and push `origin/main` first.
       - If any merge conflict or failing check is encountered, stop and report to the user before proceeding.
    2. In **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-trusted-device-edge-fix` from `origin/main`.
       - Create & checkout `feature/mfa-trusted-device-edge-fix` from `origin/main`.
    3. In **Capstone-Frontend-Integration** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration`):
       - `git fetch origin`
       - Create & push backup branch `backup/main-before-mfa-trusted-device-edge-fix` from `origin/main`.
       - Create & checkout `feature/mfa-trusted-device-edge-fix` from `origin/main`.
    4. Capture test baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm test` (in `Capstone-Frontend-Integration`)

---

### Phase 2: Backend Rotation Grace Window, Client-Hints Device Binding & Schema Update
- [x] **Step 2: Add Rotation Grace Window (`PreviousValidatorHash`), Client-Hints Parsing & Additive Migration**
  - **Result:** Migration `20261207180000_AddTrustedDeviceRotationGrace` (idempotent `ADD COLUMN IF NOT EXISTS`, ordered after `20261207120000_AddTrustedDevices`). Targeted filter 118/118 passed · `has-pending-model-changes`: no changes · full backend suite 1846/1846 passed (+47 new tests, 0 regressions).
  - **Branch (STARS):** `step-1-backend-rotation-grace-and-client-hints` (from `feature/mfa-trusted-device-edge-fix`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/TrustedDeviceSettings.cs`:
      - Add `MinRotationGraceWindowSeconds = 0`, `MaxRotationGraceWindowSeconds = 300`, `RotationGraceWindowSeconds = 60`, and `EffectiveRotationGraceWindowSeconds => Math.Clamp(RotationGraceWindowSeconds, MinRotationGraceWindowSeconds, MaxRotationGraceWindowSeconds)`.
    - `[MODIFY] backend/Models/TrustedDevice.cs`:
      - Add `public string? PreviousValidatorHash { get; set; }` (max 128) and `public DateTime? PreviousValidatorExpiresAt { get; set; }`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/ITrustedDeviceCache.cs`:
      - Extend `TrustedDeviceCacheEntry` with optional `string? PreviousValidatorHash = null, DateTime? PreviousValidatorExpiresAt = null` (backward compatible with existing constructors/tests).
    - `[MODIFY] backend/Data/AppDbContext.cs`:
      - Configure `PreviousValidatorHash` (`HasMaxLength(128)`) on `TrustedDevice`.
    - `[MODIFY] backend/Data/DatabaseStartupDdl.cs`:
      - Add idempotent `ALTER TABLE "TrustedDevices" ADD COLUMN IF NOT EXISTS "PreviousValidatorHash" character varying(128) NULL;` and `ALTER TABLE "TrustedDevices" ADD COLUMN IF NOT EXISTS "PreviousValidatorExpiresAt" timestamp with time zone NULL;` (and include in `CREATE TABLE IF NOT EXISTS "TrustedDevices"`).
    - `[NEW] backend/Migrations/*_AddTrustedDeviceRotationGrace.cs` (+ Designer & `AppDbContextModelSnapshot.cs`):
      - Idempotent additive migration matching startup DDL.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/DeviceInfoParser.cs`:
      - Add overload `Parse(string? userAgent, string? secChUa, string? secChUaPlatform)` (keeping `Parse(string? userAgent)` 100% backward compatible).
      - Prefer `Sec-CH-UA` brand tokens (`"Microsoft Edge"` → `"Edge"`, `"Opera"` → `"Opera"`, `"Google Chrome"` / `"Brave"` → `"Chrome"`) and `Sec-CH-UA-Platform` (`"Windows"`, `"macOS"`, `"Android"`, `"iOS"`, `"Linux"`, `"Chrome OS"`), falling back to `User-Agent` (also recognizing legacy `"Edge/"`).
    - `[MODIFY] backend/appsettings.json`:
      - Add `"RotationGraceWindowSeconds": 60` under `"TrustedDeviceSettings"`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/TrustedDeviceSettingsAndCacheTests.cs`:
      - Add unit tests for `EffectiveRotationGraceWindowSeconds` clamping, `DeviceInfoParser` with Edge `Sec-CH-UA` + reduced/cloaked `User-Agent`, and cache entry grace fields.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TrustedDeviceSettingsAndCacheTests|FullyQualifiedName~DatabaseStartupDdlTests" --configuration Release`
    - `dotnet ef migrations has-pending-model-changes --project backend/Backend.csproj` (must report no pending model changes).

---

### Phase 3: Backend AuthService Grace Evaluation, Row Deduplication, Cookie Headers & Diagnostics
- [x] **Step 3: Wire Rotation Grace, Client Hints, Same-Browser Reuse, `no-store` Headers & Diagnostics**
  - **Result:** Targeted filter 332/332 passed · full backend suite 1861/1861 passed (+15 new tests, 0 regressions). Same-browser renewal only applies when the presented cookie's validator matches (current, or previous within the grace window) for an active device of the same user; a forged or foreign selector falls back to a new row. `EC03` and `WorksWithoutCache_UsingTheDatabaseOnly` now run with `RotationGraceWindowSeconds = 0`; post-grace replay is covered by `ECE03`. Existing Moq setups for `LoginAsync` / `VerifyMfaOtpAsync` gained `It.IsAny` arguments for the new optional parameters (expression trees cannot omit optional arguments).
  - **Branch (STARS):** `step-2-backend-cookie-headers-dedup-and-diagnostics` (from `feature/mfa-trusted-device-edge-fix`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs`:
      - Keep existing `LoginAsync` and `VerifyMfaOtpAsync` signatures 100% backward compatible by adding optional trailing parameters:
        - `LoginAsync(..., string? secChUa = null, string? secChUaPlatform = null)`
        - `VerifyMfaOtpAsync(..., string? existingTrustedDeviceToken = null)`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Parse `DeviceInfoParser.Parse(userAgent, secChUa, secChUaPlatform)` in `LoginAsync`.
      - In `EvaluateTrustedDeviceAsync`:
        - Check `ValidatorMatches(validator, device.ValidatorHash)` first.
        - If not matched, check grace window: `_trustedDeviceSettings.EffectiveRotationGraceWindowSeconds > 0 && !string.IsNullOrEmpty(device.PreviousValidatorHash) && device.PreviousValidatorExpiresAt.HasValue && device.PreviousValidatorExpiresAt.Value > now && TrustedDeviceTokenHelper.ValidatorMatches(validator, device.PreviousValidatorHash)`.
        - If matched (either current or grace), verify `MatchesDeviceBinding` (still revokes on OS/browser-engine mismatch). If grace match succeeds, log structured `Information` trace (`"Trusted device {DeviceId} accepted via rotation grace window"`) and proceed to `CompleteTrustedDeviceLoginAsync` without revoking.
        - If neither matches (forged token or replay *after* grace window expires), revoke with `TokenMismatch` + `authn_trusted_device_mismatch` alert + `ClearTrustedDeviceCookie = true` (preserves theft detection).
        - Emit structured `Debug`/`Information` diagnostic reason codes (`NoCookie`, `MalformedCookie`, `CacheRevoked`, `CacheExpired`, `CrossUser`, `NotFound`, `DbRevoked`, `DbExpired`, `TokenMismatch`, `DeviceMismatch`) with **zero raw tokens or hashes (`SEC-18`)**.
      - In `CompleteTrustedDeviceLoginAsync`:
        - On rotation, save `device.PreviousValidatorHash = previousHash` and `device.PreviousValidatorExpiresAt = now.AddSeconds(_trustedDeviceSettings.EffectiveRotationGraceWindowSeconds)` (when grace > 0), then set `device.ValidatorHash = rotated.ValidatorHash`.
        - Update `CacheTrustedDevice(device)` with both current and previous hashes.
      - In `AddTrustedDeviceAsync` (called from `VerifyMfaOtpAsync`):
        - If `existingTrustedDeviceToken` parses to a selector belonging to an active (non-revoked, non-expired) `TrustedDevice` of the same `user.Id`, refresh that row in place (new validator, reset `ExpiresAt = now.AddDays(trustDays)`, update `LastUsedAt`, clear `PreviousValidatorHash`) instead of inserting a duplicate row and prematurely evicting another device at the 5-device cap.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Add `SetNoStoreAuthHeaders()` setting `Cache-Control: no-store, private`, `Pragma: no-cache`, and appending `Vary: Cookie`.
      - Apply `SetNoStoreAuthHeaders()` on `Login`, `VerifyMfa`, `GetTrustedDevices`, `RevokeTrustedDevice`, and `RevokeAllTrustedDevices`.
      - Pass `Request.Headers["Sec-CH-UA"].ToString()` and `Request.Headers["Sec-CH-UA-Platform"].ToString()` to `LoginAsync`.
      - Pass `ReadTrustedDeviceCookie()` as `existingTrustedDeviceToken` to `VerifyMfaOtpAsync`.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/TrustedDeviceAuthTests.cs`:
      - Add tests for `EC-E01` .. `EC-E08` (grace window hit on Edge dropped `Set-Cookie`/multi-tab retry, replay *after* grace window still revokes with `TokenMismatch`, forged validator still revokes immediately, Edge reduced/cloaked UA with `Sec-CH-UA: "Microsoft Edge"` stays trusted, same-browser re-trust reuses row without evicting 5th device, `Cache-Control: no-store, private` & `Vary: Cookie` headers asserted on controller responses).
      - Update `EC03_ReplayedPreRotationCookie_RevokesDevice_ClearsCookie_AndAlerts` to expire the grace window (or test with `RotationGraceWindowSeconds = 0` + explicit post-grace test) so both within-grace recovery and post-grace theft revocation are explicitly verified.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TrustedDevice|FullyQualifiedName~Mfa|FullyQualifiedName~AccountLockout" --configuration Release`

---

### Phase 4: STARS Frontend Alignment (Dev Proxy HTTPS Forwarding & `<TrustedDevicesCard />` Clarity)
- [x] **Step 4: Align STARS Dev Proxy & `<TrustedDevicesCard />` Origin-Scope Hint**
  - **Result:** Added `xfwd: true` to the `/api` dev proxy and an origin-scope helper note (`trusted-devices-origin-note`) in `<TrustedDevicesCard />` shown only when devices exist and none is `isCurrentDevice`; +1 unit test. Frontend `npm --prefix frontend test` 749/749 passed (78 files) · `npm --prefix frontend run build` OK.
  - **Branch (STARS):** `step-3-stars-frontend-proxy-and-card-alignment` (from `feature/mfa-trusted-device-edge-fix`)
  - **Target Files:**
    - `[MODIFY] frontend/vite.config.ts`:
      - Add `xfwd: true` to `/api` proxy so local HTTPS Vite dev forwards `X-Forwarded-Proto: https` to `http://localhost:5100`, matching production `__Host-stars_mfa_device; Secure` behavior.
    - `[MODIFY] frontend/src/components/TrustedDevicesCard/TrustedDevicesCard.tsx`:
      - When `devices.length > 0 && !devices.some(d => d.isCurrentDevice)`, display a concise helper note explaining that browsers trusted on the Speedex Portal (`speedex-system.vercel.app`) are listed and removable here, while the `"This device"` pill only matches the origin where sign-in occurred.
    - `[MODIFY] frontend/src/test/TrustedDevicesCard.test.tsx`:
      - Add unit test verifying the cross-origin helper note renders when devices exist without `isCurrentDevice`, and hides when `isCurrentDevice === true`.
  - **Verification:**
    - `npm --prefix frontend test`
    - `npm --prefix frontend run build`

---

### Phase 5: Capstone-Frontend-Integration Alignment (Same-Origin Retry, Cross-Origin Guard & Dev Proxy)
- [x] **Step 5: Prevent Silent Cross-Origin Cookie Drop in Unified Portal (`LoginPage.tsx`, `LoginConfirmationPage.tsx`, `vite.config.ts`)**
  - **Result:** Added `fetchWithSameOriginRetry` (+ `isSameOriginProxy`, `isSameOriginChallenge`, `STARS_SAME_ORIGIN_PROXY`) to `mfaAuthFlow.ts`: the same-origin `/api/stars` login is retried once (400 ms) on 502/503/504 or a network error before any cross-origin fallback; aborts and cross-origin URLs are never retried. `PendingMfaChallenge.sameOriginProxy` is set from the issuing candidate. On `/login/confirm`, verifying with "Trust this device" on a cross-origin fallback challenge tries the same-origin proxy first (falling back to the issuing URL only if the proxy is unreachable) and shows a helper note. `vite.config.ts` `/api/stars` gained `cookieDomainRewrite: ''`. DMS/FOMS calls untouched. +7 tests (one existing URL-template assertion updated to the new `${base}` form). `npm test` 99/99 passed (was 92) · `npm run build` OK.
  - **Branch (Capstone-Frontend-Integration):** `step-4-portal-same-origin-retry-and-cookie-alignment` (from `feature/mfa-trusted-device-edge-fix`)
  - **Target Files:**
    - `[MODIFY] src/pages/LoginPage.tsx`:
      - For the primary same-origin candidate (`/api/stars`), if `fetch('/api/stars/api/Auth/login', { credentials: 'include', ... })` encounters a transient gateway/network failure (`502`, `503`, `504`, or network error while not aborted), **retry `/api/stars` once** (400 ms delay) before ever falling over to the cross-origin Azure URL. This prevents Azure cold-start hiccups from silently dropping the first-party `__Host-stars_mfa_device` cookie.
      - Pass `isSameOriginMfa: candidate.startsWith('/')` on `setPendingMfaChallenge(...)` (or derive from `mfaBaseUrl`).
    - `[MODIFY] src/utils/mfaAuthFlow.ts`:
      - Add optional `sameOriginProxy?: boolean` on `PendingMfaChallenge` (defaults to `mfaBaseUrl.startsWith('/')`).
    - `[MODIFY] src/pages/LoginConfirmationPage.tsx`:
      - On `postMfa('verify', ...)` when `rememberDevice === true`, always prefer the same-origin proxy (`/api/stars`) if `mfaBaseUrl` fell back to cross-origin; if cross-origin fallback is active, display a clear helper note beneath the checkbox that 30-day device trust requires the primary Speedex Portal connection (preventing silent Edge Tracking Prevention drops).
    - `[MODIFY] vite.config.ts`:
      - Add `cookieDomainRewrite: ''` on `/api/stars` proxy for clean local dev cookie persistence.
    - `[MODIFY] tests/auth-routing-and-proxy.test.mjs`:
      - Add regression tests verifying:
        1. Same-origin `/api/stars` retries once on transient 502/503/504 before falling back to direct Azure URL.
        2. `credentials: 'include'` remains strictly on STARS auth calls (DMS/FOMS legacy fallback untouched).
        3. `LoginConfirmationPage` preserves `rememberDevice` default `false` and handles same-origin vs fallback cleanly.
  - **Verification:**
    - `npm test` (in `Capstone-Frontend-Integration`)
    - `npm run build` (in `Capstone-Frontend-Integration`)

---

### Phase 6: Full Regression, Edge-Case Verification & Performance Benchmarks
- [x] **Step 6: Run Fullstack Regression Suites, Edge-Case Verification & Performance Tests**
  - **Result:** Added 2 benchmarks to `TrustedDevicePerformanceTests` (Client-Hints parse p50 0.40 us vs 50 us budget; grace-window double validator check p50 2.8 us vs 500 us budget). Existing benchmarks re-verified: token crypto p50 4.9 us, cache-first rejection p50 2.6-2.7 us with 0 DB queries. Backend `dotnet build` Release 0 errors · `dotnet test` 1863/1863 passed · `has-pending-model-changes`: none · STARS frontend 749/749 passed (78 files) + build OK · Portal `npm test` 99/99 passed + build OK. Edge cases: EC-E01..E09 and E14 covered by backend `ECE*` tests, EC-E10/E11 by Portal tests, EC-E12 by the `TrustedDevicesCard` test, EC-E13 by the unchanged EC01..EC17 suites (all green).
  - **Branch (STARS):** `step-5-regression-edge-case-and-perf-verification` (from `feature/mfa-trusted-device-edge-fix`)
  - **Target Files:**
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/TrustedDevicePerformanceTests.cs`:
      - Add benchmark for `DeviceInfoParser.Parse(ua, secChUa, secChUaPlatform)` (1,000 iterations, budget `< 0.05 ms` p50).
      - Add benchmark for grace-window validator verification (1,000 iterations, budget `< 0.5 ms` p50).
      - Re-verify existing benchmarks: token crypto `< 0.5 ms` p50, cache-first rejection `< 0.5 ms` p50 with 0 DB queries, no-cookie evaluation `< 0.1 ms` mean.
  - **Edge-Case Verification Matrix (`EC-E01` .. `EC-E14`):**

| ID | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| **EC-E01** | Edge drops rotated `Set-Cookie` (aborted fetch / navigation race) and re-logs in within 60s with previous validator `V1` | Accepted via grace window; device NOT revoked; fresh validator `V3` issued via `Set-Cookie` |
| **EC-E02** | Two Edge tabs sign in simultaneously with the same cookie | Winner rotates `V1 → V2`; second tab arriving within 60s succeeds via grace window instead of revoking both tabs |
| **EC-E03** | Attacker replays pre-rotation validator `V1` **after** the 60s grace window expires | Device immediately revoked (`TokenMismatch`), cookie cleared, `authn_trusted_device_mismatch` alert logged, MFA required |
| **EC-E04** | Attacker presents a forged/random validator for a valid selector (at any time, even within 60s) | Device immediately revoked (`TokenMismatch`), cookie cleared, security alert logged, MFA required |
| **EC-E05** | Attacker replays `V1` within 60s grace window from a **different OS or browser engine** (e.g. Linux Firefox) | Rejected & revoked (`DeviceMismatch`), cookie cleared, security alert logged, MFA required |
| **EC-E06** | Edge sends reduced/cloaked `User-Agent` (missing `Edg/`) alongside `Sec-CH-UA: "Microsoft Edge"` and `Sec-CH-UA-Platform: "Windows"` | Parsed consistently as `Edge on Windows`; matches device binding; MFA bypassed |
| **EC-E07** | Edge sends legacy `Edge/` token in `User-Agent` without `Sec-CH-UA` | Parsed as `Edge`; matches device binding |
| **EC-E08** | Auth endpoints (`login`, `mfa/verify`, `trusted-devices*`) return `Set-Cookie` | Responses include `Cache-Control: no-store, private`, `Pragma: no-cache`, and `Vary: Cookie` |
| **EC-E09** | Same browser re-trusts after an MFA prompt while carrying its existing active selector | Existing `TrustedDevice` row is refreshed/rotated in place; no duplicate row created; other 4 trusted devices not evicted |
| **EC-E10** | Unified Portal `/api/stars/api/Auth/login` returns transient 502/504 on Azure cold start | Retries same-origin `/api/stars` once (preserving first-party cookie) instead of immediately failing over to cross-origin Azure |
| **EC-E11** | Unified Portal falls back to direct cross-origin URL when `/api/stars` is unreachable | Does not silently pretend a blocked cross-site cookie was saved; shows clear guidance on `/login/confirm` |
| **EC-E12** | User signs in via Portal (`speedex-system.vercel.app`) and opens `<TrustedDevicesCard />` on STARS (`stars-two-chi.vercel.app`) | Lists trusted device cleanly with origin-scope helper note instead of confusingly omitting `"This device"` with no context |
| **EC-E13** | Existing `EC-01` .. `EC-18` (opt-in default, 30-day absolute expiry, cross-user isolation, password/lockout precedence, logout preservation, password-change/deactivation/TOTP-disable revocation, 5-device cap, DMS/FOMS fallback) | 100% passing with zero regressions |
| **EC-E14** | Security audit `SEC-06`, `SEC-09`, `SEC-18` | Zero raw tokens/hashes in JSON bodies or structured diagnostic logs; zero pre-auth cookie leakage |

  - **Commands to Run:**
    - `dotnet build backend/Backend.csproj --configuration Release`
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
    - `dotnet ef migrations has-pending-model-changes --project backend/Backend.csproj`
    - `npm --prefix frontend test`
    - `npm --prefix frontend run build`
    - `npm test` & `npm run build` (in `Capstone-Frontend-Integration`)

---

### Phase 7: Archival, Comprehensive Report & Pull Requests
- [ ] **Step 7: Archive Plan, Write Comprehensive Report & Open PRs via `gh` (Both Repos)**
  - **Actions:**
    1. Ensure all steps above are checked `[x]` with exact verification metrics.
    2. Move/archive this plan to `docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_PLAN.md`.
    3. Create `docs/reports/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_REPORT.md` containing:
       - Root cause summary (RC-1 .. RC-6)
       - Complete list of created and modified files across both **STARS** and **Capstone-Frontend-Integration**
       - API/schema/header/config changes
       - Regression test results (before vs after)
       - Edge-case verification matrix results (`EC-E01` .. `EC-E14` + `EC-01` .. `EC-18`)
       - Performance benchmark results
       - Rollback/backup branch references (`backup/main-before-mfa-trusted-device-edge-fix`)
    4. Push `feature/mfa-trusted-device-edge-fix` to `origin` in both repos.
    5. Open PRs to `origin/main` in both **STARS** and **Capstone-Frontend-Integration** using `gh pr create` (**strictly zero AI attribution** in commit messages, PR titles, or PR bodies).
