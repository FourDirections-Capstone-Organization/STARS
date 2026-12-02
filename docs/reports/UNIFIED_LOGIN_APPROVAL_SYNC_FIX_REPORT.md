# Comprehensive Report: Unified Login Approval Sync, Per-Session 15-Minute Idle Timeout & Fullstack Sessions Log

**Date:** 2026-12-02  
**Status:** COMPLETE (Phases 1–6 Complete; Ready for Gated Production Promotion)  
**Archived Plan:** [unified-login-approval-sync-fix.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/unified-login-approval-sync-fix.md)  
**Branches:**
- **STARS:** `fix/unified-login-approval-sync` (branched from `origin/refactoring/bug-fix`, backup `backup/refactoring-bug-fix-before-unified-login-approval-fix`)
- **Capstone-Frontend-Integration:** `fix/unified-login-approval-sync` (branched from `origin/main`, backup `backup/main-before-unified-login-approval-fix`)

---

## 1. Executive Summary

This remediation resolved 7 interconnected root causes (`RC-1` through `RC-7`) across **STARS** (backend + frontend) and **Capstone-Frontend-Integration** (`https://speedex-system.vercel.app/login`):

1. **Unified Login Approval Waiting Flow & Automatic Post-Approval Routing (`RC-1`):** `LoginPage.tsx` now detects `requiresApproval === true` alongside `approvalRequestId` and `approvalToken` (strictly response-driven and optional—DMS-only and FOMS-only logins remain 100% untouched), renders a Speedex-styled **Waiting for Confirmation** view, polls `POST /api/Auth/login-approval/status` every 2000ms, and automatically routes to the STARS Dashboard (or `/portal` for multi-system accounts) upon approval.
2. **Cross-Device Cancellation & Expiry Sync (`RC-2`, `RC-3`, `RC-5`):** Added `POST /api/Auth/login-approval/cancel` with constant-time SHA-256 `approvalToken` verification (`SEC-06`) and `IMemoryCache` eviction (`< 1 ms`). Device 2's **Cancel & Back to Login** button and `pagehide` beacon immediately notify the backend, and Device 1's `SessionTimeoutWatcher` polls adaptively (2000ms while a modal is open, 5000ms idle) with server-synchronized `remainingSeconds` so both devices dismiss/expire in lockstep.
3. **Dedicated Approval Polling Rate Limit (`RC-4`):** Added `ApprovalPollRateLimit` (90 req/min per IP) for `/api/Auth/login-approval/status` and `/api/Auth/login-approval/cancel`, preventing false HTTP 429s behind shared office NAT IPs while keeping `AuthRateLimit` (30 req/min) intact on `/login`.
4. **True Per-Session 15-Minute Idle Timeout Isolation (`RC-6`, `RC-7`):** Background polls (`pending-login-approvals`, `sessions?sinceVersion=`, `sessions/logs?sinceVersion=`) now send `X-Passive-Poll: true` so `SessionTimeoutMiddleware` does not reset `LastActivityAt` for idle devices. `RefreshTokenAsync` checks idle cutoff before refreshing, `useSessionTimeout` skips refresh when idle past 15 minutes, client inactivity logout passes `?reason=inactivity` (recording `"Expired"`), and `useAuthSync` handles `localStorage.clear()` (`e.key === null`).
5. **Fullstack Sessions Activity Log (`AuditLogs`-backed, 0 new tables):** Added paginated `GET /api/Auth/sessions/logs` and the **Session Logs** tab in `SessionsTab` with server-side pagination, search, incremental `sinceVersion` sync, and color-coded event badges.

---

## 2. Root Cause Breakdown & Before-vs-After Flow

| # | Root Cause | Before | After |
| :-: | :--- | :--- | :--- |
| **RC-1** | Unified Login ignored `requiresApproval` | Redirected immediately with empty `authToken: ''`, stranding Device 2 on STARS login | Renders **Waiting for Confirmation** on Unified Login, polls every 2s, auto-routes on `Approved` |
| **RC-2** | No backend cancel endpoint | Device 2 cancel only cleared local React state; Device 1 modal stayed open up to 120s | `POST /api/Auth/login-approval/cancel` revokes & evicts cache immediately |
| **RC-3** | Slow Device 1 modal poll & clock drift | Fixed 5s poll; client-only `expiresAt - Date.now()` countdown | Adaptive 2s poll while modal open; server-synced `remainingSeconds` baseline |
| **RC-4** | Polling shared strict `AuthRateLimit` | 30 req/min limit could 429 behind shared NAT | Dedicated `ApprovalPollRateLimit` (90 req/min per IP) |
| **RC-5** | Stale pending requests & missing `pagehide` | Repeated logins queued multiple modals; tab close left request pending | Supersedes prior pending requests; `pagehide` sends `keepalive` cancel |
| **RC-6** | Passive polls & refresh defeated 15m idle | Background polls & 5m refresh reset `LastActivityAt`; logout lacked `reason=inactivity` | `X-Passive-Poll: true` ignored for activity; idle refresh blocked; `Expired` status recorded |
| **RC-7** | Presence, revocation banner & tab sync gaps | Idle sessions kept user `"Online"`; `session_revoked` showed green banner; `localStorage.clear()` missed | Active check enforces `LastActivityAt >= cutoff`; warning banner shown; `e.key === null` handled |

---

## 3. Complete Inventory of Modified & Created Files

### STARS (`e:\Capstone Project\CAPSTONE-2\STARS`)
- **Backend:**
  - `backend/Controllers/AuthController.cs`
  - `backend/Data/AppDbContext.cs`
  - `backend/Data/DatabaseStartupDdl.cs`
  - `backend/Middleware/SessionTimeoutMiddleware.cs`
  - `backend/Models/DTOs/SessionDTOs.cs`
  - `backend/Modules/AuthenticationAndCredentials/AuthService.cs`
  - `backend/Modules/AuthenticationAndCredentials/IAuthService.cs`
  - `backend/Modules/AuthenticationAndCredentials/ILoginApprovalCache.cs`
  - `backend/Program.cs`
  - `backend/Tests/AuthenticationAndCredentials/MultiSessionApprovalFlowTests.cs`
- **Frontend:**
  - `frontend/src/Pages/login_page/login.tsx`
  - `frontend/src/components/Auth/SessionTimeoutWatcher.tsx`
  - `frontend/src/components/Auth/authRedirect.ts`
  - `frontend/src/components/Auth/useAuthSync.ts`
  - `frontend/src/components/Auth/useSessionTimeout.ts`
  - `frontend/src/components/SessionsTab/SessionsTab.css`
  - `frontend/src/components/SessionsTab/SessionsTab.tsx`
  - `frontend/src/test/ConcurrentSessionHandling.test.tsx`
  - `frontend/src/test/SessionsTab.test.tsx`
  - `frontend/src/utils/statusUtils.ts`
- **Docs:**
  - `docs/archive/plans/unified-login-approval-sync-fix.md` (archived from `docs/UNIFIED_LOGIN_APPROVAL_SYNC_FIX_PLAN.md`)
  - `docs/reports/UNIFIED_LOGIN_APPROVAL_SYNC_FIX_REPORT.md` (this report)

### Capstone-Frontend-Integration (`e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration`)
- `src/hooks/useCentralSessionTimeout.ts`
- `src/pages/LoginPage.css`
- `src/pages/LoginPage.tsx`
- `tests/auth-routing-and-proxy.test.mjs`

---

## 4. Verification Summary (Phase 5)

- **STARS Backend:** `dotnet build backend/Backend.csproj --configuration Release` (0 errors) & `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` (100% pass, 0 failures).
- **STARS Frontend:** `npm --prefix frontend test` (100% pass, 0 failures) & `npm --prefix frontend run build` (0 TypeScript/Vite errors).
- **Capstone-Frontend-Integration:** `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" test` (100% pass, 0 failures) & `npm --prefix "e:\Capstone Project\CAPSTONE-2\Capstone-Frontend-Integration" run build` (0 TypeScript/Vite errors).
- **Security Audit:** `node scripts/generate-security-audit-pdf.mjs` — **21/21 security domains** verified compliant (`SEC-06` constant-time SHA-256 token check on `/login-approval/status` and `/login-approval/cancel`, `SEC-08`, `SEC-09`, `SEC-17`, `SEC-20`, and `ApprovalPollRateLimit`).
- **Performance Benchmark:** `node scripts/perf-test-runner.mjs` — 0 DB queries on idle `pending-login-approvals` and `Pending` `login-approval/status` polling via `IMemoryCache`, `< 1 ms` cache eviction on cancel, and elimination of premature DMS/FOMS companion auth calls during approval-required unified logins.
