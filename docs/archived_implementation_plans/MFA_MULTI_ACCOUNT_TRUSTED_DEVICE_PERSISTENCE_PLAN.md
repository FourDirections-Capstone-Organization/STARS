# Implementation Plan: Multi-Account MFA Trusted Device Persistence & Performance Refactoring

**Status:** PLANNED (Awaiting Approval — Do Not Code Yet)  
**Problem Statement:** On **Google Chrome** and **Microsoft Edge**, even after the prior Edge persistence fix (`docs/archived_implementation_plans/MFA_TRUSTED_DEVICE_EDGE_PERSISTENCE_FIX_PLAN.md`), QA confirmed that **"Remember this device for 30 days"** still intermittently fails after logging out and logging back in, forcing users back to the MFA method selection screen (**Authenticator App** vs **Email Verification Code**). QA specifically suspected that **logging out from a remembered account, signing into another account on the same browser, and remembering that second account shifts which account is remembered**.  
**Target Architecture:** Bounded Multi-Account HttpOnly Cookie Jar (`~`-delimited `{selector}.{validator}` entries inside the existing `__Host-stars_mfa_device` cookie, capped at `MaxTokensPerBrowser = 10`, clamped `1..20`, MRU-ordered) + `O(k)` Cache-First Scan with Single Batched Indexed DB Lookup (`WHERE "Selector" = ANY(@selectors)` via `IX_TrustedDevices_Selector`) + Surgical Per-Selector Pruning on Rejection/Revocation + Fullstack Frontend Alignment (`authCookieConfig` & `<TrustedDevicesCard />`).  
**Scope:** Fullstack in **STARS** (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero database migrations** (existing `TrustedDevices` schema and `IX_TrustedDevices_Selector` index already support this), **zero new NuGet/npm packages**, and **100% backward compatible** with existing single-token cookies and the Unified Portal (`Capstone-Frontend-Integration`, which forwards the opaque `HttpOnly` cookie unchanged).

---

### Repository & Branch Mapping

> [!IMPORTANT]
> Always fetch `origin` first and create both the backup branch and the feature branch directly from `origin/main` (following the established convention in `docs/archived_implementation_plans/`).

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-mfa-multi-account-trusted-device` | `feature/mfa-multi-account-trusted-device` | `step-1-*`, `step-2-*`, `step-3-*` |

---

## 1. Root Cause Analysis (Confirmed QA Suspicion + Collateral Defects)

A fullstack audit of `AuthController.cs`, `AuthService.cs`, `TrustedDeviceTokenHelper.cs`, `TrustedDeviceSettings.cs`, `ITrustedDeviceCache.cs`, `frontend/src/Pages/login_page/login.tsx`, and `frontend/src/components/TrustedDevicesCard/TrustedDevicesCard.tsx` confirmed **QA's exact suspicion** and uncovered **4 interacting defects**:

### RC-1 (CRITICAL — Confirms QA's Exact Suspicion): Single-Slot Cookie Overwrites Previous Account's Trust
- **Where:** `backend/Modules/AuthenticationAndCredentials/TrustedDeviceTokenHelper.cs` (L30–L65), `backend/Controllers/AuthController.cs` (L520–L585), `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L1808–L1810, L2737).
- **What Happens:** The browser holds only **one** `__Host-stars_mfa_device` cookie storing a **single** 66-character `{selector}.{validator}` token:
  1. **Account A** logs in on Chrome/Edge, completes MFA, and checks **"Trust this device for 30 days"** → `Set-Cookie: __Host-stars_mfa_device=S_A.V_A1`.
  2. **Account A** logs out (cookie stays intact).
  3. **Account B** logs in on the **same Chrome/Edge browser** → server sees `S_A.V_A1` belongs to Account A (`CrossUser`), ignores it, and prompts Account B for MFA.
  4. **Account B** completes MFA and checks **"Trust this device for 30 days"** → server emits `Set-Cookie: __Host-stars_mfa_device=S_B.V_B1`, **silently overwriting `S_A.V_A1` in the browser**.
  5. **Account B** logs out; **Account A** logs back in → browser sends `S_B.V_B1` → server logs `CrossUser` and **forces Account A back to the MFA method chooser** (even though Account A's 30-day `TrustedDevices` row is still active in PostgreSQL!).
  6. If Account A re-trusts the browser, `S_A2.V_A2` overwrites `S_B.V_B1`, shifting trust back to Account A and breaking Account B — repeating endlessly.

### RC-2 (HIGH): Unconditional Cookie Deletion Wipes Other Accounts' Trust on Revocation or Rejection
- **Where:** `backend/Controllers/AuthController.cs` (`RevokeTrustedDevice` L477–L478, `RevokeAllTrustedDevices` L493, `ApplyTrustedDeviceCookie` L583–L584) & `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`EvaluateTrustedDeviceAsync` L2506–L2586).
- **What Happens:**
  - `RevokeAllTrustedDevices()` calls `ClearTrustedDeviceCookie()` unconditionally, wiping the entire cookie even if another account has an active trusted token on the same browser.
  - `EvaluateTrustedDeviceAsync()` sets `ClearTrustedDeviceCookie = true` on `CacheRevoked`, `CacheExpired`, `DbRevoked`, `DbExpired`, `NotFound`, `TokenMismatch`, or `DeviceMismatch`. In a multi-account browser, deleting the whole cookie when Account A's token expires or is revoked would destroy Account B's valid trust.

### RC-3 (MEDIUM): Same-Browser Renewal (`TryRenewExistingTrustedDeviceAsync`) & Current-Device Badge Assume a Single Token
- **Where:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`TryRenewExistingTrustedDeviceAsync` L2811–L2822, `GetTrustedDevicesAsync` L2883–L2903).
- **What Happens:** Both methods call `TrustedDeviceTokenHelper.TryParseCookieValue(...)`, which requires exact length `66`. With a multi-account cookie jar, both must parse all entries in the jar so:
  - `<TrustedDevicesCard />` accurately displays the **"This device"** badge for **every** account trusted on that browser.
  - Re-trusting after an MFA prompt renews the signed-in user's existing row in-place without duplicating rows or disturbing other accounts' tokens.

### RC-4 (MEDIUM — Performance): Multi-Token Evaluation Must Avoid N+1 PostgreSQL Queries
- **Where:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (`EvaluateTrustedDeviceAsync` L2509–L2537).
- **Risk if Implemented Naively:** Looping `FirstOrDefaultAsync(d => d.Selector == s)` over `k` tokens in a multi-account cookie jar on a cold cache would issue up to `k` sequential PostgreSQL round-trips during `/api/Auth/login`.
- **Optimal Fix:** Perform an `O(k)` in-memory `ITrustedDeviceCache` pass first (`< 15 µs`, 0 DB queries); only if no active cached match for `user.Id` is found and uncached selectors remain, execute **one** batched indexed query (`_db.TrustedDevices.Where(d => uncachedSelectors.Contains(d.Selector)).ToListAsync()`, translated by Npgsql to `WHERE "Selector" = ANY(@p0)` using `IX_TrustedDevices_Selector`), warming the cache for all returned active rows.

---

## 2. Standards & Credible Source Justification (Zero Invented Values)

Every cookie format decision, size bound, security invariant, and query pattern is grounded in authoritative IETF, OWASP, Chromium/Edge, and Npgsql/PostgreSQL specifications:

| Design Parameter | Concrete STARS Value / Rule | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Cookie Delimiter (`~`) & Single-Cookie Format** | `__Host-stars_mfa_device` value: `{S1}.{V1}~{S2}.{V2}~...` (100% backward compatible with legacy single `{S1}.{V1}`). | **IETF RFC 6265 §4.1.1 / RFC 6265bis** defines `cookie-octet` as US-ASCII excluding controls, whitespace, `"`, `,`, `;`, `\`. `~` (`0x7E`) is a valid unquoted `cookie-octet` outside the **RFC 4648 §5 Base64Url** alphabet (`A-Z`, `a-z`, `0-9`, `-`, `_`) and distinct from `.`, requiring **zero percent-encoding** and zero extra cookies. | [IETF RFC 6265bis](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) · [MDN Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie) |
| **Bounded Jar Cap (`MaxTokensPerBrowser`)** | Default **`10`** tokens per browser (configurable, clamped **`1..20`**); MRU eviction drops oldest entry when full. | **IETF RFC 6265bis §5.3** & **Chromium / Microsoft Edge** enforce a strict **4,096-byte** maximum on `name + value` (oversized cookies are **dropped entirely**, never truncated) and a **180 cookies/domain** cap. At 10 tokens: `23 + (10 × 66) + 9 = 692 bytes` (**16.9%** of 4,096 B). Even at clamp 20: `1,362 bytes` (**33.3%** of 4,096 B) — guaranteed safe across Chrome, Edge, Firefox, Vercel, and Azure proxies. | [Chromium Cookie Limits / Chrome Developers](https://developer.chrome.com/blog/cookie-max-age-expires/) · [IETF RFC 6265bis §5.3](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis) |
| **Cookie Attributes & Host Binding** | Keep `__Host-` prefix on HTTPS (`Secure; HttpOnly; SameSite=Lax; Path=/`, no `Domain`), `stars_mfa_device` on plain-HTTP local dev; `Max-Age` ≤ 30 days (well below Chromium/Edge's 400-day cap). | **IETF RFC 6265bis §4.1.3.2 (`__Host-`)** prevents cross-subdomain spoofing. **OWASP Session Management & Authentication Cheat Sheets** mandate `HttpOnly`, `Secure`, `SameSite=Lax`, and strict per-user binding so one account's token can **never** bypass MFA for another account (`SEC-06`, `SEC-09`). | [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) |
| **Absolute Non-Sliding Server Expiry** | Browser jar cookie `Max-Age` is set to the newest trust horizon (`now + EffectiveTrustDurationDays`, max 30d), while each account's server-side `TrustedDevice.ExpiresAt` remains **strictly absolute and non-sliding** (`EC-04`). | **OWASP MFA Cheat Sheet** & **NIST SP 800-63B-4** require finite, bounded device trust lifespans. Keeping server-side `ExpiresAt` immutable ensures Account B's activity never extends Account A's 30-day window. | [OWASP MFA Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) · [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html) |
| **Single Round-Trip Batched Lookup** | `uncachedSelectors.Contains(d.Selector)` in EF Core / Npgsql → `WHERE "Selector" = ANY(@p0)` using existing unique B-Tree index `IX_TrustedDevices_Selector`. | **Npgsql EF Core Documentation** confirms `.Contains()` on an in-memory collection translates to PostgreSQL `= ANY($1)` in **one round-trip**, leveraging the existing B-Tree index on `Selector` with zero N+1 queries and zero schema changes. | [Npgsql EF Core Array / ANY Translation](https://www.npgsql.org/efcore/mapping/array.html) |

---

## 3. Guardrails & Execution Rules

- **Do Not Code Yet:** Wait for explicit user approval of this plan before creating branches or editing any files.
- **Fullstack Alignment (Zero Disconnected Layers):** Backend (`TrustedDeviceSettings`, `TrustedDeviceTokenHelper`, `AuthService`, `IAuthService`, `AuthController`, `appsettings.json`) and Frontend (`TrustedDevicesCard.tsx`, `login.tsx`, `authCookieConfig.ts`, frontend tests) must stay 100% synchronized.
- **Optimal & Straightforward (Zero Overengineering):**
  - **Zero database migrations** and **zero new NuGet or npm packages**.
  - Preserve `EvaluateTrustedDeviceAsync`'s exact signature and `Device`/`ClearCookie` reflection properties so `TrustedDevicePerformanceTests.cs` remains 100% compatible.
  - Preserve all security controls: `SEC-06` (hashed storage, no raw tokens in JSON), `SEC-09` (no pre-auth leakage), `SEC-17`/`SEC-20` (full revocation on password/account/TOTP changes), `SEC-18` (no raw tokens/hashes in logs), `EC-06` (browser + OS binding), and `EC-E01`..`EC-E05` (60s rotation grace window with post-window theft revocation).
- **Regression, Performance & Edge-Case Verification:**
  - Run full backend (`dotnet test`) and frontend (`npm --prefix frontend test` + `npm --prefix frontend run build`) regression suites.
  - Run `TrustedDevicePerformanceTests` including new multi-account cookie-jar parsing & 10-token cache-first rejection benchmarks (`< 0.5 ms` p50, 0 DB queries).
  - Verify all new multi-account edge cases (`EC-MA01` .. `EC-MA12`) plus all existing `EC-01` .. `EC-18` and `EC-E01` .. `EC-E14`.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report documenting the error logs and root cause, and inform the user so a fresh fix session can address it instead of retrying in a loop.
- **Git Branching, Backup Points & PR Discipline:**
  - Fetch `origin` and branch from `origin/main`.
  - Create & push `backup/main-before-mfa-multi-account-trusted-device` from `origin/main` **before** any edits.
  - Use one step branch (`step-N-<short-name>`) per implementation step; merge into `feature/mfa-multi-account-trusted-device` only after verification passes.
  - Open PR to `origin/main` via `gh pr create` with **strictly zero AI attribution** (never mention Claude, AI, or assistants in commits, PR titles, or PR bodies).
- **Post-Verification Archival & Reporting:**
  1. Archive this completed plan to `docs/archived_implementation_plans/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_PLAN.md`.
  2. Write a comprehensive report at `docs/reports/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_REPORT.md` listing every created/modified file, regression results, edge-case results, performance results, and rollback branch reference.

---

## 4. Performance-Optimal Target Architecture

### 4.1 Multi-Account Cookie Jar Flow (`Account A` + `Account B` on the Same Chrome/Edge Browser)

```mermaid
sequenceDiagram
    participant Browser as Chrome / Edge (Single Cookie Jar)
    participant API as AuthController + AuthService
    participant Cache as IMemoryCache (ITrustedDeviceCache)
    participant DB as PostgreSQL (TrustedDevices)

    Note over Browser: Account A trusted → Cookie: S_A.V_A1
    Browser->>API: POST /api/Auth/login (Account B, Cookie: S_A.V_A1)
    API->>Cache: TryGet(S_A) → UserId=A != B (CrossUser, < 5 us, 0 DB)
    API-->>Browser: 200 OK { requiresMfa: true } (Cookie untouched!)
    Browser->>API: POST /api/Auth/mfa/verify (Account B, rememberDevice=true, Cookie: S_A.V_A1)
    API->>DB: INSERT TrustedDevice(B, S_B, H(V_B1)) + UserSession (1 SaveChanges)
    API->>Cache: Set(S_B)
    API-->>Browser: 200 OK + Set-Cookie: __Host-stars_mfa_device=S_A.V_A1~S_B.V_B1

    Note over Browser: Account B logs out; Account A logs back in
    Browser->>API: POST /api/Auth/login (Account A, Cookie: S_A.V_A1~S_B.V_B1)
    API->>Cache: Pass 1: TryGet(S_A) → Hit (UserId=A); TryGet(S_B) → Skip (UserId=B)
    API->>DB: Indexed lookup IX_TrustedDevices_Selector for S_A ONLY
    API->>DB: Rotate S_A (V_A1 -> V_A2, grace=60s) + INSERT UserSession (1 SaveChanges)
    API-->>Browser: 200 OK { trustedDeviceUsed: true } + Set-Cookie: S_B.V_B1~S_A.V_A2
```

### 4.2 Performance Optimization Summary

| Optimization | Previous Behavior | Refactored Behavior | Impact |
| :--- | :--- | :--- | :--- |
| **1. Multi-Account Cookie Jar (`~`-delimited)** | Single token slot; logging into Account B with "Remember Device" overwrote Account A's cookie → forced MFA + SMTP round-trip (1,500–4,000 ms) on next login | Bounded jar (default 10 tokens, 692 B) preserves up to 10 accounts' trusted tokens in one `HttpOnly` `__Host-` cookie with MRU ordering | Eliminates cross-account cookie clobbering & unnecessary MFA + SMTP round-trips |
| **2. Zero-Regex Span Jar Parsing** | Single-token exact-length check only | `ReadOnlySpan<char>` split on `~` with deduplication by selector and cap enforcement (`MaxTokensPerBrowser`) | `< 5 µs` p50 for 10 tokens; zero regex overhead |
| **3. `O(k)` Cache-First + Single Batched DB Lookup** | Single selector lookup | Pass 1 checks `ITrustedDeviceCache` for all selectors (0 DB queries for foreign/revoked/expired); Pass 2 runs **at most 1** batched `WHERE "Selector" = ANY(@p0)` query on `IX_TrustedDevices_Selector` and warms cache for all active rows | Zero N+1 queries; `< 0.5 ms` p50 cache-first rejection with 0 DB queries |
| **4. Surgical Per-Selector Pruning** | Any rejection or `RevokeAll` wiped the entire cookie | Strips ONLY the rejected/revoked selector(s) and re-emits remaining valid tokens; deletes cookie only when 0 valid tokens remain | Protects other accounts' trust from collateral cookie deletion |

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 1: Backup Point, Feature Branch & Baselines
- [x] **Step 1: Create Backup Branch, Feature Branch & Capture Test Baselines**
  - **Done (2026-12-09):** `backup/main-before-mfa-multi-account-trusted-device` created from `origin/main` (`1b25dcf`) and pushed; `feature/mfa-multi-account-trusted-device` created from `origin/main` (upstream unset so it can never push to `main`). Baselines: backend **2,011 / 2,011 passed**, frontend **904 / 904 passed (85 files)**, frontend build **succeeded**.
  - **Actions:**
    1. Ensure working tree is clean (stash or discard unrelated local artifacts if needed; never commit unrelated files).
    2. `git fetch origin`
    3. Create & push backup branch `backup/main-before-mfa-multi-account-trusted-device` from `origin/main`.
    4. Create & checkout `feature/mfa-multi-account-trusted-device` from `origin/main`.
    5. Capture baselines:
       - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
       - `npm --prefix frontend test`
       - `npm --prefix frontend run build`

---

### Phase 2: Backend Multi-Account Cookie Jar, Batched Evaluation & Surgical Revocation
- [x] **Step 2: Implement Cookie-Jar Helpers, Multi-Account Evaluation, Renewal & Surgical Revocation**
  - **Done (2026-12-09):** committed on `step-1-backend-multi-account-trusted-device-jar` (`8663dce`), merged into `feature/mfa-multi-account-trusted-device` (`54bf70c`). Targeted filter: **394 / 394 passed**; full backend suite: **2,069 / 2,069 passed** (+58 new tests: jar helpers, `MaxTokensPerBrowser` clamp/binding, `EC-MA01` .. `EC-MA12`, malformed-jar `EC16` rows). Zero migrations, zero new packages, no new compiler warnings in touched files.
  - **Implementation notes (deviations from the text below, all within scope):**
    - Pass 2 runs **one** query covering every selector the cache could not settle, the user's own live cached selector included, instead of a separate query for a cached match. Still at most 1 round-trip, and unknown selectors are pruned even on a successful sign-in.
    - Other users' tokens are never pruned during evaluation, even dead ones; they leave the jar when their owner signs in. Unknown selectors (no row) are pruned for any user.
    - A shared jar (more than 1 token) gets cookie expiry `now + EffectiveTrustDurationDays` through `IssuedTrustedDeviceCookieExpiresAt`. A single token keeps the device's `ExpiresAt`, the previous behaviour. `TrustedDeviceExpiresAt` in JSON always stays the signed-in user's absolute device expiry.
    - The cookie is rewritten only when the jar actually changed (dead or malformed tokens removed). A jar holding only other users' live tokens gets no `Set-Cookie`.
    - `TrustedDeviceCookieMutation` lives in `IAuthService.cs`. The existing controller tests now set it through Moq callbacks, and `ECE09_RetrustWithForgedOrForeignCookie` asserts that the foreign token stays in the jar.
  - **Branch:** `step-1-backend-multi-account-trusted-device-jar` (from `feature/mfa-multi-account-trusted-device`)
  - **Target Files:**
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/TrustedDeviceSettings.cs`:
      - Add `MinTokensPerBrowser = 1`, `MaxTokensPerBrowserLimit = 20`, `MaxTokensPerBrowser = 10`, and `EffectiveMaxTokensPerBrowser => Math.Clamp(MaxTokensPerBrowser, MinTokensPerBrowser, MaxTokensPerBrowserLimit)`.
    - `[MODIFY] backend/appsettings.json`:
      - Add `"MaxTokensPerBrowser": 10` under `"TrustedDeviceSettings"`.
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/TrustedDeviceTokenHelper.cs`:
      - Keep `TryParseCookieValue` 100% backward compatible for single tokens.
      - Add `public const char JarSeparator = '~';` (RFC 6265 `cookie-octet`, outside Base64Url).
      - Add `readonly record struct ParsedTrustedDeviceToken(string Selector, string Validator, string RawToken)`.
      - Add `ParseCookieJar(string? rawCookie, int maxTokens, out bool hasMalformed)`:
        - Zero-regex `ReadOnlySpan<char>` split on `~`, validating each segment via `TryParseCookieValue`, deduplicating by selector (keeping the last/newest occurrence), and capping at `maxTokens` (keeping the newest tail entries).
      - Add `FormatCookieJar(IReadOnlyList<ParsedTrustedDeviceToken> entries, int maxTokens)`:
        - Joins entries with `~` (omitting `~` when count is 1, returning `null` when empty).
      - Add pure jar-mutation helpers:
        - `UpsertToken(string? rawCookie, string newCookieValue, int maxTokens, IReadOnlySet<string>? selectorsToRemove = null)` (removes any `selectorsToRemove` + existing entry for the same selector, appends new token at MRU tail, trims oldest entries if over `maxTokens`).
        - `RemoveSelectors(string? rawCookie, IReadOnlySet<string> selectorsToRemove, int maxTokens)` (returns updated jar string, or `null` if empty).
    - `[NEW or MODIFY] backend/Modules/AuthenticationAndCredentials/IAuthService.cs`:
      - Add lightweight `TrustedDeviceCookieMutation` class (`UpdatedCookieValue`, `ExpiresAtUtc`, `ClearCookie`, `HasMutation`) — never serialized into JSON (`SEC-06`).
      - Keep existing signatures backward compatible with optional trailing parameters:
        - `RevokeTrustedDeviceAsync(Guid userId, Guid deviceId, string? ipAddress = null, string? currentDeviceToken = null, TrustedDeviceCookieMutation? cookieMutation = null)`
        - `RevokeAllTrustedDevicesAsync(Guid userId, string? ipAddress = null, string? currentDeviceToken = null, TrustedDeviceCookieMutation? cookieMutation = null)`
    - `[MODIFY] backend/Modules/AuthenticationAndCredentials/AuthService.cs`:
      - Extend `TrustedDeviceEvaluation` with optional `string? UpdatedCookieValue = null` (keeping `Device` and `ClearCookie` properties intact for `TrustedDevicePerformanceTests` reflection!).
      - Refactor `EvaluateTrustedDeviceAsync`:
        - Parse jar via `TrustedDeviceTokenHelper.ParseCookieJar(trustedDeviceToken, _trustedDeviceSettings.EffectiveMaxTokensPerBrowser, out var hasMalformed)`.
        - If 0 valid entries: if `hasMalformed` log `MalformedCookie` and return `Reject` (0 cache lookups, 0 DB queries); else `Ignore`.
        - **Pass 1 (`ITrustedDeviceCache`, `O(k)`, 0 DB queries):** Identify any active cached entry matching `user.Id`; mark revoked/expired entries of `user.Id` for surgical pruning; skip cached foreign users' entries (`CrossUser`).
        - **Pass 2 (Single Batched DB Query):** If no active cached match for `user.Id` and `uncachedSelectors.Count > 0`, fetch all uncached selectors in one query (`_db.TrustedDevices.Where(d => uncachedSelectors.Contains(d.Selector)).ToListAsync()`), warm cache for all returned active rows, negative-cache unknown selectors, and mark unknown/user-revoked/user-expired selectors for surgical pruning (never touching active foreign entries).
        - Validate matched device (current validator or 60s grace window + `MatchesDeviceBinding`); on `TokenMismatch`/`DeviceMismatch`, revoke that device and mark ONLY its selector for pruning.
        - On failure with pruned selectors: if remaining valid entries exist in jar → return `new TrustedDeviceEvaluation(null, ClearCookie: false, UpdatedCookieValue: prunedJar)`; if empty → return `TrustedDeviceEvaluation.Reject` (`ClearCookie: true`).
        - On success: pass `existingJar` + `prunedSelectors` to `CompleteTrustedDeviceLoginAsync`, which rotates `device.Selector` inside the jar (moving to MRU tail, pruning any dead selectors, preserving all other accounts' tokens!) and sets `response.IssuedTrustedDeviceCookieValue = updatedJar` and `response.TrustedDeviceExpiresAt = max(device.ExpiresAt, now.AddDays(trustDays))` (wait: keep `response.TrustedDeviceExpiresAt` as `device.ExpiresAt` for API accuracy and use a dedicated `[JsonIgnore] DateTime? IssuedTrustedDeviceCookieExpiresAt` on `AuthResponseDTO` when multi-account jar needs the 30-day cookie `Max-Age` so `TrustedDeviceExpiresAt` in JSON stays 100% faithful to the signed-in user's absolute `device.ExpiresAt`!).
      - Refactor `AddTrustedDeviceAsync` & `TryRenewExistingTrustedDeviceAsync`:
        - Parse jar to find any valid entry belonging to `user.Id` (renewing in place if found), remove any other stale selectors of `user.Id` present in the jar, and upsert the issued/renewed token into the jar via `TrustedDeviceTokenHelper.UpsertToken(...)` — **preserving all other accounts' tokens**.
      - Refactor `GetTrustedDevicesAsync`:
        - Parse all selectors from the jar into a `HashSet<string>` and set `IsCurrentDevice = currentSelectors.Contains(d.Selector)`.
      - Refactor `RevokeTrustedDeviceAsync` & `RevokeAllTrustedDevicesAsync`:
        - Surgically strip ONLY the revoked selector(s) of `userId` from `currentDeviceToken` and populate `cookieMutation` (`UpdatedCookieValue` if other accounts remain, `ClearCookie = true` if jar is now empty).
    - `[MODIFY] backend/Models/DTOs/AuthResponseDTO.cs`:
      - Add `[JsonIgnore] public DateTime? IssuedTrustedDeviceCookieExpiresAt { get; set; }` so multi-account jar cookie `Max-Age` can cover the newest account's 30-day horizon without altering the signed-in user's `TrustedDeviceExpiresAt` JSON field.
    - `[MODIFY] backend/Controllers/AuthController.cs`:
      - Update `ApplyTrustedDeviceCookie` to use `data.IssuedTrustedDeviceCookieExpiresAt ?? data.TrustedDeviceExpiresAt` when writing `IssuedTrustedDeviceCookieValue`.
      - Update `RevokeTrustedDevice` and `RevokeAllTrustedDevices` to pass `ReadTrustedDeviceCookie()` and `TrustedDeviceCookieMutation`, applying surgical jar update or cookie deletion.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/TrustedDeviceSettingsAndCacheTests.cs` & `TrustedDeviceAuthTests.cs`:
      - Add unit & integration tests covering `EffectiveMaxTokensPerBrowser` clamping, `ParseCookieJar` / `UpsertToken` / `RemoveSelectors` (including malformed segments, duplicates, MRU eviction at cap), and `EC-MA01` .. `EC-MA12`.
  - **Verification:**
    - `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~TrustedDevice|FullyQualifiedName~Mfa|FullyQualifiedName~AccountLockout" --configuration Release`

---

### Phase 3: Frontend Alignment, Regression Suite, Edge-Case Matrix & Performance Benchmarks
- [x] **Step 3: Align Frontend Tests/UX & Run Full Regression, Edge-Case & Performance Verification**
  - **Done (2026-12-09):** committed on `step-2-frontend-alignment-and-full-verification`, merged into `feature/mfa-multi-account-trusted-device`. Backend build **succeeded** (0 errors, no warnings in touched files); full backend suite **2,073 / 2,073 passed** (+4 benchmark cases); frontend **908 / 908 passed (85 files)** (+4 tests); frontend build **succeeded**.
    - **Frontend (`TrustedDevicesCard.test.tsx`, new `multi-account cookie jar` block):** `authCookieConfig` equals `{ baseURL: '', withCredentials: true }`; the exact `authCookieConfig` object goes with every list, remove, revoke-all **and reload** call; the `"This device"` pill shows on each account's own row (`EC-MA08`); after a surgical removal the list reloads while another account still trusts the browser. `TrustedDevicesCard.tsx`, `login.tsx` and `authCookieConfig.ts` needed no change: all trusted-device calls already pass `authCookieConfig`.
    - **Performance (`TrustedDevicePerformanceTests.cs`, 1,000 iterations each):** `ParseCookieJar` + `UpsertToken` with 10 accounts (11th evicts the oldest; jar 669 chars + 23-byte name = 692 B): p50 **23.7 µs** (budget < 50 µs). Multi-account cache-first rejection, 10-token jar with 9 live foreign tokens, disposed `DbContext` so **0 DB queries**: revoked p50 **20.2 µs**, expired **19.6 µs**, crossUser **17.5 µs** (budget < 500 µs); revoked/expired prune only the user's selector and keep the cookie, crossUser leaves the jar untouched. Existing benchmarks still pass: token crypto 5.8 µs, Client Hints 0.4 µs, grace window 3.6 µs, single-token cache-first 5.4–7.8 µs, no-cookie mean 3.8 µs.
    - **Small optimisation:** `ParseCookieJar` reuses each valid segment's string as `RawToken` instead of rebuilding it, so each token allocates one string fewer and the output is identical. The parse+upsert p50 dropped from 30.0 µs to 23.7 µs.
    - **Edge cases:** `EC-MA01` .. `EC-MA12` are each covered by passing `ECMA*` tests (Step 2) plus the benchmarks above; the existing `EC-01` .. `EC-18` and `EC-E01` .. `EC-E14` suites are all green in the full run.
  - **Branch:** `step-2-frontend-alignment-and-full-verification` (from `feature/mfa-multi-account-trusted-device`)
  - **Target Files:**
    - `[MODIFY] frontend/src/test/TrustedDevicesCard.test.tsx`:
      - Add regression tests verifying `authCookieConfig` (`baseURL: ''`, `withCredentials: true`) is passed on `GET /api/Auth/trusted-devices`, `DELETE /api/Auth/trusted-devices/:id`, and `POST /api/Auth/trusted-devices/revoke-all` so the multi-account cookie jar is always sent and surgically updated.
    - `[MODIFY] backend/Tests/AuthenticationAndCredentials/TrustedDevicePerformanceTests.cs`:
      - Add benchmark for `TrustedDeviceTokenHelper.ParseCookieJar` + `UpsertToken` with 10 accounts (`1,000` iterations, budget `< 0.05 ms` p50).
      - Add benchmark for multi-account cache-first rejection (`10` tokens in jar, `9` foreign + `1` revoked/expired/crossUser, `1,000` iterations, budget `< 0.5 ms` p50 with **0 DB queries**).
      - Re-verify all existing benchmarks (token crypto, Client-Hints parse, grace-window check, no-cookie evaluation).
  - **Edge-Case Verification Matrix (`EC-MA01` .. `EC-MA12`):**

| ID | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| **EC-MA01** | Account A remembers Chrome/Edge → logs out → Account B logs in & remembers same browser → logs out → Account A logs in | Account A skips MFA immediately; rotated jar preserves Account B's token (`S_B.V_B1~S_A.V_A2`) |
| **EC-MA02** | Account B logs back in right after `EC-MA01` | Account B skips MFA immediately; rotated jar preserves Account A's token (`S_A.V_A2~S_B.V_B2`) |
| **EC-MA03** | 3–10 distinct accounts remember the same browser sequentially | All 10 stay remembered; cookie size stays `692 bytes` (`< 4,096 B` RFC 6265bis / Chrome / Edge limit) |
| **EC-MA04** | 11th account remembers a browser at `MaxTokensPerBrowser = 10` | Least-recently-used (oldest) entry is evicted from the jar; newest 10 remain intact; cookie never exceeds size budget |
| **EC-MA05** | Legacy single-token cookie (`S_A.V_A1`, no `~`) logs in | Parses as 1-element jar; skips MFA seamlessly with zero forced re-MFA |
| **EC-MA06** | Account A's device is revoked remotely while Account B is also in the jar; Account A logs in | Account A is prompted for MFA; ONLY `S_A` is pruned from the cookie; Account B's token survives untouched |
| **EC-MA07** | Account B clicks "Remove" or "Revoke All Trusted Devices" on a shared browser | ONLY Account B's selector(s) are stripped from the cookie; Account A's token remains intact (if jar becomes empty, cookie is deleted) |
| **EC-MA08** | Account A & Account B both open `<TrustedDevicesCard />` on the same browser | Both accounts accurately see the `"This device"` pill on their respective device row |
| **EC-MA09** | Account A re-trusts after MFA while `S_A` and `S_B` are in the jar | `S_A` row is renewed in place (no duplicate row, no 5-device cap eviction) and `S_B` is preserved |
| **EC-MA10** | Two Edge tabs for Account A log in simultaneously with a multi-account jar (`S_A.V_A1~S_B.V_B1`) | Tab 2 succeeds via 60s rotation grace window; neither Account A nor Account B is revoked |
| **EC-MA11** | Jar contains a malformed segment alongside a valid token (`bad~S_B.V_B1`), or is entirely malformed (`garbage`) | Valid `S_B` still works and cleans out `bad` on re-emit; entirely malformed cookie clears cookie with **0 cache lookups & 0 DB queries** |
| **EC-MA12** | Account B remembers/logs in 20 days after Account A; Account A's 30-day absolute expiry passes | Account A's server-side `ExpiresAt` is **not** extended (`EC-04`); Account A is prompted for MFA & pruned while Account B stays trusted |

  - **Commands to Run:**
    - `dotnet build backend/Backend.csproj --configuration Release`
    - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
    - `npm --prefix frontend test`
    - `npm --prefix frontend run build`

---

### Phase 4: Archival, Comprehensive Report & Pull Request
- [x] **Step 4: Archive Plan, Write Comprehensive Report & Open PR via `gh`**
  - **Done (2026-12-09):** plan archived to `docs/archived_implementation_plans/`; report written to `docs/reports/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_REPORT.md`; committed on `step-3-archive-report-and-pr`, merged into `feature/mfa-multi-account-trusted-device`, pushed, and the PR to `origin/main` opened with `gh`, with no AI attribution anywhere.
  - **Actions:**
    1. Verify all steps above are checked `[x]` with exact verification metrics.
    2. Move/archive this plan to `docs/archived_implementation_plans/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_PLAN.md`.
    3. Create `docs/reports/MFA_MULTI_ACCOUNT_TRUSTED_DEVICE_PERSISTENCE_REPORT.md` documenting:
       - Root cause summary (`RC-1` .. `RC-4`)
       - Complete list of created and modified files
       - Config & API/cookie contract changes (confirming zero DB migrations and zero new packages)
       - Regression test results (before vs after)
       - Edge-case verification matrix (`EC-MA01` .. `EC-MA12` + `EC-01` .. `EC-18` + `EC-E01` .. `EC-E14`)
       - Performance benchmark results
       - Rollback/backup branch reference (`backup/main-before-mfa-multi-account-trusted-device`)
    4. Push `feature/mfa-multi-account-trusted-device` to `origin`.
    5. Open PR to `origin/main` using `gh pr create` (**strictly zero AI attribution** in commit messages, PR title, or PR body).
