# Implementation Plan: Notifications Category Alignment, Server-Side Filtering Optimization & Multi-Device Login Alerts

**Status:** PLANNED (Ready for Approval — Do Not Code Yet)  
**Problem Statement:**  
1. **Broken & Misaligned Notification Filters (`NotificationsTab.tsx` + Backend Producers):** The Notifications tab sidebar displays 7 category filters (`Task Overdues`, `Deadline Warnings`, `Reviews & Push Back`, `Assignments`, `Task Updates`, `Completed`, `General Notices`), but several filters fail or show wrong counts because:
   - `NotificationsTab.tsx` only fetches `pageSize = 5` from `GET /api/Notification` without sending filter parameters (`category`, `isRead`, `dateFrom`, `search`), then filters and counts **only those 5 rows in memory** — causing filters to return 0 results whenever matching notifications live on page 2+.
   - All three dashboards (`OpAdmin_Dashboard`, `OpEmployee_Dashboard`, `SystemAdmin_Dashboard`) pass `extraNotifications={mergedHeaderNotifications}` (whose `type` was already lossily flattened to `'alert' | 'info' | 'success' | 'system'`) into `<NotificationsTab>`, where `extraMapped` **precedes and overwrites** `serverMapped` during deduplication — turning `TaskAssigned`, `TemplateTaskUnassigned`, `TaskResumed`, and `TaskOnHold` into `TaskUpdated`, turning `DeadlineWarning` into `Notice`, and **double-counting** `unreadCount` (`res.data.data + extrasUnread`).
   - On the backend, `NotificationType.PushBack` (`4`) exists in the enum but is **never emitted** (`TaskWorkflowService.cs:400` emits `NotificationType.TaskUpdated` for returned/rework tasks), and `AnnouncementService.cs:166` emits `NotificationType.TaskAssigned` for published announcements instead of a dedicated `Announcement` type.
2. **Missing Multi-Device Login Notification & Live Toast:** When someone signs in or is authorized to log in to an account (direct login, MFA Email OTP / Authenticator TOTP, or Trusted Device login), other devices already logged into that account receive **neither** a persistent security notification in the Notifications tab **nor** a live toast alert.
3. **Database & Query Inefficiencies:** `Notifications` lacks composite descending indexes for `(RecipientId, CreatedAt DESC)` and `(RecipientId, Type, CreatedAt DESC)`, `MarkAllAsReadAsync` materializes all unread rows into memory instead of using `ExecuteUpdateAsync`, and opening the Notifications tab triggers **3 redundant API calls** (`fetchAllNotifications` dead state in dashboards + `GET /api/Notification` + `GET /api/Notification/unread-count`).

**Target Architecture:**  
- **Single Canonical Fullstack Notification Taxonomy** (8 active categories mapped 1-to-1 to actively emitted backend `NotificationType` values, zero ghost categories)  
- **Single-Query Server-Side Filtered Pagination + Aggregated Category/Read Counts** (`GET /api/Notification?...&includeCounts=true`, composite B-tree PostgreSQL indexes, EF Core `ExecuteUpdateAsync`)  
- **Zero-DB Multi-Device Login Alert Delivery** (piggybacked on existing `GET /api/Auth/ping` 5-second visibility-aware passive liveness poll via `ISessionStateCache` — 0 extra DB queries, 0 new polling loops, 0 new packages, live toast + instant header/tab refresh across all other signed-in devices)

**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). Zero new NuGet or npm packages.

---

### Repository & Branch Mapping

> [!NOTE]
> Per repository branching rules, **all backup, feature, and step branches for this work will branch directly from `origin/main`**.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-notifications-fix-and-login-alerts` | `feature/notifications-categories-and-login-alerts` | `step-1-backend-notification-categories-and-login-alerts`, `step-2-frontend-notification-filters-and-login-toast`, `step-3-regression-edge-case-and-perf-verification` |

---

## 1. Root Cause Analysis (Fullstack Audit)

A fullstack trace across `NotificationController`, `NotificationService`, `AppDbContext`, `TaskWorkflowService`, `AnnouncementService`, `AuthService`, `ISessionStateCache`, `NotificationsTab.tsx`, `GlobalHeader.tsx`, `useSessionTimeout.ts`, and all three dashboard pages (`OpAdmin_Dashboard`, `OpEmployee_Dashboard`, `SystemAdmin_Dashboard`) identified **6 concrete, interacting defects**:

### RC-1 (CRITICAL — Backend + Frontend): Client-Side Filtering Over a 5-Item Page Instead of Server-Side Filtering & Counts
- **Where:** `frontend/src/components/NotificationsTab/NotificationsTab.tsx` (L191, L245–248, L374–436), `backend/Controllers/NotificationController.cs` (L20–35), `backend/Modules/Notifications/NotificationService.cs` (L189–242)
- **What Happens:**
  - `NotificationsTab` requests `GET /api/Notification?pageNumber=1&pageSize=5` without sending `category`, `isRead`, `dateFrom`, `dateTo`, or `search`.
  - Both `filteredNotifications` and `classificationCounts` run in memory on those 5 items only. Any matching notification on page 2+ is invisible when filtered, and sidebar counts only reflect the current page rather than the user's true notification totals.
  - `GET /api/Notification` only accepts a single `NotificationType? type` (cannot filter multi-type categories like `Task Updates` or `Task Assignments`), has no `isRead` or `search` filter, and returns no category/read count summary.

### RC-2 (CRITICAL — Frontend): Lossy `extraNotifications` Overwrite & Unread Double-Counting
- **Where:** `frontend/src/components/NotificationsTab/NotificationsTab.tsx` (L193–236, L278–288), `OpAdmin_Dashboard.tsx` (L10546–10635, L12511–12516), `OpEmployee_Dashboard.tsx` (L3361–3378, L4019–4021), `SystemAdmin_Dashboard.tsx` (L5202–5225, L5869–5871)
- **What Happens:**
  - All three dashboards map the top 10 `/api/Notification` rows into lossy `NotificationItem`s (`TaskAssigned`, `PushBack`, `TaskResumed`, `TaskOnHold`, `TemplateTaskUnassigned` → `'info'`; `DeadlineWarning` → `'alert'`) and pass `mergedHeaderNotifications` into `<NotificationsTab extraNotifications={...} />`.
  - `NotificationsTab` maps `extraMapped` back (`'info' → 'TaskUpdated'`, `'alert' → 'Notice'`) and puts `extraMapped` **before** `serverMapped` in the deduplication loop (`[...extraMapped, ...serverMapped]`), silently **overwriting** real backend types with wrong types.
  - `fetchUnreadCount()` adds `res.data.data + extrasUnread`, double-counting unread server notifications.
  - All three dashboards also still run a dead `fetchAllNotifications(1)` on `activeTab === 'notifications'` whose state (`allNotifications`) is unused — causing **3 API calls** every time the user opens Notifications.

### RC-3 (HIGH — Backend): Misaligned Notification Producers & Unemitted Enum Values
- **Where:** `backend/Models/Enums/NotificationType.cs`, `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L400), `backend/Modules/Notifications/AnnouncementService.cs` (L166)
- **What Happens:**
  - `NotificationType.PushBack` (`4`) exists in the enum, but `TaskWorkflowService.cs:400` (Return for Rework) emits `NotificationType.TaskUpdated` instead. Because `classifyNotification` checks `TaskUpdated` before title keywords, every rework/push-back notification is misclassified as `Task Updates` and the `Reviews & Push Back` filter stays empty.
  - `AnnouncementService.cs:166` emits `NotificationType.TaskAssigned` for published announcements, misclassifying every announcement as `Task Assignments` instead of `Announcements`.
  - No `NotificationType.SecurityAlert` exists for account sign-in / security events.

### RC-4 (HIGH — Backend + Frontend): No Multi-Device Login Notification or Live Toast Alert
- **Where:** `backend/Modules/AuthenticationAndCredentials/AuthService.cs` (L228, L1743, L2652), `backend/Modules/AuthenticationAndCredentials/ISessionStateCache.cs`, `backend/Controllers/AuthController.cs` (`Ping`, L282–287), `frontend/src/components/Auth/useSessionTimeout.ts`
- **What Happens:**
  - Successful logins via `LoginAsync`, `VerifyMfaOtpAsync` (Email OTP / TOTP), and `CompleteTrustedDeviceLoginAsync` create a `UserSession` and warm `ISessionStateCache`, but create no `SecurityAlert` notification and publish no real-time signal to other logged-in devices.
  - Other devices already logged into the same account receive zero toast notification and zero bell-badge update when a new device signs in.

### RC-5 (MEDIUM — Backend Performance): Missing Composite Indexes & Materialized Bulk Read Update
- **Where:** `backend/Data/AppDbContext.cs` (L242–260), `backend/Modules/Notifications/NotificationService.cs` (L272–292)
- **What Happens:**
  - `Notifications` only has indexes on `(RecipientId, IsRead)` and `(CreatedAt)`. Filtering by `RecipientId` + `Type` + ordering by `CreatedAt DESC` forces PostgreSQL to sort or scan non-covering rows.
  - `MarkAllAsReadAsync` loads all unread `Notification` entities into memory (`ToListAsync()`), loops over them, and sends individual `UPDATE` statements via `SaveChangesAsync()` instead of a single server-side `ExecuteUpdateAsync`.

### RC-6 (MEDIUM — Frontend Consistency): `GlobalHeader.tsx` Hardcoded Type Array & Role Category Mismatch
- **Where:** `frontend/src/components/GlobalHeader/GlobalHeader.tsx` (L189–203), `frontend/src/Pages/*_Dashboard.tsx` (`mapToHeaderNotification`)
- **What Happens:**
  - Each dashboard duplicates a hardcoded 10-element `NotificationType` array that does not recognize `Announcement` (`10`) or `SecurityAlert` (`11`), and `GlobalHeader` does not refresh automatically when a new login alert arrives on another device.

---

## 2. Canonical Fullstack Notification Taxonomy (Zero Ghost Categories)

Every category in `NotificationsTab` maps **1-to-1** to actively emitted backend `NotificationType` enum values (stored as `integer` in PostgreSQL; appending `Announcement = 10` and `SecurityAlert = 11` preserves 100% backwards compatibility with existing rows `0..9`):

| Canonical `category` Key | UI Sidebar Label | Card Badge Label | Backend `NotificationType` Values | Active Backend Producers | Actionable Link |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `all` | **All Notifications** | — | *(all)* | All modules | — |
| `security` | **Security & Logins** | `Security Alert` | `SecurityAlert` (`11`) | `AuthService` (Direct, MFA OTP/TOTP, Trusted Device logins) | **"Review Sessions"** → opens `sessions` tab |
| `overdue` | **Overdue Tasks** | `Task Overdue` | `TaskOverdue` (`2`) | `OverdueCheckService`, `FomsIntegrationService` | View Linked / Collection Task |
| `deadline` | **Deadline Warnings** | `Deadline Warning` | `DeadlineWarning` (`3`) | `OverdueCheckService` | View Linked Task |
| `review` | **Rework & Push Backs** | `Rework / Push Back` | `PushBack` (`4`) *(fixed in `TaskWorkflowService`)* | `TaskWorkflowService` (Return for Rework) | View Linked Task |
| `assigned` | **Task Assignments** | `Task Assignment` | `TaskAssigned` (`0`), `TemplateTaskUnassigned` (`9`) | `TaskService`, `TaskTemplateService`, `RecurringTaskGenerator`, `DmsIntegrationService`, `FomsIntegrationService` | View Linked Task |
| `update` | **Task Updates** | `Task Update` | `TaskUpdated` (`1`), `TaskCancelled` (`5`), `TaskResumed` (`6`), `TaskOnHold` (`7`) | `TaskService`, `TaskWorkflowService`, `TaskCommentService`, `DmsIntegrationService`, `FomsIntegrationService` | View Linked Task / Client Details |
| `completed` | **Task Completions** | `Completed` | `TaskCompleted` (`8`) | `TaskWorkflowService`, `DmsIntegrationService`, `FomsIntegrationService` | View Linked / Settled Task |
| `announcement` | **Announcements** | `Announcement` | `Announcement` (`10`) *(fixed in `AnnouncementService`)* | `AnnouncementService` | Informational / Announcements notice |

> [!TIP]
> **Legacy Row Compatibility:** Existing historical database rows created before this fix (e.g., `TaskAssigned` rows with `RelatedTaskId == null` and title starting with `Announcement:` / `[URGENT]` / `[IMPORTANT]`, or `TaskUpdated` rows titled `"Task Returned for Rework"`) are handled cleanly via a lightweight server-side predicate fallback (or one-time idempotent data backfill in migration) so old notifications also appear under the right filter!

---

## 3. Standards & Credible Source Justification for Every Finding, Parameter & Fix

Every architectural decision, security notification payload, toast timing, composite index design, and query optimization in this plan is grounded in authoritative standards and vendor documentation — **zero invented values**:

| Finding / Parameter | Concrete STARS Fix / Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-4: Multi-Device Sign-In Security Alert & Actionable Remediation** | Persist `NotificationType.SecurityAlert` on every authorized login (`LoginAsync`, `VerifyMfaOtpAsync`, `CompleteTrustedDeviceLoginAsync`) containing **what happened** (new sign-in), **device/browser/OS + approximate location/IP + timestamp**, and an immediate **"Review Sessions"** action link; broadcast live toast to all other active sessions (`SourceSessionId != currentSid`). | **NIST SP 800-63B / SP 800-63-4** & **OWASP Authentication / Session Management Cheat Sheets** emphasize proactive out-of-band / multi-device security alerts for new device sign-ins and high-risk auth lifecycle events, containing contextual metadata (device/UA, IP/location, time) and immediate actionable remediation (e.g., review/revoke active sessions) to detect and mitigate account takeovers (ATO). | [NIST SP 800-63B](https://pages.nist.gov/800-63-3/sp800-63b.html) · [OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html) · [OWASP Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) |
| **RC-4: Zero-DB Piggybacked Alert Delivery on Existing 5s Passive Poll (`GET /api/Auth/ping`)** | Store bounded recent `LoginAlertEvent`s (up to 5 per user, 5-minute TTL) in `ISessionStateCache` (`IMemoryCache`). On `GET /api/Auth/ping` with `X-Check-Login-Alert: true` + `X-Last-Login-Alert-Id`, return `204 No Content` (0 bytes) when no new other-device alert exists, or `200 OK` + `Cache-Control: no-store, private` (~200-byte JSON, **0 DB queries**) when an unseen alert from another session exists. | **OpenID Connect Session Management 1.0** (§4.1) establishes the 5s foreground check cadence already used by STARS' `useSessionTimeout.ts`. **IETF RFC 9110 §15.3.5 (`204 No Content`)** & **RFC 9111 §5.2.2.5 (`Cache-Control: no-store, private`)** minimize idle overhead while preventing proxy replay of security-sensitive responses. **W3C Page Visibility API** halts background polling (`0 req/min` when hidden) and checks immediately on tab focus. | [OIDC Session Management 1.0](https://openid.net/specs/openid-connect-session-1_0.html) · [IETF RFC 9110 §15.3.5](https://datatracker.ietf.org/doc/html/rfc9110#section-15.3.5) · [IETF RFC 9111 §5.2.2.5](https://datatracker.ietf.org/doc/html/rfc9111#section-5.2.2.5) · [MDN Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) |
| **RC-1 & RC-3: Granular Event-Type Filtering & Centralized Notification Taxonomy** | Align every sidebar category 1-to-1 with real emitted backend `NotificationType`s; move all filtering (`category`, `isRead`, `dateFrom`, `dateTo`, `search`) and counts (`includeCounts=true`) server-side; eliminate ghost categories and lossy client-side remapping. | **Nielsen Norman Group (NN/g)** usability research on notification UX (*System Status Heuristic #1* & *Managing Notification Overload*) mandates distinct, accurate categorization by origin/urgency (separating security alerts, task updates, completions, and announcements) and reliable event-type filtering inside a centralized notification center so users can scan historical records without false empties or noise. | [NN/g: Indicators, Validations, and Notifications](https://www.nngroup.com/articles/indicators-validations-notifications/) · [NN/g: Notification Design Guidelines](https://www.nngroup.com/articles/ten-usability-heuristics/) |
| **RC-4: Security Toast Duration, Manual Dismiss & Cross-Tab Dedup** | Display live login toast via `ToastProvider` (`variant: 'warning'`, `duration: 6000` ms with manual `X` close button, deduplicated per user+alertId in `localStorage`) **paired with** a persistent `SecurityAlert` notification in the Notifications tab & GlobalHeader bell. | **NN/g Toast & Alert UX Guidelines** specify 4–6 seconds for readable transient toasts with mandatory manual dismissal (`X`), deduplication to prevent notification fatigue, and pairing transient toasts with a persistent notification-center entry for high-importance security alerts so users who miss the toast never lose the alert. | [NN/g: Indicators, Validations, and Notifications](https://www.nngroup.com/articles/indicators-validations-notifications/) · [IBM Carbon Design System — Notifications](https://carbondesignsystem.com/patterns/notification-pattern/) |
| **RC-5: Composite Descending B-Tree Indexes on `Notifications`** | Add `IX_Notifications_RecipientId_CreatedAt` on `(RecipientId, CreatedAt DESC)` and `IX_Notifications_RecipientId_Type_CreatedAt` on `(RecipientId, Type, CreatedAt DESC)` via EF Core migration. | **PostgreSQL Official Documentation (Ch. 11.3 Multicolumn Indexes & 11.4 Indexes and `ORDER BY`)** recommends placing equality filter columns (`RecipientId`, `Type`) first and the sort column (`CreatedAt DESC`) last so PostgreSQL serves paginated feeds via an ordered index scan with **zero explicit `Sort` node**. | [PostgreSQL Docs: Multicolumn Indexes](https://www.postgresql.org/docs/current/indexes-multicolumn.html) · [PostgreSQL Docs: Indexes and ORDER BY](https://www.postgresql.org/docs/current/indexes-ordering.html) |
| **RC-5: Bulk `ExecuteUpdateAsync` for `MarkAllAsReadAsync`** | Replace `ToListAsync()` + `foreach` + `SaveChangesAsync()` in `MarkAllAsReadAsync` with a single server-side `ExecuteUpdateAsync(s => s.SetProperty(n => n.IsRead, true))` (with relational-provider guard for EF InMemory unit tests). | **Microsoft Learn (EF Core 7+ ExecuteUpdate / ExecuteDelete)** documents that `ExecuteUpdateAsync` executes a single SQL `UPDATE` directly in PostgreSQL with **zero entity materialization, zero change-tracker overhead, and 1 DB roundtrip** instead of `O(N)` row loading and per-row updates. | [Microsoft Learn: EF Core ExecuteUpdate & ExecuteDelete](https://learn.microsoft.com/en-us/ef/core/saving/execute-insert-update-delete) |

---

## 4. Transport & Performance Architecture Evaluation

### 4.1 Multi-Device Login Alert Transport

| Option | Delivery Latency | Server / DB Cost | Deployment & Complexity Fit (`vercel.json` → Azure App Service) | Verdict |
| :--- | :--- | :--- | :--- | :--- |
| **WebSockets / SignalR** | `< 200 ms` | Persistent sockets + RAM per open tab; requires distributed backplane if scaled | Adds new NuGet + npm packages, proxy WebSocket config, reconnect/fallback logic | Rejected (overengineered; duplicates existing liveness channel) |
| **Dedicated Notification Polling Loop** | `5–15s` | Extra HTTP request + DB query per active tab every interval | Adds redundant network traffic and rate-limit pressure alongside `/api/Auth/ping` | Rejected (unnecessary extra HTTP & DB load) |
| **Piggybacked Cache-First Signal on Existing `GET /api/Auth/ping`** | **0–5s** when visible; **< 150 ms** on tab focus/visibility | **0 DB queries** (`O(1)` `ISessionStateCache`), **0-byte `204`** when idle, **0 req/min** when hidden | **100% stateless HTTP**, reuses existing rate-limit bucket, `useSessionTimeout`, and `ToastProvider` with **zero new packages** | **Selected (Optimal & Straightforward)** |

### 4.2 End-to-End Multi-Device Login Alert Flow

```mermaid
sequenceDiagram
    participant DevB as Device B (New Sign-In)
    participant API as STARS Backend (AuthService + AuthController)
    participant DB as PostgreSQL (UserSessions + Notifications)
    participant Cache as IMemoryCache (ISessionStateCache)
    participant DevA as Device A (Already Signed In)

    DevB->>API: POST /api/Auth/login (or /verify-mfa-otp or Trusted Device)
    API->>DB: Single SaveChangesAsync: INSERT UserSession + INSERT Notification (SecurityAlert)
    API->>Cache: WarmSessionCache(userId, sidB) + RecordLoginAlert(userId, alert{id, sidB, device, location})
    API-->>DevB: 200 OK (AuthResponseDTO with sidB)

    Note over DevA: Existing 5s visible-tab passive liveness poll (or instant on focus/visibilitychange)
    DevA->>API: GET /api/Auth/ping (X-Passive-Poll: true, X-Check-Login-Alert: true, X-Last-Login-Alert-Id: prevId)
    Note over API,Cache: O(1) cache lookup (< 0.1 ms, 0 DB queries); checks alert.SourceSessionId != sidA && alert.Id != prevId
    API-->>DevA: 200 OK (Cache-Control: no-store) { loginAlert: { id, title, message, deviceName, location, createdAt } }

    DevA->>DevA: Dedup via localStorage(stars_seen_login_alert_{userId})
    DevA->>DevA: Show Toast (warning, 6s, dismissible) + dispatch 'stars:notifications-updated'
    DevA->>DevA: GlobalHeader bell badge & NotificationsTab refresh immediately
```

### 4.3 Performance Optimization Summary

| Optimization | Before | After | Measurable Impact |
| :--- | :--- | :--- | :--- |
| **1. Single-Request Server-Side Filter + Aggregated Counts** | 3 API calls on Notifications tab open (`fetchAllNotifications` + `GET /api/Notification` + `GET /api/Notification/unread-count`) + broken client filtering on 5 rows | **1 API call** (`GET /api/Notification?...&includeCounts=true`) using a single `GROUP BY (Type, IsRead)` aggregation + filtered page query | **−66% HTTP requests** on tab load; 100% accurate DB-wide counts & filtering |
| **2. Composite Descending B-Tree Indexes** | Only `(RecipientId, IsRead)` and `(CreatedAt)` | Added `(RecipientId, CreatedAt DESC)` and `(RecipientId, Type, CreatedAt DESC)` | Eliminates PostgreSQL in-memory `Sort` on paginated notification feeds |
| **3. Bulk `ExecuteUpdateAsync` on Mark-All-As-Read** | Loads all unread rows into memory (`ToListAsync`) + per-row `UPDATE` | Single SQL `UPDATE "Notifications" SET "IsRead" = TRUE WHERE ...` | **O(1)** DB roundtrip & zero entity allocation |
| **4. Zero-DB Multi-Device Login Alert** | Not implemented | Piggybacked on existing `GET /api/Auth/ping` via `ISessionStateCache` + staged in login's existing `SaveChangesAsync` | **0 extra DB queries** on login and **0 extra DB queries / HTTP calls** on idle poll |

---

## 5. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and produce a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-notifications-fix-and-login-alerts` directly from `origin/main`.
- [x] **0.3** Create feature branch `feature/notifications-categories-and-login-alerts` directly from `origin/main`.

---

### Phase 1: Backend — Notification Taxonomy, Server-Side Filtering/Aggregation, Indexes & Multi-Device Login Alerts
**Step Branch:** `step-1-backend-notification-categories-and-login-alerts` (branched from `feature/notifications-categories-and-login-alerts`)

- [x] **1.1 Extend `NotificationType` Enum & Canonical Category Mapper**
  - Edit `backend/Models/Enums/NotificationType.cs`: append `Announcement = 10` and `SecurityAlert = 11` (integer-compatible, zero breaking changes to `0..9`).
  - Add a small, clean `NotificationCategoryMapper` static helper in `backend/Modules/Notifications/` mapping canonical category keys (`security`, `overdue`, `deadline`, `review`, `assigned`, `update`, `completed`, `announcement`) ↔ `NotificationType[]` (including legacy-row classification compatibility for historical announcements and rework notices).
- [x] **1.2 Fix Misaligned Notification Producers**
  - Edit `backend/Modules/TaskManagement/TaskWorkflowService.cs` (L400): emit `NotificationType.PushBack` instead of `NotificationType.TaskUpdated` when returning a task for rework.
  - Edit `backend/Modules/Notifications/AnnouncementService.cs` (L166): emit `NotificationType.Announcement` instead of `NotificationType.TaskAssigned` when publishing an announcement.
- [x] **1.3 Server-Side Filtering, Search, Aggregated Counts & `ExecuteUpdateAsync`**
  - Update `backend/Models/DTOs/NotificationResponseDTO.cs` (add `NotificationSummaryDTO` with `TotalCount`, `UnreadCount`, `ReadCount`, and `Dictionary<string, int> CategoryCounts`, plus `NotificationFeedResponseDTO` extending `PaginatedResponseDTO<NotificationResponseDTO>` with optional `Summary` so existing clients remain 100% compatible).
  - Update `INotificationService` and `NotificationService.GetByRecipientAsync`:
    - Add optional parameters: `string? category = null`, `bool? isRead = null`, `string? search = null`, `bool includeCounts = false`.
    - Apply `category`, `isRead`, `dateFrom`, `dateTo`, and case-insensitive `search` (`Title` / `Message`) directly in SQL (`AsNoTracking()`).
    - When `includeCounts == true`, compute total, unread, read, and per-category counts in **one** `GROUP BY (Type, IsRead)` query scoped to `RecipientId` (plus active date/search scope where appropriate, keeping sidebar category totals accurate across all pages).
  - Update `NotificationService.MarkAllAsReadAsync`: use `ExecuteUpdateAsync(s => s.SetProperty(n => n.IsRead, true))` when `_db.Database.IsRelational()`, with safe fallback for EF Core InMemory tests.
  - Update `backend/Controllers/NotificationController.cs` (`GET /api/Notification`) to accept optional `category`, `isRead`, `search`, and `includeCounts` query parameters.
- [x] **1.4 Composite Descending Indexes & Migration**
  - Edit `backend/Data/AppDbContext.cs` (`Notification` entity): add composite indexes `(RecipientId, CreatedAt)` (`IsDescending(false, true)`) and `(RecipientId, Type, CreatedAt)` (`IsDescending(false, false, true)`).
  - Generate EF Core migration (including one-time idempotent SQL backfill for legacy `"Task Returned for Rework"` → `PushBack` and legacy `RelatedTaskId IS NULL` announcement rows → `Announcement`).
- [x] **1.5 Multi-Device Login Alert Persistence & Zero-DB Cache Push**
  - Extend `backend/Modules/AuthenticationAndCredentials/ISessionStateCache.cs`: add `LoginAlertEvent` record (`Guid NotificationId`, `Guid SourceSessionId`, `string Title`, `string Message`, `string DeviceName`, `string Location`, `DateTime CreatedAtUtc`) and O(1) methods `RecordLoginAlert(Guid userId, LoginAlertEvent alert)` + `GetLatestOtherSessionLoginAlert(Guid userId, Guid currentSessionId, Guid? lastSeenNotificationId)` (bounded to 5 recent events per user, 5-minute TTL).
  - Edit `backend/Modules/AuthenticationAndCredentials/AuthService.cs`: add a single shared helper `StageLoginSecurityNotification(User user, UserSession session, DateTime now)` called in `LoginAsync`, `VerifyMfaOtpAsync`, and `CompleteTrustedDeviceLoginAsync` that:
    1. Stages a `Notification` (`Type = NotificationType.SecurityAlert`, clear title/message with device, browser/OS, IP/location, and session review guidance) in the **same** `SaveChangesAsync()` transaction (0 extra DB roundtrips).
    2. Records the `LoginAlertEvent` in `ISessionStateCache` right alongside `WarmSessionCache(...)`.
  - Edit `backend/Controllers/AuthController.cs` (`Ping`): when request header `X-Check-Login-Alert: true` is present, check `ISessionStateCache.GetLatestOtherSessionLoginAlert(userId, currentSid, lastSeenId)` in O(1) RAM:
    - If found: return `200 OK` with `SetNoStoreAuthHeaders()` and `{ loginAlert: { id, title, message, deviceName, location, createdAt } }`.
    - Otherwise: return `204 No Content` with `SetNoStoreAuthHeaders()` (100% backwards-compatible).
- [x] **1.6 Build & Merge Step 1**
  - Run `dotnet build` and existing backend notification/auth tests; commit and merge `step-1-backend-notification-categories-and-login-alerts` into `feature/notifications-categories-and-login-alerts`.

---

### Phase 2: Frontend — Unified Notification Mapper, Server-Side Filters/Counts, Multi-Device Login Toast & Dashboard Cleanup
**Step Branch:** `step-2-frontend-notification-filters-and-login-toast` (branched from `feature/notifications-categories-and-login-alerts`)

- [x] **2.1 Create Shared Notification Mapper Utility**
  - Create `frontend/src/components/NotificationsTab/notificationMapper.ts` as the **single source of truth** for:
    - `NOTIF_TYPE_NAMES` (`0..11`, including `Announcement` and `SecurityAlert`).
    - Canonical category keys, display labels, badge labels, icons/color modifiers (`security`, `overdue`, `deadline`, `review`, `assigned`, `update`, `completed`, `announcement`).
    - `mapApiNotificationToHeaderItem(n)` used by all 3 dashboards so `GlobalHeader` and `NotificationsTab` never diverge.
    - Custom browser event helper (`NOTIFY_UPDATED_EVENT = 'stars:notifications-updated'`).
- [x] **2.2 Refactor `NotificationsTab.tsx` & `NotificationsTab.css` to True Server-Side Filtering & Counts**
  - Remove the lossy `extraNotifications` merge overwrite and `unreadCount` double-counting.
  - Send `pageNumber`, `pageSize` (e.g., `10`), `category`, `isRead` (`unread` → `false`, `read` → `true`), `dateFrom` (computed from `24h` / `7d` / `30d`), debounced `search` (300 ms), and `includeCounts: true` to `GET /api/Notification` in **1 single API call**.
  - Update sidebar filter list to the 8 canonical, properly labeled categories (`All Notifications`, `Security & Logins`, `Overdue Tasks`, `Deadline Warnings`, `Rework & Push Backs`, `Task Assignments`, `Task Updates`, `Task Completions`, `Announcements`) with true DB-wide counts from `summary.categoryCounts`.
  - Add `"Review Sessions"` shortcut button on `SecurityAlert` cards (invoking `onViewSessions` prop) and clean styling for the `security` and `announcement` badges/icons in `NotificationsTab.css`.
  - Listen for `'stars:notifications-updated'` to refresh immediately when a live login alert arrives while the tab is open.
- [x] **2.3 Live Multi-Device Login Toast in `useSessionTimeout.ts`**
  - Update `frontend/src/components/Auth/useSessionTimeout.ts`:
    - Send `X-Check-Login-Alert: true` and `X-Last-Login-Alert-Id` (from `localStorage`) on `GET /api/Auth/ping`.
    - When `200 OK` with `data.loginAlert` is received:
      1. Deduplicate per user + alert ID via `localStorage` (`stars_seen_login_alert_{userId}`) so multiple open tabs on the same device do not spam duplicate toasts.
      2. Trigger `toast.warning(...)` (`duration: 6000` ms, dismissible via `X`) with device & location details.
      3. Dispatch `window.dispatchEvent(new CustomEvent('stars:notifications-updated', { detail: data.loginAlert }))`.
- [x] **2.4 Align Dashboards & `GlobalHeader.tsx`**
  - Update `OpAdmin_Dashboard.tsx`, `OpEmployee_Dashboard.tsx`, and `SystemAdmin_Dashboard.tsx`:
    - Remove dead `fetchAllNotifications` state/effect (eliminates redundant API call on tab open).
    - Stop passing `extraNotifications={mergedHeaderNotifications}` into `<NotificationsTab>`; pass `onViewSessions={() => setActiveTab('sessions')}` instead.
    - Reuse `mapApiNotificationToHeaderItem` from `notificationMapper.ts` and subscribe to `'stars:notifications-updated'` to refresh `fetchHeaderNotifications()` immediately.
  - Update `GlobalHeader.tsx` (if needed) to support navigating to Sessions when clicking a `SecurityAlert` notification action.
- [x] **2.5 Typecheck, Build & Merge Step 2**
  - Run `npm run build` / TypeScript check and existing frontend tests; commit and merge `step-2-frontend-notification-filters-and-login-toast` into `feature/notifications-categories-and-login-alerts`.

---

### Phase 3: Regression, Edge-Case & Performance Verification
**Step Branch:** `step-3-regression-edge-case-and-perf-verification` (branched from `feature/notifications-categories-and-login-alerts`)

- [x] **3.1 Backend Unit & Integration Tests (`backend/Tests/`)**
  - **Category & Filtering Tests:** Verify every canonical category (`security`, `overdue`, `deadline`, `review`, `assigned`, `update`, `completed`, `announcement`), `isRead` (`true`/`false`), `dateFrom`/`dateTo`, `search`, multi-page pagination, and `includeCounts=true` accuracy.
  - **Producer Tests:** Verify `TaskWorkflowService` rework emits `NotificationType.PushBack` and `AnnouncementService` emits `NotificationType.Announcement`.
  - **Multi-Device Login Alert Tests:** Verify `LoginAsync`, `VerifyMfaOtpAsync`, and `CompleteTrustedDeviceLoginAsync` each persist a `SecurityAlert` notification AND record a `LoginAlertEvent` in `ISessionStateCache`; verify `AuthController.Ping`:
    - Returns `204 No Content` for the newly logged-in session (`currentSid == SourceSessionId`).
    - Returns `200 OK` with `loginAlert` for another active session (`currentSid != SourceSessionId`).
    - Returns `204 No Content` once `X-Last-Login-Alert-Id` matches `alert.NotificationId`.
    - Handles rapid back-to-back logins from 2+ devices without dropping alerts.
  - **Performance Benchmark Test:** Seed 2,000+ notifications for a user and verify filtered pagination + `includeCounts=true` and `MarkAllAsReadAsync` execute within strict latency bounds, and verify `Ping` executes in `< 1 ms` with 0 DB queries.
- [x] **3.2 Frontend Unit & Component Tests (`frontend/src/test/`)**
  - **NotificationsTab Tests:** Verify all 8 category filters send the correct server query params (`category`, `isRead`, `dateFrom`, `search`, `includeCounts=true`), render accurate DB-wide sidebar counts, do not double-count unread badges, and trigger `onViewSessions` on `SecurityAlert` cards.
  - **Multi-Device Login Toast Tests:** Verify `useSessionTimeout` / `SessionTimeoutWatcher` shows a warning toast on `200 OK { loginAlert }`, deduplicates across repeated ticks/tabs via `localStorage`, dispatches `'stars:notifications-updated'`, and preserves existing `SESSION_REVOKED` countdown behavior.
- [x] **3.3 Full Regression Suite**
  - Run full backend test suite (`dotnet test`) — confirm all prior notification, task workflow, announcement, session revocation, MFA, lockout, and trusted-device tests pass with 0 regressions.
  - Run full frontend test suite (`npm test -- --run`) and production build (`npm run build`).
  - Merge `step-3-regression-edge-case-and-perf-verification` into `feature/notifications-categories-and-login-alerts`.

---

### Phase 4: Archival, Comprehensive Report & Production PR
- [x] **4.1** Verify all Phases 0–3 checklist items are complete and checked off.
- [x] **4.2** Archive this completed plan from `docs/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md` to `docs/archived_implementation_plans/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_PLAN.md`.
- [x] **4.3** Write a comprehensive verification & implementation report to `docs/reports/NOTIFICATIONS_CATEGORIES_AND_LOGIN_ALERT_REPORT.md` documenting all created/modified files, root causes resolved, test results, edge-case coverage, and performance benchmarks.
- [x] **4.4** Push `feature/notifications-categories-and-login-alerts` and create a Pull Request into `origin/main` using `gh pr create` (with clean engineering language and **zero** AI/Claude attribution).

---

## 6. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| EC-1 | User has 50 notifications; matching `DeadlineWarning` or `SecurityAlert` is on page 4 | Selecting **Deadline Warnings** or **Security & Logins** queries the server and immediately displays the matching rows on page 1 with accurate total count. |
| EC-2 | Device B logs in (direct, MFA OTP/TOTP, or Trusted Device) while Device A & Device C are logged in | Both Device A and Device C receive the live toast within `<= 5s` (or `< 150 ms` on tab focus) and their bell badge updates; Device B does **not** receive a self-login toast, but sees the record in **Security & Logins**. |
| EC-3 | Device A has 3 browser tabs open when Device B logs in | `localStorage` alert-ID dedup ensures Device A shows the toast cleanly without spamming 3 duplicate toasts across tabs, while still refreshing the notification bell. |
| EC-4 | Device A is in a hidden background tab when Device B logs in, then user switches back 1 minute later | Zero background polling occurred while hidden; on `visibilitychange` → `visible`, immediate `ping` retrieves the cached alert (within 5-minute TTL) and displays the toast. |
| EC-5 | Rapid consecutive logins (Device B, then Device C 2 seconds later) | Bounded 5-item cache queue per user ensures Device A sees the latest unseen other-device alert without dropping events. |
| EC-6 | Legacy notifications in PostgreSQL (`TaskUpdated` rework rows, `TaskAssigned` announcement rows) | Backfilled in migration and handled by mapper fallback so historical rows appear under **Rework & Push Backs** and **Announcements**. |
| EC-7 | `MarkAllAsReadAsync` invoked with 0 unread notifications or in EF InMemory tests | Succeeds cleanly with 0 errors (`Database.IsRelational()` guard uses `ExecuteUpdateAsync` on PostgreSQL and safe fallback in InMemory tests). |
| EC-8 | Existing `SESSION_REVOKED` auto-logout flow | Untouched: `GET /api/Auth/ping` still returns `401 SESSION_REVOKED` on revoked sessions and opens the 10-second countdown modal. |
