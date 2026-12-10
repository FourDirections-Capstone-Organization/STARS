# STARS–DMS Integration 1: Pending Orders Hidden by `DmsOrderId` Collision — Final Report

**Date:** 2026-12-10
**Plan:** `docs/archived_implementation_plans/STARS_DMS_INTEG1_PENDING_ORDERS_FIX_PLAN.md`
**Branch:** `fix/stars-dms-integ1-orderid-collision` (from `origin/main` at `41a7d91`). Backup: `backup/main-before-stars-dms-integ1-orderid-collision-fix`.
**Pull request:** https://github.com/FourDirections-Capstone-Organization/STARS/pull/129
**Scope:** STARS only. DMS needed no changes.
**Dependencies:** no new NuGet or npm packages.

## 1. Symptom

New DMS orders, such as `WB-2026-918672` (DMS `id: 205`, `Pending`), did not appear in **Pre-Delivery Validation**, even after **Refresh Orders**, and the pending count stayed at 71. DMS served the order correctly, and STARS `GET /api/dms-integration/pending-orders` answered `200 OK` in 148–378 ms, so timeouts, rate limits and DMS downtime were ruled out.

## 2. Root cause

DMS was reseeded (seeded orders end at `id: 200`), so new orders get auto-increment IDs `201, 202, … 205` again. STARS `TaskDeliveryDetails` still holds rows from earlier DMS orders with those same `DmsOrderId` values but **different** waybills.

STARS treated an incoming order as "already a task" when **either** its `OrderId` **or** its waybill matched an existing record. A reused `OrderId` alone was enough to hide a brand-new order. The same rule existed in four places:

| Layer | Location | Old rule |
| :--- | :--- | :--- |
| Backend | `DmsIntegrationService.GetPendingOrdersAsync` | Excluded when `linkedDmsOrderIds` contained `OrderId`, even with a different waybill. |
| Backend | `DmsIntegrationService.GetAllDeliveriesAsync` | Skipped a pending order when `existingDmsOrderIds` contained `OrderId`, before looking at the waybill. Waybills were compared without trimming. |
| Frontend | `PreDeliveryTab.isOrderCreatedAsTask` | Matched `createdOrderKeys`, `liveDeliveries` and `allKnownTasks` on the bare `orderId`. |
| Frontend | `dmsSyncUtils.recordCreatedDmsOrder` | Stored the bare `orderId` in `localStorage` (`stars_created_dms_orders`) next to the waybill, so any later reuse of that ID was hidden. |

## 3. Fix: the waybill decides

For an incoming DMS order `o` and an existing STARS record `d`:

1. If both have a waybill, they are the same order **only if** the waybills match (trimmed, case-insensitive). A matching `OrderId` with a different waybill is a collision, not a duplicate.
2. If either side has no waybill (a legacy row), fall back to `OrderId == DmsOrderId`.

The backend and the frontend apply the same rule, so they cannot disagree. Lookups stay O(1) hash-set checks (`linkedWaybills`, `linkedWaybilllessOrderIds`, `linkedAllOrderIds`), with no extra database queries. `recordCreatedDmsOrder` now stores only the normalized waybill, plus the bare `orderId` only for waybill-less orders. `getCreatedDmsOrderKeys` lowercases and trims keys on read, so keys that `AIAssignmentView.tsx` writes in their original casing still match.

## 4. Files changed (vs `origin/main`)

**Production (3):**
- `backend/Modules/DmsIntegration/DmsIntegrationService.cs`: `GetPendingOrdersAsync`, `GetAllDeliveriesAsync`.
- `frontend/src/components/PreDeliveryTab/PreDeliveryTab.tsx`: `isOrderCreatedAsTask`.
- `frontend/src/utils/dmsSyncUtils.ts`: `recordCreatedDmsOrder`, `getCreatedDmsOrderKeys`.

**Tests (2):**
- `backend/Tests/DmsIntegration/DmsIntegrationTests.cs`: `PendingOrders_WaybillIsAuthoritative_WhenDmsOrderIdIsReused` (5 cases).
- `frontend/src/test/PreDeliveryLatestOrderSortingAndPerf.test.tsx`: new `DMS order ID collision: waybill-authoritative dedup` block (5 tests).

**Docs:** the archived plan and this report.

Not modified, as the plan required: DMS, `Program.cs`, `DmsIntegrationController.cs`, `IsMockOrder`, and the polling/UI code.

## 5. Edge-case verification

| # | Case | Expected | Covered by |
| :--- | :--- | :--- | :--- |
| 1 | Existing `DmsOrderId = 205, DmsWaybillNo = "WB-2026-000205"`; incoming `205 / "WB-2026-918672"` | Visible | Backend theory, case 1. Checked in `GetPendingOrdersAsync`, `GetAllDeliveriesAsync`, and `GetAllDeliveriesAsync`'s own dedup fed through the cache. |
| 2 | Existing waybill `" wb-2026-918672 "` with `DmsOrderId = 150` | Hidden | Backend theory, case 2 (also checks trimming and case). |
| 3 | Legacy `DmsOrderId = 205, DmsWaybillNo = null` | Hidden | Backend theory, case 3. |
| 4 | Incoming `205` with no waybill (`null` or `""`) | Hidden by `OrderId` | Backend theory, cases 4a (existing row has a waybill) and 4b (existing row has none). |
| 5 | Known task or live delivery with `dmsOrderId: 205, dmsWaybillNo: "WB-2026-000205"` | Visible | Frontend: one test through the `tasks` prop (`allKnownTasks`), one through `/api/dms-integration/deliveries` (`liveDeliveries`). Both also confirm that a matching waybill and a waybill-less legacy row still hide their orders, and that the "Awaiting STARS Task" count matches. |
| 6 | Legacy `localStorage` `["205"]` | New order with a waybill visible; waybill-less order `206` still hidden | Frontend legacy-key test. |
| 6 | `recordCreatedDmsOrder(205, "WB-2026-918672")` | Stores only `"wb-2026-918672"`; hides that waybill, not a reused `205` with another waybill | Frontend `recordCreatedDmsOrder` test. |
| — | Keys in original casing (`AIAssignmentView`) | Normalized on read | Frontend `getCreatedDmsOrderKeys` test. |

**Do the tests catch the bug?** All 10 new tests were run against the pre-fix code (`41a7d91`). Backend: 2 of 5 cases fail, edge case 1 (the reported bug) and edge case 2, because the old `GetAllDeliveriesAsync` did not trim stored waybills. Frontend: all 5 fail. With the fix, all 10 pass.

## 6. Regression results

| Check | Result |
| :--- | :--- |
| Backend `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release` | **2,190/2,190** passed (39 s): 2,185 before plus 5 new cases. |
| Frontend `npm --prefix frontend test` | **92 files / 1,013 tests** passed. |
| Frontend `npm --prefix frontend run build` | Succeeded. |
| Frontend `npx tsc --noEmit` | 222 errors, all pre-existing (the same count as before the change). None are in the touched files. |

## 7. Deployment notes

- No schema change, no migration, no configuration change.
- Browsers that already hold bare numeric IDs in `stars_created_dms_orders` need no cleanup. Those keys now only apply to waybill-less orders, so they can no longer hide new orders that have a waybill.
- After deployment, `WB-2026-918672` and other new orders whose DMS IDs collide with old STARS rows appear under **Awaiting STARS Task**, and the pending count includes them.
