# Frontend (React + Vite) CI Failure Report & Fix

**Date:** 2026-11-30  
**Related Merge:** `Merge feature/task-board-update-optimization into refactoring/bug-fix`  
**Workflow:** `.github/workflows/ci.yml` (`frontend` job: `npm run build` + `npm test`)

---

## 1. Investigation Findings

Running the CI commands locally (`npm --prefix frontend run build` and `npm --prefix frontend test -- --run`) showed that `vite build` succeeded (`2728 modules transformed`), while `vitest` failed with **3 failing tests across 2 test files** (`594 passed, 3 failed` out of `597`):

1. **`frontend/src/test/DmsPendingForDeliveryStatus.test.tsx` (2 failures)**
   - **Failing tests:**
     - `renders "Pending for Delivery" in detail view stepper summary and does NOT mark stage 7 (Delivered)`
     - `single click on "Sync with DMS" updates delivery status and POD immediately without multiple refreshes`
   - **Root Cause:** Commit `125ad5d` (`fix(frontend): remove obsolete Processing status from delivery steppers`) on `origin/refactoring/bug-fix` transitioned `DmsDeliveryTab.tsx` from a 7-stage delivery stepper to the canonical **6-stage** stepper (`Stage X of 6`). That commit updated `DmsDeliveryStepper.test.tsx`, but left `DmsPendingForDeliveryStatus.test.tsx` asserting `/Stage 1 of 7/i` and `not.toBeInTheDocument()` for `/Stage 7 of 7/i`.

2. **`frontend/src/test/PreDeliveryDueDateAndCourierFix.test.tsx` (1 failure)**
   - **Failing test:**
     - `Scenario 1: normalizes UTC midnight expected delivery to date-only without 08:00 AM shift and renders date-only display`
   - **Root Cause:** The test hardcoded `expectedDelivery: '2026-11-25T00:00:00Z'` and `expectedDeliveryDate: '2026-11-25'`, expecting `dueAt === '2026-11-25T00:00'` and `dms-dateonly-display` to show `25/11/2026`. Once the system clock passed `2026-11-25` (current date `2026-11-30`), `buildPreDeliveryTaskInitialData` in `OpAdmin_Dashboard.tsx` treated `2026-11-25` as a past/historical deadline (`parsed.getTime() <= now.getTime()`) and automatically adjusted `dueAt` to a future SLA deadline (`2026-12-02T09:55`).

---

## 2. Minimal Fixes Applied

1. **`frontend/src/test/DmsPendingForDeliveryStatus.test.tsx`**
   - Updated the two stepper summary assertions from `/Stage 1 of 7/i` and `/Stage 7 of 7/i` to `/Stage 1 of 6/i` and `/Stage 6 of 6/i` to match the canonical 6-stage delivery stepper in `DmsDeliveryTab.tsx`.

2. **`frontend/src/test/PreDeliveryDueDateAndCourierFix.test.tsx`**
   - Replaced the hardcoded past date (`2026-11-25`) in `Scenario 1` with a dynamically computed future date (`now + 5 days`) formatted as `YYYY-MM-DDT00:00:00Z` and `DD/MM/YYYY`, keeping the UTC midnight date-only normalization test deterministic regardless of the current date.

---

## 3. Verification Results

- **Targeted Test Run (`DmsPendingForDeliveryStatus.test.tsx` + `PreDeliveryDueDateAndCourierFix.test.tsx`):**
  - `Test Files  2 passed (2)`
  - `Tests       19 passed (19)`
- **Full Frontend Test Suite (`npm --prefix frontend test -- --run`):**
  - `Test Files  61 passed (61)`
  - `Tests       597 passed (597)`
- **Frontend Production Build (`npm --prefix frontend run build`):**
  - `✓ built in 1.39s` (`2728 modules transformed`, exit code `0`).
