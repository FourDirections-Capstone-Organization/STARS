# Fix: "Continue to Login" After Email Verification Opens Another Account

**Date:** 2026-12-10
**Pushed to:** `origin/main`, directly as requested
**Backup branch:** `backup/main-before-verify-email-tab-isolation-fix`

## Symptom

1. Sign in as Manager `MGR001` in one tab.
2. Create a new employee account. The new employee opens the verification link from the email, which opens a new tab.
3. On the "Email Verified" page, click **Continue to Login**.

**Expected:** the login form, so the new employee can sign in with the credentials just emailed.
**Actual:** the tab went straight into MGR001's dashboard.

## Root Cause

STARS keeps auth per tab in `sessionStorage`, with `localStorage` as a shared fallback so SSO handoffs and duplicated tabs pick up an existing session. `getTabAuthItem` reads the tab's own value first. If the tab has none, it copies the shared value into the tab.

The verification link opens a fresh tab, which has no session of its own:

- The page's own API call (the axios interceptor attaches the token) and later route checks read `authToken` through `getTabAuthItem`, so the tab adopted MGR001's shared session.
- **Continue to Login** navigates to `/`, and **Back to Login** reloads `/`. `RootRoute` saw a token and a Manager role in the tab and redirected to `/SystemAdmin_Dashboard`.

So a public page acting for one person (the employee being verified) carried over another person's session.

## Fix

| File | Change |
| :--- | :--- |
| `frontend/src/components/Auth/authRedirect.ts` | New `isolateTabFromSharedSession()`: removes any auth keys this tab already copied and marks the tab isolated (`sessionStorage` flag `stars_tab_isolated`). While isolated, `getTabAuthItem` never falls back to `localStorage`. `setTabAuthItem('authToken', …)`, which runs when the tab signs in, ends the isolation, so the tab then behaves normally. |
| `frontend/src/main.tsx` | Isolates the tab at startup when the URL is `/verify-email`, before any route, guard or request reads the shared session. |
| `frontend/src/Pages/email_verification_page/email_verification_page.tsx` | Also isolates the tab before the verification request, so the request never carries another account's token. |
| `frontend/src/test/VerifyEmailTabSessionIsolation.test.tsx` (new) | 5 tests, below. |

What does not change:

- MGR001 stays signed in on their own tab. Only the verification tab's `sessionStorage` is touched; `localStorage` and the server session are left alone, and no logout signal is sent.
- SSO handoff and duplicated-tab behaviour on every other page is unchanged: a fresh tab still adopts the shared session unless it was opened by a verification link.
- No backend changes and no new packages.

## Verification

| Check | Result |
| :--- | :--- |
| New test: "Continue to Login opens the login form, not MGR001's dashboard" | Fails without the fix (reproduces the bug), passes with it |
| `VerifyEmailTabSessionIsolation` + `CrossTabSessionIsolation` + `EmployeeEmailAndCredentials` | 21 / 21 passed |
| `npm test -- --run` (full frontend) | 932 / 933. The one failure is the pre-existing `AnnouncementExpiryAndArchive` › "Expiry Date must not precede the Effective Date", which hardcodes `2026-12-10T10:00` as a future date. It is unrelated. |
| `npm run build` | Success |
| `tsc --noEmit` on touched files | No new errors. The one `authRedirect.ts` error (`allowedSystems` in `IncomingAuthResult`) already exists on `main`. |

Tests added:

1. A fresh tab still adopts the shared session by default (existing behaviour kept).
2. An isolated tab ignores the shared session, while `localStorage` keeps MGR001's.
3. Isolation drops a session the tab had already copied.
4. Signing in on the isolated tab gives it its own session and clears the flag.
5. End to end: with MGR001 signed in on another tab, verify, then click **Continue to Login**. The result is the login form, and MGR001 stays signed in.
