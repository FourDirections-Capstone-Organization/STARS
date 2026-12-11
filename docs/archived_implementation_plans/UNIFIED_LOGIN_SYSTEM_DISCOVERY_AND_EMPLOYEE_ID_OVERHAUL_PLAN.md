# Implementation Plan: Unified Login Identifier-First System Discovery & STARS Employee ID Overhaul

**Status:** COMPLETED (archived)  
**Scope:** Fullstack **STARS** (`backend/` + `frontend/`) and **Capstone-Frontend-Integration** (`src/` + `tests/`).  
**Zero changes required to DMS (`Delivery_System_Capstone`) or FOMS (`FOMS-System-Repository`)** — both systems are already provisioned and expose the M2M existence-check endpoints that STARS already consumes.  
**Zero new NuGet or npm packages. Zero database schema migrations required.**

---

## 1. Problem Statement & Root Cause Analysis

### 1.1 Unified Login Collision & Password-Based System Detection (`Capstone-Frontend-Integration`)
- **Current Behavior (`src/pages/LoginPage.tsx`, L245–516):** When a user submits their Employee ID and password on the Unified Login page, the frontend sequentially probes **STARS → DMS → FOMS** using the submitted password to guess which system owns the account.
- **Root Causes:**
  1. **Cross-System ID Collision (`EMP-001` in both DMS and FOMS):** Because DMS and FOMS both use the `AAA-NNN` (`EMP-001`) ID format, if `EMP-001` exists in both systems and shares the same password (or default password), the sequential fallback logs the user into DMS even when they intended to sign into FOMS.
  2. **STARS Short-Circuit Lockout of Legacy DMS/FOMS Accounts:** If `EMP-001` exists in STARS (STARS-only) AND a separate legacy `EMP-001` exists in DMS/FOMS, STARS returns `STARS_INVALID_CREDENTIALS` and short-circuits fallback, blocking the legacy DMS/FOMS user from logging in.
  3. **Wasted Latency & Auth Load:** Every legacy FOMS login currently incurs up to **3 sequential HTTP round-trips** (STARS PBKDF2 fail → DMS fail → FOMS succeed), tripling login latency and burning auth rate limits on unrelated backends.
  4. **Employee ID Prefix Stripping Bug (`src/utils/auth.ts`, L79–83):** `normalizeEmployeeId()` currently strips `^EMP-` (`id.trim().toUpperCase().replace(/^EMP-/, '')`), which collapses `EMP-001` into `001` and can misclassify distinct accounts during per-tab session isolation checks (`isSameAccount`).

### 1.2 STARS Legacy 4-Digit Employee ID Generation (`STARS`)
- **Current Behavior (`backend/Modules/UserAccountManagement/UserService.cs` L1148–1176 & `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` L810–826, L1239–1271):**
  1. `GenerateEmployeeNumberAsync()` loads **every** `EmployeeNumber` from `Users` into memory (full-table scan), parses pure integers, fills deleted/archived gaps (`while (usedNumbers.Contains(nextNumber)) nextNumber++`), and formats as 4 digits (`"0001"`).
  2. `AddEmployeeModal` displays `Employee ID` as a read-only 4-digit number with no customizable 3-letter prefix, creating a permanent format mismatch against DMS and FOMS (`EMP-001`).
  3. Neither frontend nor backend enforces uppercase canonicalization or `001`-based per-prefix monotonic numbering (`AAA-001`, never `AAA-000`).

---

## 2. Credible Industry Standards & Design References

The refactored architecture is backed by the following established identity, web, and HRIS standards:

| Standard / Source | Principle Applied | How It Shapes This Overhaul |
| :--- | :--- | :--- |
| **Microsoft Entra ID / Auth0 / Okta — Identifier-First & Home Realm Discovery (HRD)** *(Microsoft Learn: Home Realm Discovery; Auth0 Universal Login Identifier First)* | Resolve the target identity realm/system **from the identifier before evaluating credentials**, instead of trying passwords across multiple identity providers. | User enters Employee ID first → STARS backend performs parallel realm discovery across STARS, DMS, and FOMS → dropdown shows only matching systems (full names) → credentials are sent **strictly** to the chosen system. |
| **OWASP Authentication Cheat Sheet & RFC 9110** *(OWASP Foundation)* | Keep identifiers out of URL query logs (`POST` JSON body), enforce sliding-window rate limiting on discovery endpoints, return **zero PII** (no names, emails, roles, or lockout states) from discovery, and keep credential error messages generic. | `POST /api/Auth/discover-systems` is IP rate-limited, returns only `{ key, fullName, authProvider }` tuples (never PII), and never reveals whether a password was right or wrong across systems. |
| **IETF RFC 8265 (PRECIS `IdentifierClass`) & NIST SP 800-63B** | Canonicalize identifiers consistently on **both** registration and authentication before comparison/storage; never apply uppercase complexity rules to passwords, only canonicalize identifiers. | Employee IDs and prefixes are normalized to uppercase ASCII (`Trim().ToUpperInvariant()`) on both client and server; passwords remain untouched. |
| **W3C / MDN HTML Living Standard** *(Constraint Validation API, `autocapitalize`, CSS `text-transform`)* | Combine `autocapitalize="characters"` (mobile virtual keyboards), CSS `text-transform: uppercase` (instant visual feedback), HTML `pattern` (native validation), and synchronous JS `.toUpperCase()` state normalization (physical keyboards with Caps Lock off & clipboard paste). | Guarantees uppercase prefix & Employee ID entry across desktop, mobile, and paste events even when Caps Lock is off. |
| **ISO 30400 / ISO 9001 & Enterprise HRIS Identifier Standards** | Use structured `PREFIX-NNN` (`[A-Z]{3}-[0-9]{3,}`) with hyphen delimiter, zero-padded **1-based** monotonic sequence (`001`, never `000`), and **immutability ("never reuse" retired/archived IDs)** backed by a database `UNIQUE` constraint. | Per-prefix `MAX(suffix) + 1` (minimum `1` → `001`) across all rows including archived users preserves audit trails, lexicographical sorting, and cross-system uniqueness. |

---

## 3. Target Architecture & Performance-Optimal Design

### 3.1 End-to-End Unified Login Flow (Identifier-First System Discovery)

```mermaid
sequenceDiagram
    participant User as Employee (Unified Login)
    participant UI as Capstone-Frontend-Integration (LoginPage)
    participant STARS as STARS Backend (/api/Auth/discover-systems)
    participant DB as STARS PostgreSQL
    participant DMS as DMS M2M (check-employee-exists)
    participant FOMS as FOMS M2M (check-user-exists)

    User->>UI: Types Employee ID (auto-uppercased, 300ms debounce)
    UI->>STARS: POST /api/Auth/discover-systems { identifier }
    alt Cache Hit (30s IMemoryCache)
        STARS-->>UI: <1ms cached systems list
    else Cache Miss (Parallel Task.WhenAll, 3.5s per-probe timeout)
        par Parallel Realm Discovery
            STARS->>DB: Indexed AsNoTracking projection (EmployeeNumber/Email)
            STARS->>DMS: GET /api/integration/stars/check-employee-exists
            STARS->>FOMS: GET /api/integration/stars/check-user-exists
        end
        STARS-->>UI: { systems: [{ key, fullName, authProvider }], degraded }
    end

    alt 1 System Found
        UI->>UI: Auto-select that system (0 extra clicks)
    else 2-3 Systems Found
        UI->>User: Show dynamic dropdown with full system names
        User->>UI: Selects target system (STARS / DMS / FOMS)
    else Discovery Degraded / Offline
        UI->>User: Fallback dropdown with all 3 systems (never locks user out)
    end

    User->>UI: Enters Password & clicks Sign In
    alt Selected = STARS OR authProvider = STARS
        UI->>STARS: POST /api/Auth/login (with credentials: 'include')
        Note over UI,STARS: Enforces STARS MFA, Trusted Device, Lockout, Onboarding, Privacy
        STARS-->>UI: JWT + AllowedSystems -> Routes directly to chosen system (or /portal on return)
    else Selected = DMS (authProvider = DMS)
        UI->>DMS: POST /api/auth/login (STRICTLY DMS only)
        DMS-->>UI: DMS JWT -> Direct to DMS Dashboard
    else Selected = FOMS (authProvider = FOMS)
        UI->>FOMS: POST /api/auth/login (STRICTLY FOMS only)
        FOMS-->>UI: FOMS JWT -> Direct to FOMS Dashboard
    end
```

### 3.2 How `authProvider` Resolves Every Collision Scenario Cleanly

| Scenario | STARS DB (`Users`) | DMS M2M | FOMS M2M | Dropdown Options Returned | Auth Target When Selected |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Legacy `EMP-001` in DMS + FOMS (not in STARS)** | Not found | `true` | `true` | `Delivery Management System`, `Financial Operations Management System` | Strictly DMS or strictly FOMS (zero cross-talk even with identical passwords) |
| **2. `EMP-001` in STARS (`STARS`-only) + legacy `EMP-001` in DMS & FOMS** | Found (`AllowedSystems="STARS"`) | `true` | `true` | All 3 full names (`STARS`→`authProvider:STARS`, `DMS`→`authProvider:DMS`, `FOMS`→`authProvider:FOMS`) | Picking STARS hits STARS; picking DMS hits DMS; picking FOMS hits FOMS |
| **3. STARS-provisioned multi-system `MGR-001` (`AllowedSystems="STARS,DMS,FOMS"`)** | Found (`STARS,DMS,FOMS`) | `true` | `true` | All 3 full names (all `authProvider:STARS`) | Authenticates via STARS (preserving MFA, lockout, onboarding, password sync), then routes directly into the selected system (with `/portal` retained for multi-system switching on return) |
| **4. STARS-provisioned single-system `CRD-001` (`AllowedSystems="STARS"`)** | Found (`STARS`) | `false` | `false` | 1 system (`Speedex Tasks Allocation and Review System`) — **auto-selected** | Strictly STARS (zero extra clicks) |
| **5. Legacy 4-digit STARS user (`0000`, `0001`)** | Found | `false` (or `true` for `0000`) | `false` (or `true` for `0000`) | Superadmin `0000` shows all 3 (`authProvider:STARS`); `0001` shows its allowed system(s) | Full backward compatibility |

### 3.3 STARS Employee ID Standard (`AAA-NNN`)
- **Format:** `^[A-Z]{3}-[0-9]{3,}$` (e.g., `EMP-001`, `MGR-001`, `CRD-002`, expanding naturally to `EMP-1000` past 999).
- **Prefix:** 3 customizable uppercase ASCII letters (`A–Z`). Default: `EMP` (with quick-fill role suggestions optional, while allowing any custom 3-letter prefix).
- **Sequence:** Per-prefix 1-based monotonic auto-increment (`MAX(numeric_suffix) + 1`, minimum `1` → `001`, never `000`). Includes archived/deactivated rows so retired IDs are never reused.
- **Query Optimization:** Uses prefix-filtered index lookup (`u.EmployeeNumber.StartsWith($"{prefix}-")`) with `AsNoTracking()` instead of loading the entire `Users` table into memory.
- **Cross-System Awareness:** `RegisterAsync` continues running parallel DMS/FOMS uniqueness checks when targeting DMS/FOMS, and normalizes `dto.EmployeeNumber = dto.EmployeeNumber.Trim().ToUpperInvariant()` before validation and persistence.

### 3.4 Performance Optimization Summary

| Area | Before | After | Expected Impact |
| :--- | :--- | :--- | :--- |
| **Unified Login Network Hops** | Up to 3 sequential `POST` login calls (STARS → DMS → FOMS) with wasted PBKDF2 work | **1 targeted `POST` login call** strictly to the selected system | **Up to 66% faster login** for DMS/FOMS accounts; zero wrong-system lockout strikes |
| **System Discovery Latency** | N/A (didn't exist) | Parallel `Task.WhenAll` (3.5s per-probe cap) + **30s `IMemoryCache`** (`ISystemDiscoveryCache`) + **300ms frontend debounce** & 30s client `Map` cache | **< 1 ms** on cache hit; bounded latency on cold companion backends; zero wasted calls while typing |
| **Email Discovery Skip** | N/A | Skips DMS M2M probe when identifier contains `@` (unless STARS resolves an `EmployeeNumber`) | **33% fewer outbound M2M calls** for email logins |
| **STARS Next Employee ID Query** | Full-table scan (`_db.Users.Select(u => u.EmployeeNumber).ToListAsync()`) + O(N) gap loop | Prefix-filtered index range scan (`StartsWith("{PREFIX}-")`) + `AsNoTracking()` | **O(K_prefix)** instead of **O(N_total)**; scales cleanly with thousands of users |

---

## 4. Repository, Backup & Branch Mapping

> [!IMPORTANT]
> **MANDATORY BACKUP REMINDER:** Because this is a major overhaul touching authentication and identity generation across **two** repositories, create and push backup branches from `origin/main` in **BOTH** `STARS` and `Capstone-Frontend-Integration` before writing a single line of code.

| Repository | Local Path | Base / Production Branch | Backup Branch (from `origin/main`) | Feature Branch (from `origin/main`) | Step Branches (from Feature Branch) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **STARS** | `c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS` | `origin/main` | `backup/main-before-unified-login-discovery-and-id-overhaul` | `feature/unified-login-discovery-and-id-overhaul` | `step-1-stars-backend-system-discovery-and-id-gen`<br>`step-2-stars-frontend-prefix-id-ui`<br>`step-4-stars-verification-archive-report-and-pr` |
| **Capstone-Frontend-Integration** | `c:\Users\mikhj\Documents\CAPSTONE-PROJECT\Capstone-Frontend-Integration` | `origin/main` | `backup/main-before-unified-login-system-discovery` | `feature/unified-login-system-discovery` | `step-3-portal-identifier-first-dropdown-and-strict-routing`<br>`step-5-portal-verification-and-pr` |

- **Plan Archive Destination (Post-Verification):** `STARS/docs/archived_implementation_plans/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_PLAN.md`
- **Comprehensive Report Destination (Post-Verification):** `STARS/docs/reports/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_REPORT.md`

---

## 5. Guardrails & Execution Rules

- **Minimal, Optimal, Connected Fullstack Code:** Keep every backend contract (`POST /api/Auth/discover-systems`, `GET /api/User/next-employee-number?prefix=XXX`, `POST /api/User/register`) 1:1 aligned with its frontend callers in STARS and Capstone-Frontend-Integration. Avoid overengineering or unnecessary abstractions.
- **Zero DMS/FOMS Code Changes:** Rely exclusively on existing DMS (`/api/integration/stars/check-employee-exists`, `/api/auth/login`) and FOMS (`/api/integration/stars/check-user-exists`, `/api/auth/login`) endpoints.
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, do not retry in a loop, write a failure diagnostics report in `docs/reports/`, and notify the user so a fresh targeted session can be started.
- **Clean PR & Commit Hygiene:** Open PRs to `origin/main` in both repositories using `gh pr create` with clean engineering language and **zero** AI/Claude attribution anywhere in commits, PR titles, or PR bodies.

---

## 6. Multi-Step Checkable Implementation Plan (5 Concise Phases)

### Phase 0: Dual-Repository Backup & Branch Setup
- [x] **0.1 (STARS)** Fetch latest `origin/main` (`git fetch origin main`). Create and push backup branch `backup/main-before-unified-login-discovery-and-id-overhaul` directly from `origin/main`. Create feature branch `feature/unified-login-discovery-and-id-overhaul` directly from `origin/main`.
- [x] **0.2 (Capstone-Frontend-Integration)** Fetch latest `origin/main` (`git fetch origin main`). Create and push backup branch `backup/main-before-unified-login-system-discovery` directly from `origin/main`. Create feature branch `feature/unified-login-system-discovery` directly from `origin/main`.
- [x] **0.3** Verify clean working tree on both feature branches before starting Phase 1.

---

### Phase 1: STARS Backend — System Discovery Endpoint & Per-Prefix Employee ID Overhaul
**Repo:** `STARS` | **Step Branch:** `step-1-stars-backend-system-discovery-and-id-gen` (from `feature/unified-login-discovery-and-id-overhaul`)

- [x] **1.1 Add Employee ID Format Helper (`backend/Modules/UserAccountManagement/EmployeeNumberHelper.cs`)**
  - Define canonical constants & helpers:
    - `PrefixRegex`: `^[A-Z]{3}$` (3 uppercase ASCII letters).
    - `StructuredIdRegex`: `^[A-Z]{3}-([0-9]{3,})$` with numeric suffix `>= 1` (rejects `*-000`).
    - `NormalizePrefix(string? raw)`: trims, uppercases (`ToUpperInvariant()`), validates 3 ASCII letters (defaults to `"EMP"` when omitted in next-ID lookup).
    - `NormalizeEmployeeNumber(string? raw)`: trims and uppercases (`ToUpperInvariant()`).
    - `TryParsePrefixSequence(string employeeNumber, string prefix, out int sequence)`: extracts positive integer sequence for a given prefix.
- [x] **1.2 Overhaul `GenerateEmployeeNumberAsync(string? prefix = "EMP")` (`IUserService.cs`, `UserService.cs`, `UserController.cs`)**
  - Update `GET /api/User/next-employee-number` to accept `[FromQuery] string? prefix = "EMP"`.
  - Validate `prefix` (return `400 BadRequest` if provided and not 3 ASCII letters `A–Z`).
  - Query `_db.Users.AsNoTracking().Where(u => u.EmployeeNumber.StartsWith(prefixWithDash)).Select(u => u.EmployeeNumber).ToListAsync()` (prefix-filtered index range scan; includes archived/deactivated users so IDs are never reused).
  - Compute `nextNumber = Math.Max(1, maxExisting + 1)` and return `$"{normalizedPrefix}-{nextNumber:D3}"` (e.g., `MGR-001` if none exist; `CRD-002` if `CRD-001` exists; always starts at `001`, never `000`).
- [x] **1.3 Enforce Uppercase & Format Validation in `UserService.RegisterAsync()` (`UserService.cs`)**
  - Normalize `dto.EmployeeNumber = EmployeeNumberHelper.NormalizeEmployeeNumber(dto.EmployeeNumber)` at entry.
  - Validate `EmployeeNumberHelper.IsValidNewEmployeeNumber(dto.EmployeeNumber)` (must match `^[A-Z]{3}-[0-9]{3,}$` with suffix `>= 1`; rejects `*-000`, lowercase bypasses, or invalid characters).
  - Perform case-insensitive duplicate check (`u.EmployeeNumber.ToUpper() == dto.EmployeeNumber`) and catch concurrent `DbUpdateException` unique-index conflicts cleanly with a clear error message.
  - Invalidate `ISystemDiscoveryCache` for the newly registered `EmployeeNumber` and `Email` (and on `UpdateAsync`, `ArchiveAsync`, `DeactivateAsync`, `ActivateAsync`).
- [x] **1.4 Add System Discovery Cache & Service (`ISystemDiscoveryCache.cs`, `AuthService.cs`, `AuthController.cs`, `Program.cs`)**
  - Create lightweight `ISystemDiscoveryCache` / `MemorySystemDiscoveryCache` (backed by `IMemoryCache`, 30-second TTL, keyed by normalized uppercase identifier).
  - Create `DiscoverSystemsRequestDTO` (`Identifier`) and `DiscoverSystemsResponseDTO` (`NormalizedIdentifier`, `Systems: List<DiscoveredSystemDTO>`, `HasCentralAccount`, `Degraded`).
  - Implement `IAuthService.DiscoverSystemsAsync(string identifier, CancellationToken ct)` in `AuthService.cs`:
    - Normalize identifier (`Trim().ToUpperInvariant()` for IDs; `Trim().ToLowerInvariant()` for emails).
    - Return cached response immediately on hit.
    - On cache miss, execute in parallel (`Task.WhenAll`) with a 3.5-second per-probe timeout (`CancellationTokenSource.CreateLinkedTokenSource`):
      1. **STARS DB lookup** (`AsNoTracking` lightweight projection: `EmployeeNumber`, `AllowedSystems`, `Role`).
      2. **DMS M2M probe** (`IDmsIntegrationService.CheckEmployeeExistsInDmsAsync`) — skipped if identifier is an email and STARS found no `EmployeeNumber`.
      3. **FOMS M2M probe** (`IFomsIntegrationService.CheckUserExistsInFomsAsync(email, employeeId)`).
    - Assemble canonical ordered system list (`STARS`, `DMS`, `FOMS`) with full names (`Speedex Tasks Allocation and Review System`, `Delivery Management System`, `Financial Operations Management System`) and accurate `authProvider` (`"STARS"` when included in the STARS user's `AllowedSystems` or superadmin `0000`; `"DMS"` / `"FOMS"` for legacy native or colliding external accounts).
    - Set `Degraded = true` if either DMS or FOMS probe timed out or errored (do not cache degraded results).
  - Expose `POST /api/Auth/discover-systems` on `AuthController` with `[AllowAnonymous]`, `[EnableRateLimiting("AuthRateLimit")]`, and `Cache-Control: no-store`.
  - Register `ISystemDiscoveryCache` as singleton in `Program.cs` and wire `IDmsIntegrationService` / `IFomsIntegrationService` into `AuthService` (nullable/optional constructor params so existing unit tests remain 100% compatible).
- [x] **1.5 Build & Unit-Test Phase 1**
  - Run `dotnet build backend/Backend.csproj` and `dotnet test backend/Tests/Backend.Tests.csproj`.
  - Commit and merge `step-1-stars-backend-system-discovery-and-id-gen` into `feature/unified-login-discovery-and-id-overhaul`.

> [!NOTE]
> **Phase 0–1 execution notes (2026-12-11):**
> - Backups pushed from `origin/main`: STARS `558963f`, Capstone-Frontend-Integration `5925fa1`. Phase 1 committed as `ab19f73` and merged into `feature/unified-login-discovery-and-id-overhaul` (`255b376`, local only until Phase 5.4).
> - **Rate-limit deviation (1.4):** `discover-systems` uses a dedicated `SystemDiscoveryRateLimit` policy (per-IP sliding window, 60/min, no queue) instead of `AuthRateLimit`. `AuthRateLimit` is a shared 30/min bucket also used by `/login` and the MFA endpoints, so debounced lookups while typing would use up the permits a user needs to sign in. On a 429 the portal falls back to listing all 3 systems (Phase 3.2).
> - **Probe timeout (1.4):** the existing DMS/FOMS existence checks take no `CancellationToken` and swallow transport errors, so each probe is bounded by `Task.WhenAny` against a linked-token `Task.Delay` (`AuthService.DiscoveryProbeTimeout`, default 3.5 s, settable in tests). A result whose message says "skipped" or "error" counts as a failed check. A failed check sets `Degraded` only when its answer matters (the system is not already covered by the STARS account); an unconfigured integration is "not found", not degraded.
> - **STARS lookup (1.4):** mirrors `FindUserByIdentifier` (Employee ID, username, or email incl. the auto-corrected email) as an `AsNoTracking` projection and skips archived accounts. For an email, FOMS starts in parallel with the STARS lookup and DMS is probed with the STARS Employee ID only once STARS resolves one.
> - **Next ID (1.2):** the prefix query also matches the lower-case prefix so rows saved before IDs were canonicalized still count. Seeded IDs without a hyphen (`MGR001`, `CRD001`) do not match `MGR-` and coexist.
> - **Cache invalidation (1.3):** after register, update (old and new email), deactivate, activate and archive.
> - **1.5 results:** `dotnet build` clean (0 errors, no new warnings). `dotnet test`: 2,203 / 2,204 passed; the single failure was the known load-sensitive `KpiReportsIntegrationTests.Perf_SafeFormulaParser_*`, which passed when rerun alone. Dedicated test files for this phase are scheduled in Phase 4.1.

---

### Phase 2: STARS Frontend — Customizable Uppercase 3-Letter Prefix & Auto-Increment UI
**Repo:** `STARS` | **Step Branch:** `step-2-stars-frontend-prefix-id-ui` (from `feature/unified-login-discovery-and-id-overhaul`)

- [x] **2.1 Refactor Employee ID Control in `AddEmployeeModal` (`frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`)**
  - Split the `Employee ID` field into a clean, cohesive **Prefix + Auto-Number** compound control:
    - **Editable 3-Letter Prefix input** (`EMP` default):
      - Attributes: `maxLength={3}`, `autoCapitalize="characters"`, `autoComplete="off"`, `spellCheck={false}`, `pattern="[A-Z]{3}"`, `style={{ textTransform: 'uppercase' }}`.
      - Synchronous `onChange` sanitizer: `e.target.value.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 3)` — guarantees uppercase even when Caps Lock is off or when pasting lowercase text.
      - Optional quick-pick prefix chips (e.g., `EMP`, `MGR`, `CRD`, `DSP`, `ENC`, `ACC`, `CRR`) that fill the 3-letter prefix with one click while still allowing any custom 3 letters.
    - **Read-only Auto-Incremented Suffix preview** (`-001`, `-002`, …):
      - When prefix has 3 valid uppercase letters, call `GET /api/User/next-employee-number?prefix=${prefix}` (200ms debounced, `AbortController` to cancel stale calls).
      - Display live preview (e.g., `MGR-001`) and update `infoCard` badge (`Employee #MGR-001`) and `form.employeeNumber`.
      - Remove the legacy `.padStart(4, '0')` logic that forced 4-digit numeric IDs.
  - Disable `Register Employee` submit button until prefix is 3 valid letters and `form.employeeNumber` matches `/^[A-Z]{3}-[0-9]{3,}$/` (and never ends in `-000`).
- [x] **2.2 Ensure Consistent Uppercase Handling in STARS Standalone Login/Search Inputs (If Applicable)**
  - Verify `EmployeeDetailPanel`, `ManageEmployeesTab` search, and STARS standalone login input handle `AAA-NNN` IDs cleanly without assuming 4 digits.
- [x] **2.3 Typecheck, Test & Merge Phase 2**
  - Run `npx tsc --noEmit`, `npm test`, and `npm run build` in `STARS/frontend/`.
  - Commit and merge `step-2-stars-frontend-prefix-id-ui` into `feature/unified-login-discovery-and-id-overhaul`.

> [!NOTE]
> **Phase 2 execution notes (2026-12-11):**
> - **Prefix input (2.1):** has `autoCapitalize="characters"`, `autoComplete="off"`, `spellCheck={false}`, `pattern="[A-Z]{3}"` and CSS `text-transform: uppercase`. The plan's `maxLength={3}` is left off on purpose: browsers cut a paste down to `maxLength` *before* `onChange` runs, so pasting `m1!g2r` would become `M` instead of `MGR`. `sanitizeEmployeeIdPrefix()` (letters only, uppercased, `.slice(0, 3)`) enforces the 3-letter limit for typing and pasting alike.
> - **Next ID fetch (2.1):** `GET /api/User/next-employee-number?prefix=XXX`, debounced 200 ms (on open as well), with an `AbortController` per prefix. Changing the prefix clears `form.employeeNumber` at once, so an ID fetched for another prefix can never be submitted. The response is accepted only if it matches `AAA-NNN`, starts with the current prefix and is not `-000`. On error, a **Retry** link fetches again. The read-only field shows the sequence (`001`), the helper line shows the full ID (`Will be registered as MGR-001`), and the info card title shows `Employee #MGR-001` with the prefix as avatar text. The `.padStart(4, '0')` logic is gone.
> - **Submit gating (2.1):** `isFormValidForRegistration` and `handleSubmit` require a valid 3-letter prefix and `isValidNewEmployeeNumber(form.employeeNumber)` (`^[A-Z]{3}-[0-9]{3,}$`, sequence ≥ 1). The payload sends `employeeNumber` trimmed and uppercased. Quick-pick chips: `EMP`, `MGR`, `CRD`, `DSP`, `ENC`, `ACC`, `CRR`. Changing the prefix away from `EMP` counts as unsaved input for the discard prompt. `sanitizeEmployeeIdPrefix` and `isValidNewEmployeeNumber` are exported for the Phase 4.2 tests.
> - **Other inputs (2.2):** the STARS login field uppercases input that has no `@` (emails are left as typed) and now has `autoCapitalize="characters"`, `spellCheck={false}` and placeholder `e.g. EMP-001`. Forgot-password uppercases its Employee ID field. The backend `FindUserByIdentifier` and `ForgotPasswordAsync` already compare in lowercase, so usernames and legacy IDs still match. The email-verification placeholder now reads `EMP-001`. `EmployeeDetailPanel` and the Manage Employees search and tables need no change: searches use case-insensitive `includes`, lookups use `encodeURIComponent`, and nothing parses an employee number as a number.
> - **2.3 results:** `npx tsc --noEmit`: 222 errors, the same as the `git stash` baseline (all pre-existing, none new). `npx vitest run`: 92 files / 1,016 tests passed. `npm run build`: clean.

---

### Phase 3: Capstone-Frontend-Integration — Dynamic System Dropdown & Strict System Login Routing
**Repo:** `Capstone-Frontend-Integration` | **Step Branch:** `step-3-portal-identifier-first-dropdown-and-strict-routing` (from `feature/unified-login-system-discovery`)

- [x] **3.1 Fix `normalizeEmployeeId()` & Add System Metadata Helpers (`src/utils/auth.ts`)**
  - Update `normalizeEmployeeId()` so it **preserves prefixes** (`id.trim().toUpperCase()`, keeping `isSuperAdmin` → `'0000'`) instead of stripping `^EMP-`, preventing cross-prefix session collisions (`EMP-001` vs `001` vs `MGR-001`).
  - Export canonical full system names map (`SYSTEM_DISPLAY_NAMES`: `STARS` → `Speedex Tasks Allocation and Review System`, `DMS` → `Delivery Management System`, `FOMS` → `Financial Operations Management System`).
- [x] **3.2 Add Discovery Client Utility (`src/utils/systemDiscovery.ts`)**
  - Implement `discoverSystemsForIdentifier(identifier, signal)` calling `POST ${starsCandidate}/api/Auth/discover-systems` (using `getBackendCandidates('stars')` with same-origin proxy first).
  - Include a 30-second in-memory `Map` cache on the client so blur/re-focus or minor edits don't fire redundant network requests.
  - Export pure helper `resolveInitialSystemSelection(systems)` (auto-selects when `systems.length === 1`; leaves unselected/prompted when `systems.length > 1`; falls back to all 3 systems if `degraded` or unreachable).
- [x] **3.3 Overhaul `LoginPage.tsx` & `LoginPage.css` (`src/pages/LoginPage.tsx`, `src/pages/LoginPage.css`)**
  - **Employee ID Input Auto-Capitalization:**
    - Add `autoCapitalize="characters"`, `spellCheck={false}` on the Employee ID field.
    - In `onChange`, if input does NOT contain `@` (not an email address), force `.toUpperCase()` synchronously so typed IDs like `emp-001` or `mgr-001` are always capitalized even without Caps Lock.
  - **Dynamic System Dropdown (Appears After ID Entry):**
    - Debounced (`300ms`) discovery call triggered when `employeeId.trim().length >= 3` (and immediately on mount if loaded from `Remembered ID` or `?id=` query param), with `AbortController` cancellation for stale requests.
    - When `discoveredSystems.length >= 1`: render the **System** `<select>` dropdown showing **full system names**:
      - If 1 system: pre-selected automatically (user can still see which system they're signing into, zero extra clicks).
      - If 2 or 3 systems: show `"Select a system..."` placeholder (requiring explicit selection) with only those 2 or 3 systems listed by full name.
      - If 0 systems found: hide dropdown (or show neutral state) and if user submits, run discovery once synchronously before failing with generic `"Invalid Employee ID or password."`.
      - If discovery is degraded/unreachable: show all 3 systems with a subtle non-blocking hint so login is never blocked.
  - **Strict Selected-System Routing in `handleSubmit()` (Remove Password-Based Fallback Completely!):**
    - Require a selected system before submitting when multiple systems exist.
    - **If `selectedSystem === 'STARS'` OR `selectedOption.authProvider === 'STARS'`:**
      - Authenticate **STRICTLY** via STARS (`POST /api/Auth/login` with `credentials: 'include'` and `fetchWithSameOriginRetry` preserved intact).
      - Pass `selectedSystem` into `PendingMfaChallenge` (when MFA is required) and into `completeStarsLogin()` so post-auth routing enters the **exact chosen system** directly (while keeping `allowedSystems` intact so returning to `/portal` still shows all authorized systems for multi-system accounts!).
      - **NEVER** fall back to DMS or FOMS if STARS rejects the password.
    - **If `selectedSystem === 'DMS'` AND `selectedOption.authProvider === 'DMS'`:**
      - Authenticate **STRICTLY** via DMS (`POST /api/auth/login`, without `credentials: 'include'`).
      - **NEVER** call STARS or FOMS!
    - **If `selectedSystem === 'FOMS'` AND `selectedOption.authProvider === 'FOMS'`:**
      - Authenticate **STRICTLY** via FOMS (`POST /api/auth/login`, without `credentials: 'include'`).
      - **NEVER** call STARS or DMS!
- [x] **3.4 Align `mfaAuthFlow.ts` & `LoginConfirmationPage.tsx` (`src/utils/mfaAuthFlow.ts`, `src/pages/LoginConfirmationPage.tsx`)**
  - Add optional `targetSystem?: 'stars' | 'dms' | 'foms'` to `PendingMfaChallenge` and `completeStarsLogin()` / `finalizeAuthenticatedSession()`.
  - When `targetSystem` is explicitly selected (e.g., a multi-system STARS user chose **Delivery Management System** at login), only authenticate the needed companion token (avoiding unnecessary companion calls) and redirect straight into `targetSystem` after onboarding/privacy checks pass!
  - Preserve `/portal` behavior when multi-system users return from a subsystem (`PortalPage.tsx`).
- [x] **3.5 Build, Test & Merge Phase 3**
  - Run `npm test` and `npm run build` in `Capstone-Frontend-Integration/`.
  - Commit and merge `step-3-portal-identifier-first-dropdown-and-strict-routing` into `feature/unified-login-system-discovery`.

> [!NOTE]
> **Phase 3 execution notes (2026-12-11):**
> - **Commits:** Phase 3 committed as `2c461b1` and merged into `feature/unified-login-system-discovery` (`6c3c1d0`). Both are local only until Phase 5.4.
> - **3.1:** `normalizeEmployeeId()` now returns `id.trim().toUpperCase()` (superadmin still `'0000'`), so `isSameAccount` and the `PortalPage` same-user check treat `EMP-001`, `MGR-001` and `001` as different accounts. `SystemKey` and `SYSTEM_DISPLAY_NAMES` are exported from `auth.ts`.
> - **3.2 (`src/utils/systemDiscovery.ts`):** `discoverSystemsForIdentifier` posts `{ identifier }` to `/api/Auth/discover-systems`, same-origin proxy first. It unwraps the STARS `{ isSuccess, data }` envelope and falls over to the direct URL on a network error, timeout (6 s client cap) or 5xx. A 429 or no reachable candidate returns `degraded: true`. Any other 4xx returns an empty list. Only successful, non-degraded results go into the 30 s `Map` cache. Responses are sanitized: only known keys, one entry per key, canonical `STARS, DMS, FOMS` order, full names from `SYSTEM_DISPLAY_NAMES`, and `STARS` always maps to `authProvider: STARS`. Other exported helpers: `resolveInitialSystemSelection`, `withFallbackSystems`, `resolveAuthProvider`, `formatIdentifierInput` and `normalizeDiscoveryIdentifier`, all ready for the Phase 4.3 tests.
> - **Degraded fallback (3.2/3.3):** instead of replacing the list with all 3 systems, it keeps the systems discovery *did* return (with their real `authProvider`, e.g. `DMS → STARS` for a multi-system account) and adds only the missing ones, each authenticating against itself. A hint explains that the list could not be confirmed. Nothing is pre-selected in this state.
> - **3.3 discovery UI:** the lookup runs 300 ms after the last keystroke once the trimmed ID has ≥ 3 characters (immediately for a remembered or `?id=` ID). A newer keystroke aborts the stale lookup. The dropdown is shown only while its result matches the current input, so a stale selection can never be submitted. A "Checking which systems use this ID..." hint shows while the lookup is pending. If the user submits before the lookup finishes, `handleSubmit` runs it once and then: no systems → generic `Invalid Employee ID or password.`; several → `Please select the system you want to sign in to.`; one → signs in.
> - **3.3 strict routing:** the STARS → DMS → FOMS password fallback, `starsRecognizedFailure` and the `isStarsAttemptWarning` / `isStarsRecognizedErrorCode` short-circuits are gone from `LoginPage`. The helpers stay exported in `rateLimiter.ts`. STARS (`signInWithStars`) keeps `credentials: 'include'`, `fetchWithSameOriginRetry`, MFA, the temporary lockout countdown and the `/locked-account` routing for terminal states, and a STARS rejection is final. DMS-only / FOMS-only accounts go through `loginToDms` / `loginToFoms`, which make no STARS call and send no `credentials: 'include'`. If no STARS candidate answers, the message is "Speedex Tasks Allocation and Review System is temporarily unavailable…". FOMS now gets the same "temporarily unavailable" handling on 5xx that DMS already had.
> - **3.4 target system:** `targetSystem` is carried on `PostLoginContext` (and on `PendingMfaChallenge`, which `LoginConfirmationPage` passes back after verification) rather than as extra positional parameters, so `completeStarsLogin` / `finalizeAuthenticatedSession` keep their signatures. `resolveAllowedTarget` ignores a target the account is not allowed into (superadmin `0000` is allowed everything), and routing then falls back to the old single-system / `/portal` behavior. With a target, only that system's companion token is fetched: DMS for DMS, FOMS for FOMS, none for STARS. This is safe for switching systems from `/portal` later, because the DMS and FOMS frontends both run `sso-exchange` when they receive a STARS token. `allowedSystems` is saved intact, so `/portal` still lists every allowed system on return.
> - **Onboarding / privacy:** these still come first. Neither `OnboardingPage` nor `PrivacyNoticePage` was changed, so after a first-login onboarding or privacy acceptance a multi-system user lands on `/portal` (single-system users go straight to their system, as before). The direct jump into the chosen system applies when neither check is pending.
> - **Superadmin `0000`:** discovery returns all 3 systems with `authProvider: STARS`. Picking one now enters that system directly. `/portal` remains available on return.
> - **Mobile email entry:** `autoCapitalize="characters"` is on the field as the plan requires, so a mobile keyboard may capitalize an email. Discovery lowercases emails and the STARS lookup is case-insensitive, so this has no effect on sign-in.
> - **3.5 results:** `npx tsc --noEmit` clean. `npm run build` clean. `npm test` 99 / 99 passed (baseline 99 / 99). Three source-level assertions that required the removed fallback (`// 2. Fallback…`, `starsRecognizedFailure`, `isStarsRecognizedErrorCode(starsErrorCode)` in `LoginPage`) were rewritten to assert strict routing instead; the full Phase 4.3 test rewrite is still to do. A throwaway behavioral script also checked: discovery parsing and failover, cache hit, degraded merge not cached, 429/unreachable fallback, abort, target-only companion auth, disallowed target ignored, and privacy shown before the target redirect.

---

### Phase 4: Comprehensive Regression, Edge-Case & Performance Testing (Both Repos)
**Repos:** `STARS` (`step-4-stars-verification-archive-report-and-pr`) & `Capstone-Frontend-Integration` (`step-5-portal-verification-and-pr`)

- [x] **4.1 STARS Backend Unit, Edge-Case & Performance Tests (`backend/Tests/`)**
  - Add `EmployeeNumberGenerationTests.cs`:
    - First ID for a new prefix (`MGR` → `MGR-001`, never `MGR-000`).
    - Incrementing existing prefix (`CRD-001` → `CRD-002`; `CRD-001` + `CRD-005` → `CRD-006`, monotonic, never reuses retired/archived gaps).
    - Lowercase prefix normalization (`mgr` → `MGR-001`; `RegisterAsync` with `crd-002` stores `CRD-002`).
    - Rejects invalid prefixes (`AB`, `ABCD`, `12A`, `M-R`), rejects `EMP-000`, rejects non-structured new IDs.
    - Coexists cleanly with legacy 4-digit IDs (`0000`, `0001`).
    - Performance benchmark: seed 2,000 users across prefixes and verify `GenerateEmployeeNumberAsync("MGR")` completes in `< 50 ms`.
  - Add `SystemDiscoveryServiceTests.cs`:
    - `EMP-001` in all 3 systems (legacy DMS + legacy FOMS + STARS-only) → returns 3 systems with exact `authProvider` mapping (`STARS`, `DMS`, `FOMS`).
    - `EMP-002` in 2 systems (DMS + FOMS) → returns only those 2 systems.
    - `MGR-001` provisioned in STARS for `STARS,DMS` → returns 2 systems both with `authProvider = "STARS"`.
    - `CRD-001` in STARS only → returns 1 system (`STARS`).
    - Unknown ID → returns empty `Systems: []`, `Degraded: false`, zero PII.
    - Lowercase input (`emp-001`) normalized to `EMP-001`.
    - DMS/FOMS timeout/error → returns `Degraded: true` and still returns available systems without throwing.
    - Cache hit verification: second call hits `ISystemDiscoveryCache` with 0 DB/M2M calls (`< 2 ms`); `RegisterAsync` invalidates cache.
- [x] **4.2 STARS Frontend Component & Edge-Case Tests (`frontend/src/test/`)**
  - Add `EmployeeIdPrefixGeneration.test.tsx`:
    - Typing lowercase `mgr` into prefix field immediately displays and stores `MGR` and fetches `/api/User/next-employee-number?prefix=MGR` → shows `MGR-001`.
    - Typing non-letters (`m1!g2r`) strips invalid chars and produces `MGR`.
    - Submit remains disabled when prefix has `< 3` letters.
    - Register payload sends uppercase `MGR-001` (never 4-digit padded).
- [x] **4.3 Capstone-Frontend-Integration Tests (`tests/auth-routing-and-proxy.test.mjs`, `tests/tab-isolation-and-sso-handoff.test.mjs`)**
  - Update legacy password-fallback test block to test **Identifier-First System Discovery & Strict Selected-System Routing**:
    - Entering `EMP-001` with 3 systems shows 3 full-name options and requires selection.
    - Entering `EMP-002` with 2 systems shows only those 2 full-name options.
    - Entering `CRD-001` with 1 system auto-selects it.
    - Selecting `DMS` sends credentials **strictly** to DMS (never STARS or FOMS), even on wrong password.
    - Selecting `FOMS` sends credentials **strictly** to FOMS (never STARS or DMS), even on wrong password.
    - Selecting `STARS` preserves `credentials: 'include'`, `fetchWithSameOriginRetry`, MFA, trusted device, and incremental lockout without ever falling back to DMS/FOMS.
    - `normalizeEmployeeId('emp-001')` returns `'EMP-001'` (does not strip `EMP-`); `isSuperAdmin('0000')` stays `true`.
    - Discovery failure/degraded fallback still allows manual selection of all 3 systems.
- [x] **4.4 Full Regression Suites (Both Repos)**
  - STARS Backend: `dotnet test backend/Tests/Backend.Tests.csproj` (0 regressions).
  - STARS Frontend: `npm test` & `npm run build` (0 new regressions, clean build).
  - Capstone-Frontend-Integration: `npm test` & `npm run build` (100% pass, clean build).

> [!NOTE]
> **Phase 4 execution notes (2026-12-11):**
> - **Commits:** STARS `17ff473` on `step-4-stars-verification-archive-report-and-pr`, merged into `feature/unified-login-discovery-and-id-overhaul` (`5c24934`). Capstone-Frontend-Integration `35db342` on `step-5-portal-verification-and-pr`, merged into `feature/unified-login-system-discovery` (`e302710`). All are local only until Phase 5.4. Both step branches stay in use for Phase 5.
> - **4.1 `EmployeeNumberGenerationTests.cs` (45 test cases incl. theory rows):** this file already existed. Its 5 tests checked a private copy of the retired 4-digit gap-filling generator, not production code, and asserted the behavior the plan removes (`0001`, gap filling). They are replaced by tests that call the real `UserService` / `EmployeeNumberHelper`. Covered: plan cases plus archived *and* deactivated rows, legacy lowercase rows (`mgr-007` → `MGR-008`), `EMP-999` → `EMP-1000`, a non-ASCII prefix (`MÜR`), the `RegisterAsync` rejection of `EMP-000` / `0002` / `EMP002` / `EMP-01` / `EM-001` / `EMP-00A`, case-insensitive duplicates, cache invalidation on register, and `UserController.GetNextEmployeeNumber` returning `400` for `AB`. Benchmark: 2,000 users across 5 prefixes, warm call < 50 ms (passes; InMemory provider, so this checks the code path, not PostgreSQL index use).
> - **4.1 `SystemDiscoveryServiceTests.cs` (24 test cases):** plan cases plus superadmin `0000`, legacy `0001` (`STARS,FOMS`), archived STARS account not offered, email identifiers (unknown email skips DMS; STARS email probes DMS with the resolved Employee ID), FOMS `error` / `skipped` messages and a throwing probe counted as degraded, a failed probe for a system STARS already covers *not* degraded, an unconfigured integration as not found, and the controller `Cache-Control: no-store`. The timeout test uses a never-completing DMS task with `DiscoveryProbeTimeout = 200 ms` and checks the result is degraded, keeps STARS + FOMS, and is not cached. For the cache-hit test the STARS row is deleted between calls, so a hit provably skips the DB (0 M2M calls, < 2 ms, same instance returned).
> - **4.2 `EmployeeIdPrefixGeneration.test.tsx` (10 tests):** `AddEmployeeModal` is now exported (one-word change) so it renders alone with a mocked `api`. Covered: plan cases plus the EMP-001 default on open, an existing sequence continuing (`CRD-002`), `-000` server responses rejected with **Retry**, and rapid `MGR`→`CRD` typing never fetching `MGR`. The payload test registers a FOMS-only employee (no department lookup needed) through the password gate and asserts `employeeNumber: 'MGR-001'`.
> - **4.3:** the "Unified Login Subsystem Routing & Fallback Logic" block, which simulated the old fallback in local code, is replaced by **"Identifier-First System Discovery & Strict Selected-System Routing"** (19 tests). These transpile and run the real `systemDiscovery.ts` and the real `loginToDms` / `loginToFoms` (sliced out of `LoginPage.tsx`) against a stubbed `fetch` that records every URL. `handleSubmit` / `signInWithStars` are React state code, so their routing and the STARS safeguards (`credentials: 'include'`, `fetchWithSameOriginRetry`, MFA, trusted device, lockout, no DMS/FOMS calls) are checked against the source. The two remaining fallback simulations are rewritten to assert that a STARS rejection is final. `tab-isolation-and-sso-handoff.test.mjs` gained 6 tests: `normalizeEmployeeId`, `isSuperAdmin('0000')`, `SYSTEM_DISPLAY_NAMES`, and EC-13 (tabs as `EMP-001`/`001` and `EMP-001`/`MGR-001` keep separate sessions and tokens).
> - **4.4 results:** STARS backend `dotnet test` 2,268 / 2,268 (= 2,204 + 69 new − 5 retired). STARS frontend `npx vitest run` 93 files / 1,026 tests (= 1,016 + 10). `npm run build` clean. `npx tsc --noEmit` 222 errors, unchanged and all pre-existing, none in the touched files. Capstone-Frontend-Integration `npm test` 120 / 120 (= 99 − 4 old block + 19 new block + 6 tab-isolation; the 2 rewritten simulations keep their count), `npx tsc --noEmit` and `npm run build` clean. No flaky timing test failed in this run.

---

### Phase 5: Archival, Comprehensive Report & Dual-Repository Production PRs
- [x] **5.1** Verify every checklist item in Phases 0–4 is completed and checked off.
- [x] **5.2** Archive this completed plan from `STARS/docs/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_PLAN.md` to `STARS/docs/archived_implementation_plans/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_PLAN.md`.
- [x] **5.3** Write a comprehensive report to `STARS/docs/reports/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_REPORT.md` documenting all created/modified files across both repos, standards applied, regression/edge-case results, and performance benchmarks.
- [x] **5.4** Push feature branches and backup branches to `origin` in **both** `STARS` and `Capstone-Frontend-Integration`.
- [x] **5.5** Open Pull Requests into `origin/main` in **both** repositories via `gh pr create` (clean engineering description, **zero** AI/Claude references) and record both PR links in the final report.

---

## 7. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| EC-1 | `EMP-001` exists in DMS, FOMS, and STARS (all 3 with the **exact same password**) | Dropdown displays all 3 full system names; selecting FOMS logs strictly into FOMS; selecting DMS logs strictly into DMS; selecting STARS logs strictly into STARS. |
| EC-2 | `EMP-002` exists in DMS and FOMS only (not STARS) | Dropdown displays only `Delivery Management System` and `Financial Operations Management System`; STARS is never called on submit. |
| EC-3 | `CRD-001` exists in STARS only | Dropdown auto-selects `Speedex Tasks Allocation and Review System` (zero extra clicks). |
| EC-4 | User types lowercase `emp-001` or `mgr-001` with Caps Lock off on Unified Login | Input synchronously uppercases to `EMP-001` / `MGR-001` and discovers systems accurately. |
| EC-5 | User types an email (`juan@speedex.com`) on Unified Login | Email is not mangled to uppercase; discovery checks STARS + FOMS (skipping unnecessary DMS call). |
| EC-6 | Multi-system STARS-provisioned user (`MGR-001` with `STARS,DMS,FOMS`) picks `Delivery Management System` at login | Authenticates via STARS (enforcing MFA/lockout/onboarding/privacy), then lands directly in DMS; returning to `/portal` still displays all 3 authorized systems. |
| EC-7 | Legacy 4-digit STARS user (`0000` superadmin or `0001`) logs in | Full backward compatibility; `0000` sees all 3 systems; `0001` logs in normally. |
| EC-8 | DMS or FOMS backend is cold/unreachable during discovery | Discovery returns `degraded: true` within 3.5s without hanging; UI shows all 3 systems in dropdown so the user is never blocked. |
| EC-9 | Manager creates first `MGR` employee in STARS | Typing `mgr` (Caps Lock off) becomes `MGR` and generates `MGR-001` (never `MGR-000`). |
| EC-10 | `CRD-001` exists (even if Archived) and Manager creates another `CRD` employee | Generates `CRD-002` (never reuses archived `CRD-001`). |
| EC-11 | Direct API call to `POST /api/User/register` sends lowercase `mgr-001` or invalid `EMP-000` | `mgr-001` is normalized to `MGR-001`; `EMP-000` is rejected with `400 BadRequest`. |
| EC-12 | Rapid typing in Login ID or Add Employee prefix field | `AbortController` + debounce cancels stale requests; only the latest response updates UI state (no race-condition flicker). |
| EC-13 | Two tabs logged in as `EMP-001` (Tab A) and `001` or `MGR-001` (Tab B) | Fixed `normalizeEmployeeId()` keeps prefixes intact so sessions stay isolated per tab. |
