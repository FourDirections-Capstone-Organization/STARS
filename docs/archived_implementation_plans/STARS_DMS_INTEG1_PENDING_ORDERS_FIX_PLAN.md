# Implementation Plan: Fix STARS–DMS Integration 1 Order Exclusion on `DmsOrderId` Collision

**Status:** COMPLETE — Phases 0–2 done. Report: `docs/reports/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_REPORT.md`  
**Problem Statement:**  
Newly created DMS orders (verified live with `WB-2026-918672`, DMS `id: 205`, status `Pending`, created `2026-12-10T12:40:31Z`) do not appear in STARS **Pre-Delivery Validation** (`PreDeliveryTab`) even after clicking **Refresh Orders**, and the pending count stays stuck at 71.

**Scope:**  
- **STARS Only (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`)** — Live probing of DMS (`GET /api/delivery-orders/track?waybill=WB-2026-918672`) and STARS Network inspection (`GET /api/dms-integration/pending-orders` returning `200 OK` in `148–378 ms`) confirmed DMS is creating and serving the orders properly. No DMS changes are needed.
- **3 production files** (`DmsIntegrationService.cs`, `PreDeliveryTab.tsx`, `dmsSyncUtils.ts`) + targeted backend & frontend tests.
- **Zero new NuGet or npm packages.**

---

### Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, all backup, feature, and step branches branch directly from `origin/main`.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-stars-dms-integ1-orderid-collision-fix` | `fix/stars-dms-integ1-orderid-collision` | `step-1-waybill-authoritative-dedup-backend-and-frontend`, `step-2-verification-archive-report-and-pr` |

---

## 1. Guardrails & Execution Rules

- **Minimal, Straightforward, Optimal Code:** Fix **only** the verified `DmsOrderId` collision defect across backend and frontend. Do **not** modify DMS, `Program.cs`, `DmsIntegrationController.cs`, `IsMockOrder`, or any working polling/UI code.
- **Fullstack Alignment:** Apply the exact same waybill-authoritative deduplication rule in STARS backend (`GetPendingOrdersAsync` & `GetAllDeliveriesAsync`) and STARS frontend (`PreDeliveryTab.tsx` & `dmsSyncUtils.ts`) so backend and frontend never disagree.
- **Regression & Edge-Case Verification:**
  - Run full STARS backend regression tests (`dotnet test`) and full STARS frontend regression tests (`vitest`) + `npm run build`.
  - Verify all edge cases in Phase 2 (including legacy waybill-less rows, colliding `DmsOrderId` with distinct `WaybillNo`, matching `WaybillNo` with different `OrderId`, and `localStorage` legacy keys).
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the diff, write a concise failure report explaining the errors and root cause, and notify the user instead of retrying endlessly.
- **Archival, Reporting & PR Rules:**
  - Once all phases are verified and every checkbox is ticked:
    1. Archive this plan to `docs/archived_implementation_plans/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_PLAN.md`.
    2. Write a comprehensive final report to `docs/reports/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_REPORT.md` including all modified/created files, root cause, regression results, and edge-case verification.
    3. Push backup and feature branches and create a PR to `origin/main` using `gh pr create` with **no AI attribution** anywhere in commits or PR descriptions.

---

## 2. Verified Root-Cause Analysis (Backed by Live Evidence)

### Live Verification Summary
1. `GET /api/dms-integration/pending-orders` in STARS succeeds in **148–378 ms** (`HTTP 200`, `24.06 KB`, 70–71 orders) — ruling out timeouts, rate limits, and DMS downtime.
2. `GET /api/delivery-orders/track?waybill=WB-2026-918672` on live DMS returns `HTTP 200` with `id: 205`, `currentStatus: "Pending"`, `senderName: "LAZADA PHILIPPINES"`, created `2026-12-10T12:40:31Z`, while the top row in STARS is seeded order `PN-2026-810199` (`id: 200`).
3. No mock/sample/dummy keywords were used in `WB-2026-918672`.

### Root Cause
DMS was recently reseeded (seeded orders end at `id: 200`), so newly created DMS orders receive auto-increment IDs `201, 202, 203, 204, 205...`. STARS's `TaskDeliveryDetails` table already has older rows from previous DMS orders with `DmsOrderId` values in that same range (e.g., `DmsOrderId = 205`) carrying **different old `DmsWaybillNo` values**.

Both STARS backend and frontend exclude incoming DMS orders if **`DmsOrderId` matches OR `DmsWaybillNo` matches**, even when **both** records have non-empty, **non-matching** `WaybillNo`s:

| Layer | Exact Location | Current Buggy Logic | Impact |
| :--- | :--- | :--- | :--- |
| **STARS Backend (`GetPendingOrdersAsync`)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (L2114–2139) | `!linkedDmsOrderIds.Contains(o.OrderId) && (string.IsNullOrWhiteSpace(o.WaybillNo) \|\| !linkedWaybills.Contains(o.WaybillNo.Trim()))` | Drops `WB-2026-918672` (`OrderId = 205`) because an older `TaskDeliveryDetails` row had `DmsOrderId = 205` for a completely different waybill. |
| **STARS Backend (`GetAllDeliveriesAsync`)** | `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (L1940–1943) | `if (existingDmsOrderIds.Contains(order.OrderId)) continue;` before checking `WaybillNo` | Same collision hides `WB-2026-918672` from Delivery Summary when augmenting with pending DMS orders. |
| **STARS Frontend (`PreDeliveryTab` & `dmsSyncUtils`)** | `frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx` (L389–416), `frontend/src/utils/dmsSyncUtils.ts` (L14–27) | `createdOrderKeys.has(orderIdStr)` and `(o.orderId && d.dmsOrderId === o.orderId)` match on numeric `orderId` even when `waybillNo` differs; `recordCreatedDmsOrder` stores bare numeric `orderId` in `localStorage`. | Even after the backend returns `WB-2026-918672`, the frontend would still hide it if `liveDeliveries`, `allKnownTasks`, or `localStorage` contains an old entry with `dmsOrderId === 205`. |

---

## 3. Canonical Deduplication Rule (Backend + Frontend)

For an incoming DMS pending order `o` and an existing STARS record `d`:
1. **If both `o.WaybillNo` and `d.DmsWaybillNo` are non-empty:** they are the same order **if and only if** `o.WaybillNo` equals `d.DmsWaybillNo` (case-insensitive, trimmed). A matching `OrderId` with a **different** `WaybillNo` is a collision, **not** a duplicate.
2. **If either `o.WaybillNo` or `d.DmsWaybillNo` is empty/missing (legacy row):** fall back to matching by `OrderId == DmsOrderId`.

This preserves `O(1)` hash-set lookup performance (`HashSet<string>` for waybills + `HashSet<int>` for waybill-less `DmsOrderId`s) with **zero extra database queries**.

---

## 4. Checkable Implementation Phases

### Phase 0: Branch Setup & Backup Point
- [x] Verify clean working tree on `origin/main` in STARS.
- [x] Create and push backup branch `backup/main-before-stars-dms-integ1-orderid-collision-fix` from `origin/main`.
- [x] Create feature branch `fix/stars-dms-integ1-orderid-collision` from `origin/main`.

> **Phase 0 notes:** `origin/main` was at `41a7d91` (PR #128 merge). The only untracked files were this plan and three Delivery Summary PDFs left by earlier vitest runs; none were touched or committed with code.

---

### Phase 1: Waybill-Authoritative Deduplication (Backend + Frontend)
**Step Branch:** `step-1-waybill-authoritative-dedup-backend-and-frontend` (from `fix/stars-dms-integ1-orderid-collision`)

#### 1.1 STARS Backend (`backend/Modules/DmsIntegration/DmsIntegrationService.cs`)
- [x] **`GetPendingOrdersAsync` (L2114–2139):**
  - Partition `linkedDetails` into:
    - `linkedWaybills` (`HashSet<string>`, `OrdinalIgnoreCase`) for all rows with non-empty `DmsWaybillNo`.
    - `linkedWaybilllessOrderIds` (`HashSet<int>`) for rows where `DmsOrderId.HasValue && string.IsNullOrWhiteSpace(d.DmsWaybillNo)`.
    - `linkedAllOrderIds` (`HashSet<int>`) for all rows where `DmsOrderId.HasValue` (used only when the incoming DMS order itself has no `WaybillNo`).
  - Exclude an incoming order `o` only when:
    - `!string.IsNullOrWhiteSpace(o.WaybillNo)` → `linkedWaybills.Contains(o.WaybillNo.Trim()) || linkedWaybilllessOrderIds.Contains(o.OrderId)`
    - `string.IsNullOrWhiteSpace(o.WaybillNo)` → `linkedAllOrderIds.Contains(o.OrderId)`
- [x] **`GetAllDeliveriesAsync` (L1850–1945):**
  - Apply the exact same `existingWaybills` + `existingWaybilllessOrderIds` + `existingAllOrderIds` rule when deduplicating `pendingOrders` into the Delivery Summary list so `WB-2026-918672` is not skipped there either.

#### 1.2 STARS Frontend (`frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx` & `frontend/src/utils/dmsSyncUtils.ts`)
- [x] **`frontend/src/utils/dmsSyncUtils.ts` (`recordCreatedDmsOrder`):**
  - When `waybillNo` is non-empty, store only the normalized `waybillNo` in `stars_created_dms_orders` (do not also store bare numeric `orderId` when a waybill is present, preventing future `orderId` reuse from hiding new orders). Only store `String(orderId)` when `waybillNo` is absent.
- [x] **`frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx` (`isOrderCreatedAsTask`):**
  - For `createdOrderKeys`: when `wbLower` is non-empty, check `createdOrderKeys.has(wbLower)` (not bare `orderIdStr`); fall back to `createdOrderKeys.has(orderIdStr)` only when `wbLower` is empty.
  - For `liveDeliveries` and `allKnownTasks`: when both `wbLower` and `d.dmsWaybillNo` (or `del.dmsWaybillNo`) are non-empty, match **only** by `waybillNo`; fall back to `dmsOrderId === o.orderId` only when either side lacks a `waybillNo`.
- [x] Merge `step-1-waybill-authoritative-dedup-backend-and-frontend` into `fix/stars-dms-integ1-orderid-collision`.

> **Phase 1 notes:**
> - `GetAllDeliveriesAsync` also keeps the sets current after each pending order is appended (a waybill-less order goes into the waybill-less set), and trims waybills before comparing.
> - `getCreatedDmsOrderKeys` now lowercases and trims stored keys on read. `AIAssignmentView.tsx` writes `stars_created_dms_orders` directly with the waybill in its original casing. Before, the bare `orderId` it also stored covered that; now that lookups go by waybill, the mismatched casing would have stopped matching. The file was not modified.
> - Phase 1 check: `DmsIntegration` backend tests 85/85 passed; the 21 PreDelivery/Dms/TaskViewDms vitest files passed (139/139); `tsc --noEmit` shows no errors in the touched files (222 pre-existing elsewhere). Full regression and the new edge-case tests belong to Phase 2.

---

### Phase 2: Regression Tests, Edge-Case Verification, Archive, Report & PR
**Step Branch:** `step-2-verification-archive-report-and-pr` (from `fix/stars-dms-integ1-orderid-collision`)

#### 2.1 Targeted Unit & Regression Tests
- [x] **STARS Backend (`backend/Tests/DmsIntegration/DmsIntegrationTests.cs`):**
  - Edge case 1: Existing `TaskDeliveryDetail` with `DmsOrderId = 205, DmsWaybillNo = "WB-2026-000205"` does **not** hide incoming DMS order `OrderId = 205, WaybillNo = "WB-2026-918672"` in `GetPendingOrdersAsync` or `GetAllDeliveriesAsync`.
  - Edge case 2: Existing `TaskDeliveryDetail` with matching `DmsWaybillNo = "WB-2026-918672"` (even with a different `DmsOrderId`) **does** hide it.
  - Edge case 3: Legacy `TaskDeliveryDetail` with `DmsOrderId = 205, DmsWaybillNo = null` **still** hides incoming `OrderId = 205`.
  - Edge case 4: Incoming DMS order with empty `WaybillNo` and `OrderId = 205` still matches existing `DmsOrderId = 205`.
- [x] **STARS Frontend (`frontend/src/test/PreDeliveryLatestOrderSortingAndPerf.test.tsx` / `PreDeliveryTab.test.tsx`):**
  - Edge case 5: `liveDeliveries` / `allKnownTasks` row with `dmsOrderId: 205, dmsWaybillNo: "WB-2026-000205"` does **not** hide incoming `orderId: 205, waybillNo: "WB-2026-918672"`.
  - Edge case 6: Legacy `localStorage` entry `["205"]` does **not** hide incoming `orderId: 205, waybillNo: "WB-2026-918672"`, while `recordCreatedDmsOrder(205, "WB-2026-918672")` stores only `"wb-2026-918672"` and hides that exact waybill.
- [x] **Full Regression Runs:**
  - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
  - `npm --prefix frontend test`
  - `npm --prefix frontend run build`

#### 2.2 Archive, Final Report & PR
- [x] Tick all completed checkboxes in this plan and archive it to `docs/archived_implementation_plans/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_PLAN.md`.
- [x] Write comprehensive final report to `docs/reports/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_REPORT.md` (files modified, verified root cause, regression & edge-case test results).
- [x] Merge `step-2-verification-archive-report-and-pr` into `fix/stars-dms-integ1-orderid-collision`, push backup & feature branches, and open PR to `origin/main` via `gh pr create` with zero AI attribution.

> **Phase 2 notes:**
> - Backend: one `[Theory]`, `PendingOrders_WaybillIsAuthoritative_WhenDmsOrderIdIsReused`, with 5 cases (edge cases 1–3, plus edge case 4 against an existing row with a waybill and one without). Each case checks `GetPendingOrdersAsync`, `GetAllDeliveriesAsync` through `GetPendingOrdersAsync`, and `GetAllDeliveriesAsync`'s own dedup. That last check seeds the unfiltered DMS list into the pending-orders cache, because `GetPendingOrdersAsync` would otherwise filter first.
> - Frontend: 5 tests in a new `describe` block in `PreDeliveryLatestOrderSortingAndPerf.test.tsx`. They cover edge case 5 through both `tasks` (`allKnownTasks`) and `/api/dms-integration/deliveries` (`liveDeliveries`, which loads only after leaving the Pending sub-tab), and edge case 6. They also check that the Phase 1 lowercase-on-read note works for keys stored in original casing (`AIAssignmentView`), and that the "Awaiting STARS Task" count matches the visible rows.
> - Run against the pre-fix code (`41a7d91`), 2 of 5 backend cases fail: edge case 1, and edge case 2 because the old `GetAllDeliveriesAsync` did not trim stored waybills. All 5 new frontend tests fail there too. With the fix, all pass.
> - Full runs: backend **2,190/2,190**; frontend vitest **92 files / 1,013 tests**; `npm run build` succeeded; `tsc --noEmit` 222 errors, all pre-existing, none in touched files. No production code changed in Phase 2.
