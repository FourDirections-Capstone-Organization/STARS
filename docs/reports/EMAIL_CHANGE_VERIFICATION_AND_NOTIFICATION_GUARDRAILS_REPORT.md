# Report: Email Change Verification & Notification Delivery Guardrails

**Date:** 2026-12-10
**Plan:** `docs/archived_implementation_plans/EMAIL_CHANGE_VERIFICATION_AND_NOTIFICATION_GUARDRAILS_PLAN.md`
**Branch:** `feature/email-change-verification-guardrails` (from `origin/main` at `9770388`; backup: `backup/main-before-email-change-verification-guardrails`)
**PR:** https://github.com/FourDirections-Capstone-Organization/STARS/pull/122

## 1. Summary

1. **Verify-before-switch email change.** When a verified account's email is changed (by a Manager through `PUT /api/User/{id}` or by the owner through `PUT /api/Profile/update-profile`), the verified `Email` stays active. The new address is stored in `PendingEmail` and becomes the login address only after the owner opens a single-use, 24-hour, SHA-256-hashed link sent to it. The old address gets a security alert when the change is requested and again when it completes. Resend and Cancel are supported. Unverified accounts (onboarding typo fixes) still update `Email` directly and get a fresh link.
2. **Verified-only notification email.** `NotificationService` (single and bulk) and `OverdueCheckService` send email only when `IsEmailVerified && !IsDeactivated && !IsArchived`. In-app notifications are unchanged.
3. **Fullstack alignment.** `pendingEmail` and `pendingEmailRequestedAt` ride on the existing `UserResponseDTO` and `AuthResponseDTO`, so the UIs show the pending state with no extra request. All Manager and self-service profile views keep the verified email until confirmation.

## 2. Root causes (from the plan audit)

| # | Cause | Fix |
| :-- | :-- | :-- |
| G-1 | `UserService.UpdateAsync` overwrote `Email` and cleared `IsEmailVerified` at once, locking the user out and destroying the verified address on a typo. | `PendingEmail` flow; `Email` is swapped only in `EmailVerificationService.VerifyEmailAsync`. |
| G-2 | `NotificationService` emailed any address regardless of verification or account state. | Verified/active guard on the existing projection. |
| G-3 | `OverdueCheckService` loaded tracked `User` entities and emailed every recipient. | `AsNoTracking` scalar projection with the guard applied in the database query. |
| G-4 | The unverified new email was synced to FOMS immediately. | FOMS is synced only after verification completes. |
| G-5 | Five UI flows overwrote the shown email and toasted "updated successfully". | Server response is the source of truth; shared pending notice with Cancel (and Resend for Managers). |

## 3. Files

**Backend, modified:** `Controllers/ProfileController.cs`, `Controllers/UserController.cs` (adds `DELETE /api/User/{id}/pending-email`), `Data/AppDbContext.cs`, `Data/DatabaseStartupDdl.cs`, `Migrations/AppDbContextModelSnapshot.cs`, `Models/User.cs`, `Models/DTOs/{AuthResponseDTO,EmailVerificationDTO,UserResponseDTO}.cs`, `Modules/AuthenticationAndCredentials/AuthService.cs`, `Modules/Email/{EmailBackgroundQueue,EmailBackgroundWorker,EmailService,IEmailService}.cs`, `Modules/AuthenticationAndCredentials/EmailVerificationService.cs`, `Modules/Notifications/{NotificationService,OverdueCheckService}.cs`, `Modules/UserAccountManagement/{IUserService,UserService}.cs`.
**Backend, new:** migration `20261210070410_AddPendingEmailChange` (+ designer), `Tests/UserAccountManagement/EmailChangeVerificationAndNotificationGuardrailTests.cs` (27 tests). `NotificationServiceOptimizationTests` now seeds its recipients as verified.
**Frontend, modified:** `EmployeeDetailPanel.tsx`, `SystemAdmin_Dashboard.tsx`, `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx`, `email_verification_page.tsx`.
**Frontend, new:** `components/PendingEmailNotice/` (tsx + css), `utils/pendingEmail.ts`, `test/PendingEmailChange.test.tsx` (12 tests).
**Docs:** the plan (archived) and this report.

## 4. Verification results

| Suite | Result |
| :-- | :-- |
| Backend `dotnet test` (full) | **2,156 passed, 0 failed** |
| `DatabaseStartupDdlUserColumnsTests`, `EmailVerificationTests`, `NotificationCreationTests`, `EscalationRecipientTests`, `OverdueDetectionTests`, `UserSecurityTests`, new guardrail suite | **68 passed, 0 failed** |
| Frontend `npm test` (full) | **953 passed, 1 failed** (of 954) |
| `npm run build` | Succeeds |
| `tsc --noEmit` | 223 errors, all pre-existing (236 before this work); none in new code |

The single frontend failure is `AnnouncementExpiryAndArchive.test.tsx` â€º "Expiry Date must not precede the Effective Date". It hardcodes `2026-12-10T10:00` as a future date, so it has failed on every run since that time passed. It is unrelated to this change and was left alone.

### Edge cases

| EC | Covered by | Result |
| :-- | :-- | :-- |
| EC-1 Verified self-service change | `VerifiedSelfServiceChange_KeepsEmail_SetsPending_QueuesLinkAndAlert_NoFomsSync` | Pass |
| EC-2 Verified Manager change, no FOMS sync | `VerifiedManagerChange_HoldsPending_AlertNamesManager` (+ EC-1 test asserts no FOMS call) | Pass |
| EC-3 Notifications route only to verified `Email` while pending | `SendNotificationAsync_WhilePending_EmailsOnlyTheVerifiedAddress`, `OverdueCheck_EscalatesOnlyToVerifiedActiveAddresses_NeverPending` | Pass |
| EC-4 Unverified/deactivated/archived gate, in-app kept | `SendNotificationAsync_SkipsEmailForUnverifiedDeactivatedOrArchived_ButKeepsInApp`, `SendBulkNotificationAsync_EmailsOnlyVerifiedActiveRecipients_InAppForAll`, overdue test | Pass |
| EC-5 Atomic swap, FOMS sync, alert, no temp password | `VerifyEmailAsync_SwapsPendingIntoEmail_SyncsFoms_AlertsOldEmail_NoCredentials` | Pass |
| EC-6 Replay / concurrency | `VerifyEmailAsync_ReplayedEmailChangeToken_FailsSecondTime` (swap guarded by the existing concurrency token) | Pass |
| EC-7 Superseding pending email | `SecondEmailChange_SupersedesPending_AndInvalidatesFirstLink` | Pass |
| EC-8 Uniqueness vs `Email` and `PendingEmail` | `EmailChange_ToAnotherUsersEmail_IsRejected`, `EmailChange_ToAnotherUsersPendingEmail_IsRejected`, `VerifyEmailAsync_WhenPendingAddressWasClaimedMeanwhile_KeepsOldEmail` | Pass |
| EC-9 Cancel, 403 for third party | `CancelPendingEmail_ByOwner_ClearsStateAndKillsLink`, `..._ByManager_...`, `..._ByThirdParty_Returns403_AndKeepsPending` | Pass |
| EC-10 Unverified typo correction | `UnverifiedAccount_EmailCorrection_UpdatesEmailDirectly_AndSendsVerification` | Pass |

Also covered: onboarding verification still issues credentials, resend (Manager and public) targets the pending address, status reports "Pending Email Change", queue items never print the token, templates HTML-encode input, startup DDL adds the columns and index. Frontend: `PendingEmailChange.test.tsx` covers pending display, Resend, Cancel (and its error path), a full save that keeps the verified email, and the `/verify-email` confirmation.

### Performance

- **No extra query in `NotificationService`:** the guard fields (`IsEmailVerified`, `IsDeactivated`, `IsArchived`) were added to the existing `AsNoTracking` scalar `Select` in both methods (`NotificationService.cs:98-100`, `140-142`); no new round-trip.
- **`OverdueCheckService`:** `AsNoTracking()` plus the `IsEmailVerified && !IsDeactivated && !IsArchived` filter in the SQL `WHERE`, projecting only `Email, FirstName, LastName` (`OverdueCheckService.cs:115-116`). `PasswordHash` and `TotpSecretEncrypted` are no longer loaded there.
- **Non-blocking email:** `UserService` enqueues the verification email and the security alert on `IEmailBackgroundQueue` (`UserService.cs:798-803`). The direct-send branch runs only when no queue is registered.
- **Zero extra frontend requests:** the pending state comes from the existing login, `/me`, profile and save responses. `/me` is called only when no profile is cached or a change is pending, and `DashboardLoadOptimization` FE-4 stays green.
- **Index:** partial expression index `IX_Users_PendingEmail` on `LOWER("PendingEmail") WHERE "PendingEmail" IS NOT NULL`, created by migration SQL and startup DDL.

## 5. Standards alignment

- **OWASP ASVS (email change as an identity mutation):** verify-before-activate with a single-use expiring token, one active request at a time, alerts to both inboxes, password re-authentication kept on self-service.
- **NIST SP 800-63B:** the new contact binding is verified before activation, delivery is throttled (60 s resend cooldown, 24 h expiry), and the old channel is notified.
- **CWE-620 / CWE-287:** ownership of the new mailbox is proven before `Email` changes.
- **CWE-200 / CWE-359, GDPR Art. 5(1)(d) and 32:** operational email goes only to verified, active, non-archived addresses.

## 6. Notes and behaviours worth knowing

- Re-submitting the current or already-pending address changes nothing and sends nothing; Resend (60 s cooldown) re-sends the link.
- Self-service views have Cancel but no Resend: `admin-resend` is Manager-only, and editing the email again re-sends the link.
- `OverdueCheckService.CheckOverdueTasksAsync` became `public` so the guard can be tested directly.
- EF cannot model the expression index, so it exists in migration SQL and startup DDL only, as with `IX_Users_Lower_Email`.
- Fixed along the way: a save error in the Manager's own profile (for example "Email already exists") used to be written to the hidden password gate and now shows on the form.
- The Phase 1 timing flake `KpiReportsIntegrationTests.Perf_SafeFormulaParser_*` did not fail in the final run.
