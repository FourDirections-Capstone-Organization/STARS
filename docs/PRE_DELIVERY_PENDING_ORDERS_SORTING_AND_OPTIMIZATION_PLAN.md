# Implementation Plan: Pre-Delivery Validation Latest-Order Sorting & End-to-End Performance Optimization

**Status:** DRAFT — AWAITING FINAL USER APPROVAL TO EXECUTE (Do Not Code Yet)  
**Scope:**
1. **STARS Backend (`backend/**`, `backend/Tests/**`)** — Fix deterministic latest-created-first ordering in `GET /api/dms-integration/pending-orders` (`GetPendingOrdersAsync` & `DmsPendingOrderDTO`), eliminate full-table scans & over-fetching, enforce fail-fast outbound timeout when DMS is down, and tighten cache coherence.
2. **STARS Frontend (`frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx`, `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `frontend/src/components/TaskView/TaskView.tsx`, `frontend/src/utils/dmsSyncUtils.ts`, `frontend/src/test/**`)** — **ONLY** the 4 approved frontend sorting & call-pattern optimizations (`FE-OPT-1` – `FE-OPT-4`) aligned directly with the backend contract. Zero UI layout redesigns or unrelated frontend edits.
3. **Documentation (`docs/**`)** — Plan archival and comprehensive final report after full verification.

**Target Documentation Deliverables:**
- Active Plan: `docs/PRE_DELIVERY_PENDING_ORDERS_SORTING_AND_OPTIMIZATION_PLAN.md`
- Plan Archive Target (after verification): `docs/archive/plans/pre-delivery-pending-orders-sorting-and-optimization.md`
- Comprehensive Final Report (after verification): `docs/reports/PRE_DELIVERY_PENDING_ORDERS_SORTING_AND_OPTIMIZATION_REPORT.md`

### Repository & Branch Mapping

| Repository | Production / Base Branch | Backup Point | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`E:\Capstone Project\CAPSTONE-2\STARS`) | `origin/refactoring/bug-fix` | `backup/refactoring-bug-fix-before-pre-delivery-order-sorting-fix` | `fix/pre-delivery-latest-order-sorting-and-perf` | `step-1-*` .. `step-6-*` |

---

## 1. Guardrails & Execution Rules

- **Strict Scope Discipline:** Modify **only** `backend/**`, `backend/Tests/**`, the exact 4 approved frontend optimizations (`FE-OPT-1` – `FE-OPT-4`) in `PreDeliveryTab.tsx`, `OpAdmin_Dashboard.tsx`, `TaskView.tsx`, and `dmsSyncUtils.ts` (plus their Vitest tests), and `docs/**` (plan/archive/report). Zero UI layout redesigns or unrelated edits.
- **Straightforward & Performance-Optimal Code:** Keep changes minimal, cohesive, and directly inside existing DTOs, services, and components. **Zero new NuGet or NPM packages**, no overengineered abstractions, and no unnecessary dependencies.
- **Preserve All Existing Contracts & Security Controls:**
  - Keep `[Authorize]` on `GET /api/dms-integration/pending-orders` and `GET /api/dms-integration/deliveries`.
  - Keep all existing JSON field names on `DmsPendingOrderDTO` 100% backward-compatible (including `expectedDelivery` normalized to UTC date-only `YYYY-MM-DD`).
  - Never expose sensitive `User` columns (`PasswordHash`, `RefreshToken`, tokens) in queries or DTOs.
  - Note: DMS may be offline/down during development and testing; all unit, regression, and performance tests must run reliably via mocked `HttpMessageHandler`, EF Core InMemory, and Vitest mocks without depending on a live DMS server, while preserving live E2E compatibility (`api-integration-tests/test-stars-dms-e2e.mjs`).
- **Git Branching Discipline:**
  - Fetch `origin/refactoring/bug-fix` and create/push backup branch `backup/refactoring-bug-fix-before-pre-delivery-order-sorting-fix` before any code edits.
  - Branch `fix/pre-delivery-latest-order-sorting-and-perf` from `origin/refactoring/bug-fix`.
  - Implement each step on its own `step-N-<short-name>` branch, run the appropriate test suite (`dotnet test` for backend, `npm --prefix frontend test` for frontend) before committing, push step/feature branches to `origin`, and merge into `fix/pre-delivery-latest-order-sorting-and-perf`.
  - **NEVER push directly to `origin/refactoring/bug-fix`** until all phases pass verification, regression, and performance gates, and the user approves promotion.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the current diff, write a concise failure report detailing the errors and root cause, and present it to the user so a dedicated fix session can be opened instead of retrying endlessly.
- **Archival & Final Reporting:** After all phases pass and every checkbox is ticked:
  1. Archive this plan to `docs/archive/plans/pre-delivery-pending-orders-sorting-and-optimization.md`.
  2. Write a comprehensive report to `docs/reports/PRE_DELIVERY_PENDING_ORDERS_SORTING_AND_OPTIMIZATION_REPORT.md` including all created/modified files, root causes fixed, regression test results, performance benchmark deltas, and defect verification.
  3. Push to `origin/refactoring/bug-fix` with the verified backup point in place.

---

## 2. Problem Statement & Forensic Root-Cause Investigation

### Problem Statement
> *"In Pre-Delivery Validation there is a list of records there that were fetched from DMS, but from the list it is not filtered by the latest create order task that was created in DMS, it was randomly filtered within the list, what I want to do is make sure that every time DMS creates an order task on their side and it is the latest/recent, that will also appear in the Pre-Delivery Validation list which will be in the recent/latest or the top/1st in the list."*

### End-to-End Request Flow & Failure Points

```mermaid
flowchart TD
    DMS["DMS Cloud API<br/>GET /api/integration/stars/pending-orders"]
    DMS -->|"JSON list (orderId, orderDate, createdAt?)"| DTO["DmsPendingOrderDTO<br/>RC-2: Drops createdAt / dateCreated / id aliases"]
    DTO -->|"GetPendingOrdersAsync"| DB1["RC-3: Full-table scan on ALL TaskDeliveryDetails<br/>(no incoming ID/waybill filter; no empty short-circuit)"]
    DB1 -->|"Sort by OrderDate DESC, then OrderId DESC"| SORT["RC-2: Backdated/future/date-only OrderDate<br/>ranks older orders ABOVE newly created orders"]
    SORT -->|"Driver lookup"| DB2["RC-4: SELECT * FROM Users (full entity, case-sensitive,<br/>unsafe ToDictionary duplicate-key crash risk)"]
    DB2 -->|"Post-sort normalization"| STRIP["RC-1: order.OrderDate = SpecifyKind(OrderDate.Date, Utc)<br/>STRIPS HH:mm:ss to 00:00:00Z!"]
    STRIP -->|"JSON response"| FE["PreDeliveryTab.tsx<br/>FE-OPT-1: Re-sorts client-side twice using order.orderDate FIRST<br/>(overrides backend order whenever an older order has a later orderDate)"]
```

### Detailed Root-Cause Matrix

| ID | Layer & Severity | Exact File & Line(s) | Root Cause & Impact |
| :--- | :--- | :--- | :--- |
| **RC-1** | **Backend (CRITICAL — Defect)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs:2008-2011` | `GetPendingOrdersAsync` overwrites `order.OrderDate = DateTime.SpecifyKind(order.OrderDate.Date, DateTimeKind.Utc)` **after** sorting. This strips hour/minute/second precision to midnight (`00:00:00Z`) for every order before returning JSON. When the frontend parses `order.orderDate`, every order created on the same day has the exact same timestamp. *(Note: `frontend/src/utils/dateUtils.ts:60-81` `formatDateOnly()` already formats full ISO timestamps into `DD/MM/YYYY` without timezone shift, so stripping `OrderDate` to midnight was unnecessary and destructive.)* |
| **RC-2** | **Backend (CRITICAL — Defect)** | `backend/Models/DTOs/DmsIntegrationDTOs.cs:102-207`<br/>`backend/Modules/DmsIntegration/DmsIntegrationService.cs:1974-1980` | 1. `DmsPendingOrderDTO` has **no `CreatedAt` property** (nor aliases `dateCreated`, `created_at`, `orderCreatedAt`, `id`), so `System.Text.Json` silently discards creation timestamps returned by DMS.<br/>2. Sorting uses `.OrderByDescending(o => o.OrderDate).ThenByDescending(o => o.OrderId)`. Because `OrderDate` in DMS is frequently a date-only or user-selected business date (which can be backdated, future-dated, or mixed `DateTimeKind`/timezone offset), a brand-new order with the highest `CreatedAt` / auto-increment `OrderId` is placed **in the middle of the list** behind older orders with a later `OrderDate`. |
| **RC-3** | **Backend (HIGH — Perf)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs:1955-1962` | **Unbounded full-table scan on `TaskDeliveryDetails`:** Loads **every** historical `TaskDeliveryDetail` row with a `DmsOrderId` or `DmsWaybillNo` into memory ($O(N_{\text{all\_history}})$) on every single call to `GET /api/dms-integration/pending-orders`, and still executes the query even when DMS returns `0` orders. Existing indexes `IX_TaskDeliveryDetails_DmsOrderId` and `IX_TaskDeliveryDetails_DmsWaybillNo` (`AppDbContext.cs:358-359`) are bypassed. |
| **RC-4** | **Backend (HIGH — Perf & Stability)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs:1990-1998` | **Full `User` entity over-fetching + case-sensitive lookup + duplicate-key crash risk:** Executes `SELECT * FROM "Users"` (pulling `PasswordHash`, `RefreshToken`, tokens, etc.) instead of a 5-column scalar projection; uses case-sensitive PostgreSQL `IN` (`driverIds.Contains(u.EmployeeNumber)`); and calls `.ToDictionary(...)` which throws `ArgumentException` if duplicate `EmployeeNumber` records exist. |
| **RC-5** | **Backend (MEDIUM — Perf & Freshness)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs:35, 205-322, 1749-1767, 1944-1953`<br/>`backend/Program.cs:210-213` | 1. `GetPendingOrdersAsync` inherits the 25-second `HttpClient("dms")` timeout with no per-call cancellation guard — when DMS is down or slow, requests hang for up to 25 seconds.<br/>2. `DmsPendingOrdersTtl` is 60 seconds in `GetAllDeliveriesAsync`, delaying newly created DMS orders in Delivery Summary for up to 1 minute.<br/>3. `UpsertDeliveryDetailAsync` does not invalidate `DmsPendingOrdersCacheKey` when linking a newly created pre-delivery task. |
| **RC-6** | **Frontend (HIGH — Defect & Perf)** | `PreDeliveryTab.tsx:97-125, 212, 275-303, 389`<br/>`OpAdmin_Dashboard.tsx:5938-5950`<br/>`TaskView.tsx:1351`<br/>`dmsSyncUtils.ts:88` | 1. `PreDeliveryTab` re-sorts the backend response **twice** on the client using `order.orderDate` first (which overrides backend latest-created-first ordering whenever an older order has a future `orderDate`).<br/>2. Task creation fires 2 duplicate back-to-back `/pending-orders` fetches.<br/>3. `OpAdmin_Dashboard` unconditionally calls `/pending-orders` after `/deliveries` even though `/deliveries` already augments pending orders.<br/>4. `TaskView` and `dmsSyncUtils` call `/pending-orders` for already-linked tasks that the backend explicitly excludes. |

---

## 3. Performance-Optimal Backend Solution Architecture

To keep the backend implementation **fast, minimal, and free of overengineering**, we apply 4 surgical improvements:

### 3.1 `DmsPendingOrderDTO` Creation Metadata & Alias Support (`backend/Models/DTOs/DmsIntegrationDTOs.cs`)
- Add `public DateTime? CreatedAt { get; set; }` to `DmsPendingOrderDTO`, plus clean alias setters (`DateCreated`, `OrderCreatedAt`, `[JsonPropertyName("created_at")] CreatedAtSnakeCase`, and `Id` alias for `OrderId`) so any standard creation timestamp or ID field returned by DMS is captured cleanly.
- Keep `ExpectedDelivery` / `ExpectedDeliveryDate` date-only UTC normalization completely unchanged (preserving all existing deadline behavior and tests).

### 3.2 Deterministic Latest-Created-First Ordering & Full UTC Precision (`backend/Modules/DmsIntegration/DmsIntegrationService.cs`)
- Add a small private helper `NormalizeToUtc(DateTime dt)` that converts `Local` to UTC and marks `Unspecified` as UTC **without truncating time-of-day**.
- **Remove** the destructive midnight truncation on `order.OrderDate` (lines 2008–2011). Instead:
  - Normalize `order.OrderDate` to UTC while preserving its full `HH:mm:ss.fff` timestamp.
  - Normalize `order.CreatedAt` (when present) to UTC while preserving full precision.
  - If `order.CreatedAt.HasValue` and `order.OrderDate` is either `default` or a midnight date-only value on the same calendar date as `CreatedAt`, carry the full `CreatedAt` UTC timestamp into `order.OrderDate` so both `orderDate` and `createdAt` reflect exact creation time precision while `formatDateOnly()` still renders the exact same calendar date (`DD/MM/YYYY`).
- **Deterministic Latest-Created-First Sort (Canonical Backend Order):**
  - If all pending orders provide a valid `CreatedAt`:
    ```csharp
    .OrderByDescending(o => NormalizeToUtc(o.CreatedAt!.Value))
    .ThenByDescending(o => o.OrderId)
    .ThenByDescending(o => o.OrderDate != default ? NormalizeToUtc(o.OrderDate) : DateTime.MinValue)
    .ThenByDescending(o => o.WaybillNo ?? string.Empty, StringComparer.OrdinalIgnoreCase)
    ```
  - Otherwise (when DMS does not populate `CreatedAt` on every record — where `OrderId` is DMS's strictly monotonic auto-increment PK):
    ```csharp
    .OrderByDescending(o => o.OrderId)
    .ThenByDescending(o => o.CreatedAt.HasValue ? NormalizeToUtc(o.CreatedAt.Value) : (o.OrderDate != default ? NormalizeToUtc(o.OrderDate) : DateTime.MinValue))
    .ThenByDescending(o => o.WaybillNo ?? string.Empty, StringComparer.OrdinalIgnoreCase)
    ```
  - **Result:** Every newly created order in DMS (highest `CreatedAt` and/or highest auto-increment `OrderId`) is **guaranteed to be #1 (index `0`)** — never randomly ordered, never buried under older orders with backdated/future/same-day `OrderDate`s.

### 3.3 Query & Allocation Optimizations in `GetPendingOrdersAsync`
1. **Zero-Query Early Exit:** Filter out null/mock orders first; if `candidateOrders.Count == 0`, return immediately with `0` database queries.
2. **Targeted Indexed `TaskDeliveryDetails` Query ($O(K)$ instead of $O(N_{\text{history}})$):**
   Extract distinct `incomingOrderIds` (`> 0`) and `incomingWaybillsLower` (trimmed lowercase) from `candidateOrders`, then query only matching `TaskDeliveryDetails` rows using existing indexes (`IX_TaskDeliveryDetails_DmsOrderId`, `IX_TaskDeliveryDetails_DmsWaybillNo`).
3. **Scalar `Users` Projection + Case-Insensitive Lookup + Duplicate-Safe Dictionary:**
   Query only `{ u.EmployeeNumber, u.FirstName, u.LastName, u.IsActive, u.IsDeactivated }` with lowercase matching (`driverIdsLower.Contains(u.EmployeeNumber.ToLower())`) and populate `driverDict` safely via `TryAdd` (preventing duplicate-key crashes and eliminating sensitive column transfer).

### 3.4 Fail-Fast Outbound Timeout & Cache Coherence
- Wrap `client.SendAsync(request, cts.Token)` in `GetPendingOrdersAsync` with a bounded 8-second `CancellationTokenSource` so when DMS is unreachable/down, the endpoint fails fast and returns a clean empty list instead of blocking threads for 25 seconds.
- Reduce `DmsPendingOrdersTtl` from `60s` to `15s` in `GetAllDeliveriesAsync`, and add `_cache?.Remove(DmsPendingOrdersCacheKey);` to `UpsertDeliveryDetailAsync` when saving delivery details.
- Keep `GET /api/dms-integration/pending-orders` **uncached** so clicking "Refresh Orders" or opening Pre-Delivery Validation always reflects a newly created DMS order immediately.

---

## 4. Aligned Frontend Optimizations (`FE-OPT-1` – `FE-OPT-4`)

The following 4 targeted frontend updates align the frontend **1-to-1 with the backend's canonical ordering, augmentation, and exclusion contracts** while eliminating wasted HTTP calls and preventing client-side sorting from ever undoing the backend fix:

| ID | File & Line(s) | Current Frontend Behavior | Backend Alignment & Proposed Solution |
| :--- | :--- | :--- | :--- |
| **FE-OPT-1** *(CRITICAL — Ordering Alignment)* | `frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx:29-56, 97-125, 212, 389` | `DmsPendingOrder` omits `createdAt?`. `PreDeliveryTab` re-sorts the backend response **twice** (`fetchPendingOrders` line 212 and `filteredPending` line 389) via `sortPendingOrdersDesc`, where `parseOrderTimestamp` checks `order.orderDate` **before** `order.createdAt` and `order.orderId`. An older order with a future `orderDate` will still override the backend's #1 newly created order. | 1. Add optional `createdAt?: string` to `DmsPendingOrder` interface.<br/>2. Align `sortPendingOrdersDesc` to mirror the exact backend canonical comparator: when all orders have `createdAt`, sort `createdAt` DESC → `orderId` DESC → `orderDate` DESC → `waybillNo` DESC; otherwise sort `orderId` DESC → `(createdAt \|\| orderDate)` DESC → `waybillNo` DESC.<br/>3. Sort **once** on state load (`fetchPendingOrders`) and remove the redundant second sort inside `filteredPending` `useMemo` (preserving order during filter). |
| **FE-OPT-2** *(Perf — Request Deduplication)* | `frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx:200-224, 275-303`<br/>`OpAdmin_Dashboard.tsx:11385`<br/>`SystemAdmin_Dashboard.tsx:4938` | Creating a pre-delivery task triggers **both** `window.dispatchEvent('stars:dms-task-created')` and `refetchPendingOrders()` (`refreshPendingTrigger++`), firing **2 duplicate back-to-back** `GET /api/dms-integration/pending-orders` calls. | Add an in-flight request guard (`isFetchingPendingRef`) in `PreDeliveryTab.tsx` inside `fetchPendingOrders` so overlapping/duplicate refresh triggers coalesce into **1** HTTP call to the backend (and 1 call to DMS). |
| **FE-OPT-3** *(Perf — Eliminate Redundant Call)* | `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx:5938-5950` | Calls `GET /api/dms-integration/deliveries` and then **unconditionally** calls `GET /api/dms-integration/pending-orders` right after, even though backend `GetAllDeliveriesAsync` already augments `/deliveries` with active pending DMS orders. | Skip the redundant `/api/dms-integration/pending-orders` call whenever `/api/dms-integration/deliveries` already succeeds and returns records (matching the existing `FE-OPT-1` pattern in `DmsDeliveryTab.tsx`). |
| **FE-OPT-4** *(Perf — Remove Dead Fallback Call)* | `frontend/src/components/TaskView/TaskView.tsx:1351`<br/>`frontend/src/utils/dmsSyncUtils.ts:88` | Calls `GET /api/dms-integration/pending-orders` for an **already-linked** task when logistics fields (`weight`, `packageType`, `taskType`, `itemCount`) are blank. | Because backend `GetPendingOrdersAsync` explicitly excludes tasks already linked in `TaskDeliveryDetails`, this call can **never** match an already-linked task and only wastes a network round-trip (and blocks up to 8s when DMS is down). Remove the dead `/api/dms-integration/pending-orders` fallback lookup in both `TaskView.tsx` and `dmsSyncUtils.ts`. |

---

## 5. Multi-Step Checkable Implementation Plan (Backend + Aligned Frontend)

### Phase 0: Git Safety & Backup Point
- [x] **Step 0: Create Backup Point & Feature Branch**
  - Verify clean sync with `origin/refactoring/bug-fix`.
  - Create and push backup branch `backup/refactoring-bug-fix-before-pre-delivery-order-sorting-fix` from `origin/refactoring/bug-fix`.
  - Create feature branch `fix/pre-delivery-latest-order-sorting-and-perf` from `origin/refactoring/bug-fix`.

### Phase 1: Backend DTO & Deterministic Latest-Created-First Ordering
- [x] **Step 1 (`step-1-pending-order-dto-and-sorting`):**
  - Update `backend/Models/DTOs/DmsIntegrationDTOs.cs`:
    - Add `CreatedAt` (`DateTime?`) plus clean alias setters (`DateCreated`, `OrderCreatedAt`, `[JsonPropertyName("created_at")]`) and `Id` alias setter on `DmsPendingOrderDTO`.
  - Update `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (`GetPendingOrdersAsync`):
    - Add `NormalizeToUtc(DateTime dt)` helper.
    - Remove midnight `.Date` truncation on `order.OrderDate` (preserving full UTC timestamp precision while keeping `ExpectedDelivery` date-only UTC midnight normalization intact).
    - Implement the deterministic latest-created-first sort (`CreatedAt` / `OrderId` / `OrderDate` / `WaybillNo` descending) so newly created DMS orders always appear at index `0` (top/1st).
  - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` before committing and merging into `fix/pre-delivery-latest-order-sorting-and-perf`.

### Phase 2: Backend Query, Projection, Timeout & Cache Optimizations
- [x] **Step 2 (`step-2-pending-orders-query-and-perf-opt`):**
  - Update `backend/Modules/DmsIntegration/DmsIntegrationService.cs`:
    - Add zero-query early exit when DMS returns 0 non-mock orders.
    - Replace full-table `TaskDeliveryDetails` scan with targeted indexed lookup filtered by `incomingOrderIds` and `incomingWaybillsLower`.
    - Replace `SELECT * FROM Users` + unsafe `.ToDictionary(...)` with 5-column scalar projection, case-insensitive `EmployeeNumber` matching, and duplicate-safe dictionary insertion.
    - Add 8-second bounded `CancellationTokenSource` timeout on the outbound DMS pending-orders HTTP request for fast graceful degradation when DMS is down.
    - Reduce `DmsPendingOrdersTtl` from `60s` to `15s` and invalidate `DmsPendingOrdersCacheKey` in `UpsertDeliveryDetailAsync`.
  - Run `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` before committing and merging into `fix/pre-delivery-latest-order-sorting-and-perf`.

### Phase 3: Backend Unit, Defect-Verification & Performance Benchmark Tests
- [x] **Step 3 (`step-3-pending-orders-backend-tests-and-benchmarks`):**
  - Add targeted unit & defect-verification tests in `backend/Tests/DmsIntegration/DmsIntegrationTests.cs`:
    1. **Same-day orders with different timestamps:** Verifies `OrderDate` time-of-day is preserved (not stripped to midnight) and the most recently created order is index `0`.
    2. **Newly created order with highest `OrderId` vs older order with future/backdated `OrderDate`:** Verifies newly created order is strictly index `0` (1st in list).
    3. **Orders with explicit `createdAt` / `dateCreated` / `created_at` aliases:** Verifies deserialization and latest-`CreatedAt`-first ordering.
    4. **Case-insensitive driver resolution & duplicate `EmployeeNumber` safety:** Verifies no crash and correct driver name mapping.
    5. **Empty DMS response & DMS-down/timeout graceful fallback:** Verifies zero unnecessary DB queries and clean empty list response.
  - Add performance benchmark test(s) in `backend/Tests/DmsIntegration/` measuring `GetPendingOrdersAsync` against a realistic dataset (5,000 historical `TaskDeliveryDetails`, 500 `Users`, 100 pending DMS orders) to verify latency and elimination of full-table scanning.
  - Run full backend regression suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`) before committing and merging into `fix/pre-delivery-latest-order-sorting-and-perf`.

### Phase 4: Aligned Frontend Optimizations (`FE-OPT-1` – `FE-OPT-4`) & Frontend Tests
- [ ] **Step 4 (`step-4-frontend-sorting-and-call-optimizations`):**
  - **`FE-OPT-1` (`PreDeliveryTab.tsx`):** Add `createdAt?: string` to `DmsPendingOrder`, align `sortPendingOrdersDesc` to match the backend's canonical latest-created-first comparator (`createdAt` / `orderId` / `orderDate` / `waybillNo` descending), and eliminate the redundant second sort in `filteredPending`.
  - **`FE-OPT-2` (`PreDeliveryTab.tsx`):** Add an in-flight request guard (`isFetchingPendingRef`) to deduplicate concurrent `/api/dms-integration/pending-orders` calls triggered on task creation.
  - **`FE-OPT-3` (`OpAdmin_Dashboard.tsx`):** Skip the redundant `/api/dms-integration/pending-orders` call when `/api/dms-integration/deliveries` already succeeds.
  - **`FE-OPT-4` (`TaskView.tsx`, `dmsSyncUtils.ts`):** Remove the dead `/api/dms-integration/pending-orders` fallback lookup for already-linked tasks.
  - Add Vitest unit tests verifying:
    - Newly created DMS order (highest `createdAt` or highest `orderId`, even against an older order with a future `orderDate`) renders as row #1 in `PreDeliveryTab`.
    - Duplicate concurrent refresh events fire only 1 `/api/dms-integration/pending-orders` call (`FE-OPT-2`).
    - Already-linked task detail loading / sync does not call `/api/dms-integration/pending-orders` (`FE-OPT-4`).
  - Run `npm --prefix frontend test` and `npm --prefix frontend run build` before committing and merging into `fix/pre-delivery-latest-order-sorting-and-perf`.

### Phase 5: End-to-End Verification, Archival & Final Report
- [ ] **Step 5 (`step-5-verification-archive-and-report`):**
  - Run full backend regression suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`).
  - Run full frontend regression suite (`npm --prefix frontend test`) and production build (`npm --prefix frontend run build`).
  - Confirm all acceptance criteria are verified:
    - Newly created DMS order is deterministically #1 / top of the Pre-Delivery Validation list end-to-end (backend + frontend).
    - Zero regressions across backend and frontend suites.
    - Performance test results recorded and verified.
  - Archive this completed plan to `docs/archive/plans/pre-delivery-pending-orders-sorting-and-optimization.md`.
  - Generate comprehensive final report at `docs/reports/PRE_DELIVERY_PENDING_ORDERS_SORTING_AND_OPTIMIZATION_REPORT.md` documenting all created/modified files, root causes resolved, regression test counts, performance metrics, and end-to-end verification.

### Phase 6: Gated Production Promotion
- [ ] **Step 6 (User-Approved Promotion to `origin/refactoring/bug-fix`):**
  - Present final verification summary and report to the user.
  - Upon confirmation, merge `fix/pre-delivery-latest-order-sorting-and-perf` into `refactoring/bug-fix` and push to `origin/refactoring/bug-fix` with `backup/refactoring-bug-fix-before-pre-delivery-order-sorting-fix` preserved on `origin`.
