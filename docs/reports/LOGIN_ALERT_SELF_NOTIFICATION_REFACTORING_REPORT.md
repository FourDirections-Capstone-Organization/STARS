# Report: Login Alert Self-Notification Fix, New Sign-In Email & Centralized Email Design

**Date:** 2026-12-10
**Plan:** `docs/archived_implementation_plans/LOGIN_ALERT_SELF_NOTIFICATION_REFACTORING_PLAN.md`
**Branch:** `fix/login-alert-and-centralized-email-dispatch` (from `origin/main` at `ef8a719`; backup: `backup/main-before-login-alert-and-email-centralization`)
**PR:** https://github.com/FourDirections-Capstone-Organization/STARS/pull/124

## 1. Summary

1. **No more self-toast.** A "New sign-in to your account" toast is now produced only for sessions that were already signed in when someone else signed in. The backend snapshots the account's live sessions before the new one joins and stores them on the alert as `TargetSessionIds`. A solo sign-in (no other live session) publishes nothing: no cache write, no `loginAlertId`, no email. The audit row in **Security & Logins** is still written for every sign-in.
2. **Out-of-band email.** When the alert is published, the owner also gets a "New Sign-In to Your Account" email. It is queued on `IEmailBackgroundQueue` (login never waits on SMTP) and only for a verified, active, non-archived account with an address. Content: device, browser / OS, approximate location, IP, UTC time, sign-in method and a "Review Active Sessions" button. No token or password is ever included.
3. **One email layout.** `EmailService.BuildStandardEmailLayout` reproduces the Verify Email design. The verification, email-change, new sign-in, task notification and overdue escalation emails all use it, with every dynamic value HTML-encoded. The batch SMTP path (`EmailBackgroundWorker.BuildContent`) now renders the same HTML for task notifications instead of falling through to raw text.
4. **Frontend.** The login page marks its own `loginAlertId` as seen so sibling tabs of the same browser stay quiet; `bootstrapIncomingAuth` stores the `userId` from the JWT so the seen-key does not switch from `employeeId` to `userId` after `/api/Auth/me`; passive polls omit `X-Check-Login-Alert` on auth-transition routes.

## 2. Root causes resolved

| ID | Cause | Fix |
| :-- | :-- | :-- |
| RC-1 | `PublishLoginAlert` ran on every sign-in, even with no other session. | `PublishLoginAlertAsync` resolves other live sessions first and returns early when there are none. |
| RC-2 | `GetLatestOtherSessionLoginAlert` only compared the source session, so any session created after the alert (for example the one minted by onboarding) received it. | `LoginAlertEvent.TargetSessionIds`; the cache returns an alert only to a session in that set. |
| RC-3 | Seen-key drifted from `employeeId` to `userId` during SSO. | `bootstrapIncomingAuth` decodes and stores `userId` / `accountId`. |
| RC-4 | Login-alert polling ran on login / onboarding routes and the login tab never acknowledged its own alert. | `isAuthTransitionRoute` guard; `markLoginAlertSeen(loginAlertId)` on login completion. |
| RC-5 | No email for a sign-in from another session. | `EmailJobKind.NewSignInSecurityAlert` + `BuildNewSignInAlertEmail`. |
| RC-6 | Duplicated email HTML, unencoded task / overdue emails, raw text on the batch path. | `BuildStandardEmailLayout`, `BuildTaskNotificationEmail`, `BuildOverdueEscalationEmail`, worker wiring. |

## 3. Files

**Backend, modified:** `Models/DTOs/AuthResponseDTO.cs` (`LoginAlertId`), `Modules/AuthenticationAndCredentials/{AuthService,ISessionStateCache}.cs`, `Modules/Email/{EmailService,IEmailService,EmailBackgroundQueue,EmailBackgroundWorker}.cs`.
**Backend tests:** new `Tests/Email/CentralizedEmailLayoutTests.cs` (15 tests); `Tests/AuthenticationAndCredentials/MultiDeviceLoginAlertTests.cs` (solo-login contract updated, 19 new test cases (including 5 theory rows) grouped under target-session scoping, EC-1 to EC-8 and performance); `TrustedDeviceAuthTests.cs` (EC02 counts only MFA code emails).
**Frontend, modified:** `Pages/login_page/login.tsx`, `components/Auth/{authRedirect,useSessionTimeout}.ts`.
**Frontend tests:** `test/MultiDeviceLoginAlertToast.test.tsx` (extended), new `test/LoginAlertSeenKeyStability.test.tsx` (7 tests).
**Docs:** the plan (archived) and this report.

## 4. Verification results

| Suite | Result |
| :-- | :-- |
| Backend `dotnet test` (full) | **2,190 passed, 0 failed** (2,156 before Phase 3; +34 new) |
| `MultiDeviceLoginAlertTests` + `CentralizedEmailLayoutTests` | 60 passed, 0 failed |
| Frontend `npx vitest run` (full) | **983 passed, 1 failed** (of 984) |
| `MultiDeviceLoginAlertToast` + `LoginAlertSeenKeyStability` | 50 passed, 0 failed |
| `npm run build` | Succeeds |

The single frontend failure is `AnnouncementExpiryAndArchive.test.tsx` > "Expiry Date must not precede the Effective Date". It hardcodes `2026-12-10T10:00` as a future date, so it has failed on every run since that time passed. It is unrelated to this change and was left alone.

### Edge cases

| EC | Covered by | Result |
| :-- | :-- | :-- |
| EC-1 Solo sign-in (password, email code, authenticator) | `AssertSoloSignInPublishedNothing` in the four persistence tests, `SoloAuthenticatorSignIn_PersistsTheAuditRowButWarnsNobody`, `SoloSignIns_WriteNothingToTheAlertCacheAndQueueNoEmail` | Pass |
| EC-2 Device A signed in, Device B signs in | `SignInWhileAnotherSessionIsActive_AlertsOnlyThatSession_AndEmailsTheOwnerOnce`, `RealSignIns_DeviceBLogsInWhileAAndCAreSignedIn_OnlyAAndCAreAlerted`, trusted-device variant | Pass |
| EC-3 Onboarding / set-password session | `Onboarding_AfterATemporaryPasswordSignIn_NeverToastsTheNewSession`, `Ping_SessionCreatedAfterTheAlert_IsNotToastedWithAnEarlierSignIn`, frontend route guard tests | Pass |
| EC-4 Same-browser sibling tab | `markLoginAlertSeen` tests (no toast, refresh via `storage` event) | Pass |
| EC-5 Cold session cache | `ColdSessionCache_StillFindsTheSignedInSessionInTheDatabase` | Pass |
| EC-6 Revoked / timed-out / expired sessions | `RevokedTimedOutAndExpiredSessions_AreNotTargetsAndNothingIsPublished`, `LiveSession_NextToDeadOnes_IsTheOnlyTarget` | Pass |
| EC-7 Cascade A, B, C | `CascadeSignIns_AAndBHearAboutC_CHearsAboutNothing` | Pass |
| EC-8 Verified-only email guardrail | `SignInAlertEmail_IsNotQueuedForUnverifiedDeactivatedArchivedOrAddresslessAccounts` (5 rows), `FailingEmailQueue_NeverFailsTheSignIn` | Pass |
| EC-9 Encoding and batch path | `CentralizedEmailLayoutTests` (`<script>` payloads for every template, `Batch_*` tests) | Pass |
| EC-10 SSO `userId` | `LoginAlertSeenKeyStability.test.tsx` | Pass |
| EC-11 `SESSION_REVOKED` flow | Existing `SESSION_REVOKED handling is untouched...` suite, unchanged | Pass |

Notes on test approach: an account with an unverified email cannot sign in, so the verified-only guardrail is tested against `EnqueueNewSignInAlertEmailAsync` directly. The batch-path tests call the worker's private `BuildContent` through reflection and compare it with the single-send rendering.

### Performance

- `Ping` with the 5 retained targeted alerts (6 target ids each) is asserted at under 1 ms per call for both the delivering and the non-target path (5,000 iterations each), with the controller built without a `DbContext`, so any database access would throw.
- Solo sign-ins: asserted zero cache alerts and zero email jobs across five accounts.
- Sign-in with an alert: the email is queued, never sent inline; a queue that throws does not fail the sign-in.
