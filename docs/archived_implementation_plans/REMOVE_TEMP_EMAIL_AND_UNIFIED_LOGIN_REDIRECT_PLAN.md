# Implementation Plan: Remove Change Email (Temp) & Reroute Email Verification Login to Unified Login Portal

> **Status:** COMPLETED — all phases implemented and verified  
> **Scope:**  
> 1. **Remove `Change Email (Temp)` Completely** — Delete all temporary testing backend & frontend artifacts documented in `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` (DTO, service method, controller endpoint, UI state/handlers/button/modal, and temp-only unit tests), then remove the obsolete checklist doc once verified clean.  
> 2. **Reroute Email Verification Login to Unified Login Portal (`Capstone-Frontend-Integration`)** — Update STARS's `/verify-email` page (`Continue to Login` and `Back to Login`) to navigate directly to the Unified Login Portal (`https://speedex-system.vercel.app/login`) via `getCentralLoginUrl()`, warm up the cross-origin connection with a `<link rel="preconnect">` resource hint, and align the backend Welcome/Credentials email (`EmailService.BuildWelcomeEmail`) to link to `AppSettings:CentralLoginUrl` (`https://speedex-system.vercel.app/login`) instead of STARS's standalone login URL.  
> **Zero new NuGet or npm packages.**

---

## Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, both the backup branch and feature branch are created directly from `origin/main` (currently at `bf4e72e`). Each phase is isolated on its own `step-N-*` branch and merged into the feature branch before opening the PR to `origin/main`.

| Repository | Base / Target Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** | `origin/main` | `backup/main-before-remove-temp-email-and-unified-login-redirect` | `fix/remove-temp-email-and-unified-login-redirect` | `step-1-backend-remove-temp-email-and-login-url`, `step-2-frontend-remove-temp-email-and-unified-login-reroute`, `step-3-verification-archive-report-and-pr` |

- **Plan Archive Destination (Post-Verification):** `docs/archived_implementation_plans/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_PLAN.md`
- **Comprehensive Report Destination (Post-Verification):** `docs/reports/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_REPORT.md`

---

## 1. Guardrails & Execution Rules

- **Compact, Optimal, Straightforward Code:** Keep changes strictly scoped to the affected backend services/controllers/configs and frontend auth/verification/admin components. No unnecessary abstractions, no spaghetti code, no new dependencies.
- **Fullstack Alignment:** Both ends of each change stay strictly connected:
  - Removing `PATCH /api/User/{id}/temp-change-email` in the backend is paired with removing all `Change Email (Temp)` state, handlers, button, modal, and tests in `EmployeeDetailPanel.tsx`.
  - Rerouting `Continue to Login` / `Back to Login` on `/verify-email` to `https://speedex-system.vercel.app/login` is paired with updating `EmailService.BuildWelcomeEmail` to emit `AppSettings:CentralLoginUrl` (`https://speedex-system.vercel.app/login`), while preserving `AppSettings:FrontendUrl` (`https://stars-two-chi.vercel.app`) for STARS-hosted `/verify-email` links.
- **Regression, Edge-Case & Performance Verification:**
  - Run full STARS backend test suite (`dotnet test`) and frontend test suite + production build (`npm test`, `npm run build`).
  - Verify all edge cases listed in Phase 3.
  - Measure applicable performance improvements (preconnect hint injection, zero extra API calls on `/verify-email`, and bundle/code reduction from removing temp email UI).
- **3-Failure Stop Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve diagnostics, write a failure report explaining the errors and root cause, and notify the user before retrying.
- **Archival, Reporting & PR Rules:** Once every checkbox across all phases is checked and verified:
  1. Remove `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` (since all temporary items are gone).
  2. Archive this plan to `docs/archived_implementation_plans/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_PLAN.md`.
  3. Write the comprehensive report to `docs/reports/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_REPORT.md` (files created/modified/deleted, root causes, regression/edge-case/performance results, PR URL).
  4. Push the backup branch (`backup/main-before-remove-temp-email-and-unified-login-redirect`) and feature branch to `origin`, then open a PR to `origin/main` via `gh pr create` with **zero AI/Claude attribution** anywhere in commits, PR title, or PR body.

---

## 2. Codebase Analysis & Architecture Audit

### 2.1 Feature 1 — Temporary `Change Email (Temp)` Inventory

Full codebase scan confirmed every occurrence matches `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` with no hidden callers in `api-integration-tests/`, background services, or other UI components:

| Layer | File | Exact Symbols / Lines | Action |
| :--- | :--- | :--- | :--- |
| **Backend DTO** | `backend/Models/DTOs/TempChangeEmailDTO.cs` | `TempChangeEmailDTO` | Delete file |
| **Backend Interface** | `backend/Modules/UserAccountManagement/IUserService.cs` | L19–20 (`TempChangeVerifiedAccountEmailAsync`) | Remove lines |
| **Backend Service** | `backend/Modules/UserAccountManagement/UserService.cs` | L1005–1054 (`#region TEMPORARY_TESTING_EMAIL_CHANGE`) | Remove `#region` block |
| **Backend Controller** | `backend/Controllers/UserController.cs` | L85–104 (`#region TEMPORARY_TESTING_EMAIL_CHANGE`, `PATCH /api/User/{id:guid}/temp-change-email`) | Remove `#region` block |
| **Backend Tests** | `backend/Tests/UserAccountManagement/TempChangeEmailTests.cs` | `TempChangeEmailTests` (entire file) | Delete file |
| **Frontend UI** | `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx` | L925–930 (4 state vars), L1069–1103 (2 handlers), L1520–1531 (`Change Email (Temp)` button), L1953–1986 (`FormModal`). Note: `FormModal` (L590) and `cleanEmail` (L459, L961) are still used by permanent features — keep both imports. | Remove the 4 marked blocks |
| **Frontend Tests** | `frontend/src/test/EmployeeEmailAndCredentials.test.tsx` | L51 (suite title), L92–126 (2 `Change Email (Temp)` tests) | Remove the 2 tests & update suite title; keep all permanent `Resend Credentials`, `Send Verification`, and `VerifyEmail` tests |
| **Tracking Doc** | `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` | Checklist of temp artifacts | Delete after zero-marker verification passes |

### 2.2 Feature 2 — Email Verification → Unified Login Portal Reroute

Tracing the full email verification flow across backend and frontend revealed three places that still point to STARS's standalone login page (`/` or `https://stars-two-chi.vercel.app`) instead of the Unified Login Portal (`Capstone-Frontend-Integration`, deployed at `https://speedex-system.vercel.app/login`):

1. **STARS Frontend — `frontend/src/Pages/email_verification_page/email_verification_page.tsx`:**
   - **Success CTA (L186):** `<button className="ev-btn ev-btn--primary" onClick={() => navigate('/')}>Continue to Login</button>` navigates internally to STARS's `/` login page instead of `getCentralLoginUrl()`.
   - **Error CTA (L255):** `<a href="/" className="ev-btn ev-btn--outline">Back to Login</a>` also links to STARS's `/` login page instead of `getCentralLoginUrl()`.
   - **Existing Infrastructure Already Ready:** `frontend/src/components/Auth/authRedirect.ts` **already** exports `getCentralLoginUrl()` (L182–196), which resolves to `https://speedex-system.vercel.app/login` in production (or a whitelisted `redirect_uri` origin if present, or `http://localhost:5173/login` on localhost) and is already used by `account_locked.tsx`, `main.tsx`, `useAuthSync.ts`, `useSessionTimeout.ts`, and `sessionSuperseded.ts`.
   - **Tab Isolation Preserved:** `isolateTabFromSharedSession()` (commit `bf4e72e`) stays intact so the verification tab never sends another tab's auth token on `/api/email-verification/verify` or `/resend` and never disturbs another tab's session (e.g., the Manager who created the account).
2. **STARS Frontend — `frontend/src/components/Auth/authRedirect.ts` (L182–196):**
   - Add support for an optional `import.meta.env.VITE_CENTRAL_LOGIN_URL` override (validated via `isValidRedirectUrl`) so local developers running STARS on `localhost:5173` and Unified Login on a separate port or Vercel URL can configure it without code changes, while preserving the zero-config default `https://speedex-system.vercel.app/login`.
3. **STARS Backend — `backend/Modules/Email/EmailService.cs` (L23, L34, L109, L128) & `backend/appsettings.json` (L20–22):**
   - `BuildWelcomeEmail(...)` currently writes `You can login at: <a href='{safeFrontendUrl}'>{safeFrontendUrl}</a>`, which links to `https://stars-two-chi.vercel.app` (STARS's own login page).
   - Adding `AppSettings:CentralLoginUrl` (default `"https://speedex-system.vercel.app/login"`) and using it in `BuildWelcomeEmail` ensures that both the **Welcome / Temporary Credentials email** AND the **`/verify-email` page CTAs** send the newly verified employee to the Unified Login Portal, while `AppSettings:FrontendUrl` continues to power STARS-hosted `/verify-email` verification links.

### 2.3 Performance-Optimal Design

| Optimization | Implementation | Impact |
| :--- | :--- | :--- |
| **Native `<a href>` Navigation** | Replace `<button onClick={() => navigate('/')}>` with `<a href={centralLoginUrl} className="ev-btn ev-btn--primary">` (`.ev-btn` already styles `<a>` cleanly). Remove unused `useNavigate` hook from `email_verification_page.tsx`. | Eliminates SPA router transition + JS click-handler indirection; supports native browser link prefetching, middle-click, and URL preview with zero extra code. |
| **Cross-Origin `<link rel="preconnect">` Resource Hint** | On `/verify-email` mount (or verification success), inject a single idempotent `<link rel="preconnect" href={centralOrigin} />` (and clean up on unmount) for the resolved `getCentralLoginUrl()` origin (`https://speedex-system.vercel.app`). | Performs DNS lookup, TCP handshake, and TLS negotiation in parallel while the user reads the "Email Verified!" card (~1–3 s), shaving ~100–300 ms off cross-origin navigation latency when clicking **Continue to Login**. |
| **Dead-Code & State Removal** | Removing 4 `useState` hooks, 2 handlers, 1 modal tree, and 1 backend endpoint + DTO eliminates unused React state allocations, JSX tree overhead in `EmployeeDetailPanel`, and an unnecessary authenticated route in ASP.NET Core routing. | Smaller JS bundle, fewer state slots per `EmployeeDetailPanel` render, and a cleaner attack surface in production. |

```mermaid
flowchart LR
    A["Employee clicks Verify Link<br/>in Verification Email"] --> B["STARS /verify-email?token=...<br/>(Tab Isolated + Preconnect to<br/>speedex-system.vercel.app)"]
    B -->|"POST /api/email-verification/verify"| C["STARS Backend verifies email<br/>& sends Welcome Email with<br/>Unified Login URL"]
    C --> D["STARS /verify-email<br/>Success Card"]
    D -->|"Continue to Login<br/>(warm TLS connection)"| E["Unified Login Portal<br/>speedex-system.vercel.app/login"]
    D -.->|"Error Card: Back to Login"| E
```

---

## 3. Execution Plan (3 Concise Phases)

### Phase 1: Branch Setup, Backend Temp-Email Removal & Unified Login Email Alignment
**Branch:** `step-1-backend-remove-temp-email-and-login-url` (from `fix/remove-temp-email-and-unified-login-redirect`, branched from `origin/main`)

- [x] **1.1** Fetch `origin/main` and create backup branch `backup/main-before-remove-temp-email-and-unified-login-redirect` from `origin/main`.
- [x] **1.2** Create feature branch `fix/remove-temp-email-and-unified-login-redirect` from `origin/main`, then branch `step-1-backend-remove-temp-email-and-login-url`.
- [x] **1.3** Delete `backend/Models/DTOs/TempChangeEmailDTO.cs` and `backend/Tests/UserAccountManagement/TempChangeEmailTests.cs`.
- [x] **1.4** Remove `TempChangeVerifiedAccountEmailAsync` from `backend/Modules/UserAccountManagement/IUserService.cs` (L19–20).
- [x] **1.5** Remove `#region TEMPORARY_TESTING_EMAIL_CHANGE` from `backend/Modules/UserAccountManagement/UserService.cs` (L1005–1054) and `backend/Controllers/UserController.cs` (L85–104).
- [x] **1.6** Add `"CentralLoginUrl": "https://speedex-system.vercel.app/login"` under `AppSettings` in `backend/appsettings.json` and document `AppSettings__CentralLoginUrl` in `.env.example`.
- [x] **1.7** Update `backend/Modules/Email/EmailService.cs` to resolve `_centralLoginUrl` from `AppSettings:CentralLoginUrl` / `AppSettings__CentralLoginUrl` (defaulting to `"https://speedex-system.vercel.app/login"`) and use it in `BuildWelcomeEmail` (`You can login at: ...`), keeping `_frontendUrl` intact for STARS-hosted links.
- [x] **1.8** Update `backend/Tests/Email/EmailServiceTests.cs` (`BuildWelcomeEmail_UsesConfiguredCentralLoginUrl` + default fallback assertion to `https://speedex-system.vercel.app/login`).
- [x] **1.9** Run `dotnet build` and `dotnet test` in `backend/` to verify Phase 1 passes cleanly, commit, and merge `step-1-backend-remove-temp-email-and-login-url` into `fix/remove-temp-email-and-unified-login-redirect`.

---

### Phase 2: Frontend Temp-Email Removal & `/verify-email` Unified Login Reroute
**Branch:** `step-2-frontend-remove-temp-email-and-unified-login-reroute` (from `fix/remove-temp-email-and-unified-login-redirect`)

- [x] **2.1** Branch `step-2-frontend-remove-temp-email-and-unified-login-reroute` from `fix/remove-temp-email-and-unified-login-redirect`.
- [x] **2.2** In `frontend/src/Pages/SystemAdmin_Dashboard/EmployeeDetailPanel/EmployeeDetailPanel.tsx`, remove the 4 temporary blocks:
  - State variables (`showTempEmailModal`, `tempNewEmail`, `tempEmailError`, `savingTempEmail`)
  - Handlers (`handleOpenTempEmailModal`, `handleTempChangeEmail`)
  - `Change Email (Temp)` button in the Email Address row
  - `FormModal` for `"Change Email (Temporary Testing)"`
  - *Done:* the Email Address row is restored to its original single-line form (pre-`7e2a2de`). `FormModal`, `cleanEmail`, `resolveUserId` and `success` are still used by permanent features and were kept.
- [x] **2.3** In `frontend/src/components/Auth/authRedirect.ts`, enhance `getCentralLoginUrl()` to honor an optional `import.meta.env.VITE_CENTRAL_LOGIN_URL` override (when `isValidRedirectUrl` passes), falling back to `http://localhost:5173/login` on localhost and `https://speedex-system.vercel.app/login` in production. Document `VITE_CENTRAL_LOGIN_URL` in `.env.example`.
  - *Done:* resolution order is a whitelisted runtime `redirect_uri` first (existing behaviour), then `VITE_CENTRAL_LOGIN_URL`, then the localhost / production default. Env values are typed `string | boolean` here, so the override is read through a `typeof === 'string'` guard.
- [x] **2.4** In `frontend/src/Pages/email_verification_page/email_verification_page.tsx`:
  - Import `getCentralLoginUrl` from `../../components/Auth/authRedirect` and remove unused `useNavigate`.
  - Compute `centralLoginUrl = getCentralLoginUrl()`.
  - Inject an idempotent `<link rel="preconnect" href={centralOrigin} />` in `document.head` on mount (with cleanup on unmount) to warm DNS/TCP/TLS to the Unified Login Portal while the user reads the confirmation.
  - Replace the success `<button onClick={() => navigate('/')}>Continue to Login</button>` with `<a href={centralLoginUrl} className="ev-btn ev-btn--primary">Continue to Login</a>`.
  - Replace the error `<a href="/" className="ev-btn ev-btn--outline">Back to Login</a>` with `<a href={centralLoginUrl} className="ev-btn ev-btn--outline">Back to Login</a>`.
  - Keep `isolateTabFromSharedSession()` untouched so another tab's session is never adopted or cleared.
  - *Done:* the preconnect is skipped when the portal origin equals the page origin or a matching hint already exists, and cleanup removes only the hint this page added.
- [x] **2.5** Verify `.ev-btn` in `frontend/src/Pages/email_verification_page/email_verification_page.css` renders `<a>` with `display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;` (adjust only if needed so the anchor matches the previous button pixel-for-pixel).
  - *Verified, no CSS change needed:* `.ev-btn` already sets `display: flex` (full-width), centering, `text-decoration: none`, `border: none` and `cursor: pointer`. `global.css` (`@layer base`) supplies `* { box-sizing: border-box }` and `button { font: inherit }`, so the `<a>` and the old `<button>` share the same box model and font.
- [x] **2.6** Update frontend tests:
  - `frontend/src/test/EmployeeEmailAndCredentials.test.tsx`: remove the 2 `Change Email (Temp)` test cases and update the `describe` label; add a regression assertion confirming `Change Email (Temp)` is never rendered even for verified accounts.
  - `frontend/src/test/VerifyEmailTabSessionIsolation.test.tsx`: update the `"Continue to Login"` test to assert it renders a link pointing to `getCentralLoginUrl()` (`https://speedex-system.vercel.app/login` or configured portal URL) instead of STARS's `/` route, does not open `MGR001`'s dashboard, preserves `MGR001`'s `localStorage` session, and also verify the error state's `"Back to Login"` link and `<link rel="preconnect">` injection.
  - *Done:* `VerifyEmailTabSessionIsolation.test.tsx` has a new `Unified Login Portal` suite covering success links for both credential flows, isolation and a single verify call, the API-error and missing-token `Back to Login` links plus resend, preconnect add/remove and no-duplicate behaviour, and untrusted `VITE_CENTRAL_LOGIN_URL` / `redirect_uri` rejection. `EmployeeEmailAndCredentials.test.tsx` has an `it.each` regression check for verified, unverified and archived accounts.
- [x] **2.7** Run `npm test` and `npm run build` in `frontend/`, commit, and merge `step-2-frontend-remove-temp-email-and-unified-login-reroute` into `fix/remove-temp-email-and-unified-login-redirect`.
  - *Result:* affected files 83/83 passed. Full suite: 941/942 passed across 87 files. The only failure is the pre-existing date-bound `AnnouncementExpiryAndArchive` › "Expiry Date must not precede the Effective Date" (hardcoded `2026-12-10T10:00`), which is unrelated to this change. `npm run build` passed. `tsc --noEmit`: 237 errors before and 236 after (pre-existing baseline), 0 new. Committed as `6ab20d4` and merged as `a484a2e`.

---

### Phase 3: Regression, Edge-Case & Performance Verification, Archival, Report & PR
**Branch:** `step-3-verification-archive-report-and-pr` (from `fix/remove-temp-email-and-unified-login-redirect`)

- [x] **3.1** Branch `step-3-verification-archive-report-and-pr` from `fix/remove-temp-email-and-unified-login-redirect`.
- [x] **3.2** Run zero-marker verification across `backend/` and `frontend/src/` confirming **0 matches** for:
  - `TEMPORARY - FOR TESTING ONLY - REMOVE BEFORE PRODUCTION`
  - `TEMPORARY_TESTING_EMAIL_CHANGE`
  - `temp-change-email` / `TempChangeEmail` / `TempChangeVerifiedAccountEmail` / `Change Email (Temp)`
- [x] **3.3** Run full **Backend Regression Suite** (`dotnet test`) and record exact pass/fail counts.
- [x] **3.4** Run full **Frontend Regression Suite** (`npm test`) and **Production Build** (`npm run build`), recording exact pass/fail counts and bundle build status.
- [x] **3.5** Verify all **Edge Cases**:
  - **EC-1 (Removed Endpoint):** `PATCH /api/User/{id}/temp-change-email` no longer exists in controller metadata/routes.
  - **EC-2 (Verified & Unverified Admin UI):** `EmployeeDetailPanel` never renders `Change Email (Temp)` for verified, unverified, or archived accounts, while `Resend Credentials` (verified) and `Send Verification` (unverified) continue working unchanged.
  - **EC-3 (Verification Success → Unified Login):** Clicking verification link with valid token shows `"Continue to Login"` linking directly to `https://speedex-system.vercel.app/login` (not `/`), for both first-time onboarding (`credentialsSent = true`) and email-change re-verification (`credentialsSent = false`).
  - **EC-4 (Verification Error → Unified Login):** Missing/expired/invalid token shows `"Back to Login"` linking directly to `https://speedex-system.vercel.app/login` (not `/`), while resend form continues working.
  - **EC-5 (Cross-Tab Session Isolation):** When a Manager (`MGR001`) is signed in on Tab 1 and an employee opens `/verify-email?token=...` in Tab 2, Tab 2 stays isolated (`getTabAuthItem('authToken') === null`) and Tab 1's `localStorage` session remains untouched.
  - **EC-6 (Open-Redirect Protection):** `getCentralLoginUrl()` rejects untrusted/javascript URLs in `redirect_uri` or `VITE_CENTRAL_LOGIN_URL` via `isValidRedirectUrl()` and safely falls back to the allowed Unified Login URL.
  - **EC-7 (Welcome Email Alignment):** `EmailService.BuildWelcomeEmail` HTML-encodes and links to `AppSettings:CentralLoginUrl` (defaulting to `https://speedex-system.vercel.app/login`) rather than STARS's standalone URL.
- [x] **3.6** Verify **Performance Optimization**:
  - Confirm `<link rel="preconnect" href="https://speedex-system.vercel.app">` is injected once on `/verify-email` mount and removed cleanly on unmount (no duplicate `<link>` tags on re-render).
  - Confirm zero extra network requests are fired by `/verify-email` beyond the single `POST /api/email-verification/verify`.
- [x] **3.7** Delete `docs/TEMPORARY_TESTING_FEATURES_TO_REMOVE.md` (all temporary artifacts removed).
- [x] **3.8** Archive this completed, fully-checked plan to `docs/archived_implementation_plans/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_PLAN.md`.
- [x] **3.9** Write comprehensive implementation & verification report to `docs/reports/REMOVE_TEMP_EMAIL_AND_UNIFIED_LOGIN_REDIRECT_REPORT.md` (listing all created, modified, and deleted files, test counts, edge-case results, and performance checks).
- [x] **3.10** Commit, merge `step-3-verification-archive-report-and-pr` into `fix/remove-temp-email-and-unified-login-redirect`, push backup branch `backup/main-before-remove-temp-email-and-unified-login-redirect` and feature branch to `origin`, and create a PR to `origin/main` via `gh pr create` (with zero AI/Claude references).
