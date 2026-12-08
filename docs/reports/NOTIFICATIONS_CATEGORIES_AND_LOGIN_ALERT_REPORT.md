# Notifications Category Alignment, Server-Side Filtering & Multi-Device Login Alerts — Verification Report

**Date:** 2026-12-08  
**Feature Branch:** `feature/notifications-categories-and-login-alerts` (from `origin/main`)  
**Step Branches:** `step-1-backend-notification-categories-and-login-alerts`, `step-2-frontend-notification-filters-and-login-toast`, `step-3-regression-edge-case-and-perf-verification`  
**Plan:** `docs/archived_implementation_plans/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md`  
**Status:** Implemented, tested and verified. No new NuGet or npm packages.

---

## 1. Summary

The Notifications tab filtered and counted only the five rows it had loaded, mixed lossy header data over real server rows, and double-counted unread notifications. Two backend enum values were never emitted, and a new sign-in on one device gave other signed-in devices no notification and no toast.

All three problems are fixed:

1. **Filtering and counts run on the server.** One request, `GET /api/Notification?...&includeCounts=true`, returns the filtered page plus database-wide category, read and unread counts.
2. **Eight canonical categories** map one-to-one to `NotificationType` values that are actually emitted (`PushBack` and the new `Announcement` / `SecurityAlert` are now produced).
3. **Every authorised sign-in** (password, email OTP, authenticator TOTP, trusted device) persists a `SecurityAlert` notification and is announced to the account's other sessions through the existing `GET /api/Auth/ping` poll, answered from `ISessionStateCache` with no database query.

---

## 2. Root Causes Resolved

| ID | Root cause | Resolution |
| :-- | :-- | :-- |
| RC-1 | Client-side filtering over a 5-row page; endpoint accepted one `type` only and returned no counts | `category`, `isRead`, `dateFrom`/`dateTo`, `search` and `includeCounts` applied in SQL; one `GROUP BY (Type, IsRead)` summary |
| RC-2 | `extraNotifications` overwrote real types and double-counted unread; dead `fetchAllNotifications` call on tab open | Prop removed from `NotificationsTab` and all three dashboards; shared mapper keeps the real type; dead fetch removed (3 calls → 1) |
| RC-3 | `PushBack` never emitted; announcements emitted as `TaskAssigned`; no security type | `TaskWorkflowService` emits `PushBack`; `AnnouncementService` emits `Announcement`; `SecurityAlert` added |
| RC-4 | No multi-device sign-in notification or toast | `StageLoginSecurityNotification` in the login `SaveChanges`, `RecordLoginAlert` in the cache, `Ping` + `useSessionTimeout` delivery and toast |
| RC-5 | Missing composite indexes; `MarkAllAsReadAsync` materialised rows | `(RecipientId, CreatedAt DESC)` and `(RecipientId, Type, CreatedAt DESC)` indexes; `ExecuteUpdateAsync` with an InMemory fallback |
| RC-6 | Duplicated hard-coded type arrays in dashboards and header | `notificationMapper.ts` is the single source of truth; header and tab classify identically |

---

## 3. Files

### Backend (Phase 1)

| File | Change |
| :-- | :-- |
| `Models/Enums/NotificationType.cs` | Appended `Announcement = 10`, `SecurityAlert = 11` (existing values unchanged) |
| `Modules/Notifications/NotificationCategoryMapper.cs` | **New.** Category key ↔ types, legacy-row title fallback |
| `Modules/Notifications/INotificationService.cs`, `NotificationService.cs` | Filters, search (100 chars max), summary query, `ExecuteUpdateAsync` mark-all-read |
| `Models/DTOs/NotificationResponseDTO.cs` | `NotificationSummaryDTO`, `NotificationFeedResponseDTO` (same JSON shape plus optional `summary`) |
| `Controllers/NotificationController.cs` | New optional query parameters |
| `Modules/TaskManagement/TaskWorkflowService.cs`, `Modules/Notifications/AnnouncementService.cs` | Emit `PushBack` / `Announcement` |
| `Data/AppDbContext.cs`, `Migrations/*_AddNotificationCategoryIndexes*` | Two composite indexes; idempotent backfill of legacy rework and announcement rows |
| `Modules/AuthenticationAndCredentials/ISessionStateCache.cs` | `LoginAlertEvent`, `RecordLoginAlert`, `GetLatestOtherSessionLoginAlert` (5 per user, 5-minute TTL) |
| `Modules/AuthenticationAndCredentials/AuthService.cs` | `StageLoginSecurityNotification` / `PublishLoginAlert` in all three sign-in routes |
| `Controllers/AuthController.cs` | `Ping` returns `200 { loginAlert }` or `204`, both `no-store, private` |

### Frontend (Phase 2)

| File | Change |
| :-- | :-- |
| `components/NotificationsTab/notificationMapper.ts` | **New.** Types 0–11, categories, `mapApiNotificationToHeaderItem`, refresh event helpers |
| `components/NotificationsTab/NotificationsTab.tsx`, `.css` | Server-side filters and counts, nine sidebar filters, "Review Sessions", security / announcement styling |
| `components/Auth/useSessionTimeout.ts` | `X-Check-Login-Alert` / `X-Last-Login-Alert-Id`, 6 s dismissible warning toast, per-user `localStorage` dedup, cross-tab refresh |
| `Pages/OpAdmin_Dashboard`, `OpEmployee_Dashboard`, `SystemAdmin_Dashboard` | Shared mapper, no `extraNotifications`, `onViewSessions`, refresh on `stars:notifications-updated` |
| `components/notificationTypes.ts` | `'session'` related entity type |

### Tests (Phase 3)

| File | Tests |
| :-- | :-- |
| `backend/Tests/Notifications/NotificationCategoryFilteringTests.cs` | 41 |
| `backend/Tests/AuthenticationAndCredentials/MultiDeviceLoginAlertTests.cs` | 26 |
| `frontend/src/test/NotificationMapper.test.ts` | 30 |
| `frontend/src/test/NotificationsTabServerFilters.test.tsx` | 48 |
| `frontend/src/test/MultiDeviceLoginAlertToast.test.tsx` | 20 |

---

## 4. Test Results

| Suite | Command | Result |
| :-- | :-- | :-- |
| Backend, new tests | `dotnet test --filter "NotificationCategoryFilteringTests\|MultiDeviceLoginAlertTests"` | 67 passed, 0 failed |
| Backend, full | `dotnet test Backend.Tests.csproj` | **1974 passed, 0 failed, 0 skipped** |
| Frontend, new tests | `npx vitest run` on the three new files | 98 passed, 0 failed |
| Frontend, full | `npx vitest run` (Node 22) | **876 passed across 84 files, 0 failed** |
| Frontend build | `npm run build` | Succeeds (only the existing large-chunk notice) |

---

## 5. Edge-Case Coverage

| # | Edge case | Where it is verified |
| :-- | :-- | :-- |
| EC-1 | Match lives on page 4 of the unfiltered feed | `GetByRecipientAsync_MatchOnPageFourOfUnfilteredFeed_IsOnPageOneWhenFiltered`; tab test "shows a match that lives on a later page…" |
| EC-2 | Device B signs in while A and C are signed in | `RealSignIns_DeviceBLogsInWhileAAndCAreSignedIn_OnlyAAndCAreAlerted`; toast test for `200 { loginAlert }` |
| EC-3 | Several tabs on one device | `Ping_SecondTabOfTheSameDeviceThatReportsTheSeenId…`; toast dedup tests (repeat ticks, other tab already showed it) |
| EC-4 | Hidden tab, switched back later | Cache TTL test (4 minutes still delivered, 6 minutes not); no polling while hidden and immediate check on `visibilitychange` |
| EC-5 | Rapid logins from two devices | `Ping_TwoBackToBackSignIns…`; `RealSignIns_RapidLoginsFromTwoDevices…`; bounded 5-item queue under 50 concurrent writes |
| EC-6 | Legacy rework / announcement rows | Mapper title fallback on both sides; migration SQL test |
| EC-7 | Mark-all-read with nothing unread / InMemory | `MarkAllAsReadAsync_WithNothingUnread…`, `…MarksOnlyTheRecipientsUnreadRows` |
| EC-8 | `SESSION_REVOKED` flow | Two tests: modal opens, no login-alert toast, nothing recorded as seen |

Additional negative cases: wrong password and the password-only MFA step create no alert; a failed second factor creates none; the alert is staged in the same save as the session; the newly signed-in session never receives its own alert; a malformed `X-Last-Login-Alert-Id` still delivers; a missing cache or `sid` claim falls back to `204`; unknown `category` is rejected; oversized `search` is truncated.

---

## 6. Performance

| Item | Before | After | Verification |
| :-- | :-- | :-- | :-- |
| HTTP calls on Notifications tab open | 3 | **1** | Tab test asserts a single `GET /api/Notification` and no `unread-count` call |
| Filtered page + summary over 2,400 rows | n/a (client-side, 5 rows) | single filtered page query + one `GROUP BY` | Test bound: under 1.5 s on the EF InMemory provider |
| `MarkAllAsReadAsync` | load every unread row, per-row update | one `UPDATE` (`ExecuteUpdateAsync`) | Test bound: under 3 s for 2,400 rows on the InMemory fallback path |
| `GET /api/Auth/ping` with login-alert check | n/a | **0 database queries** | Controller built with no `DbContext`; 2,000 idle and 2,000 delivering calls each average under 1 ms |
| Feed ordering | sort node | ordered index scan | `(RecipientId, CreatedAt DESC)` and `(RecipientId, Type, CreatedAt DESC)` indexes (migration) |

> The latency bounds above are asserted on the EF InMemory provider, which cannot show PostgreSQL plans or the single-`UPDATE` behaviour. The `ExecuteUpdateAsync` path and the new indexes are applied by the migration and have not been timed against a real PostgreSQL instance in this verification.

---

## 7. Notes

- The sidebar label is `Task Completions` and the card badge is `Completed`, as in the plan's taxonomy table.
- Idle polling cost is unchanged: the login-alert check rides the existing 5 s visible-tab `GET /api/Auth/ping`, adds two request headers, and returns `204 No Content` when nothing is new.
- A burst of sign-ins is announced to other devices as the newest one only; every sign-in is still persisted and visible under **Security & Logins**.
- One backend test (`AiRecommendationServiceTests.GenerateRecommendationAsync_MissingApiKey_FallsBackToManualOverride`) is known to be flaky under parallel runs; it passed in the full run recorded above.
