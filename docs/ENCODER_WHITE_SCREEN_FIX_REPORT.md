# Encoder (`ENC001`) Login White-Screen Fix Report

**Date:** 2026-11-30  
**Affected Role / Route:** `Encoder` (and all operational employee roles routed to `/OpEmployee_Dashboard`: `Encoder`, `Dispatcher`, `Courier`, `Accountant`)  
**Fix Branch:** `fix/employee-dashboard-useref`  
**Target Branch:** `origin/refactoring/bug-fix`  
**Related Optimization:** [TASK_BOARD_OPTIMIZATION_REPORT.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/TASK_BOARD_OPTIMIZATION_REPORT.md) / [task-board-update-optimization.md](file:///e:/Capstone%20Project/CAPSTONE-2/STARS/docs/archive/plans/task-board-update-optimization.md)

---

## 1. Incident Summary

After merging `feature/task-board-update-optimization` into `origin/refactoring/bug-fix`, logging in as `ENC001` (`Rivichi Encoder`, role `Encoder`) resulted in a blank white screen on the deployed frontend (`https://stars-two-chi.vercel.app`).

The browser console reported:
```text
Uncaught ReferenceError: useRef is not defined
    at Vde (https://stars-two-chi.vercel.app/assets/index-II64VtVU.js:187:495903)
```

---

## 2. Root Cause Analysis

1. **Missing Hook Import in `OpEmployee_Dashboard.tsx`:**  
   In commit `065f149` (`feat(frontend): single-request drop and optimistic UI with rollback on employee board`), a duplicate-drop guard was added inside `EmployeeDashboard` (`frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`, line 2599):
   ```tsx
   const pendingMoveIdsRef = useRef<Set<string>>(new Set());
   ```
   However, `useRef` was omitted from the React import at line 1:
   ```tsx
   import React, { useEffect, useState, useCallback, useMemo } from 'react';
   ```
2. **Why It Bypassed Build & Test Gates:**
   - **Vite Production Build (`vite build`):** Uses `@vitejs/plugin-react-swc` and Rolldown to transpile TypeScript without running `tsc --noEmit` type-checking, so the build succeeded and emitted an unresolvable global `useRef` reference in the production bundle.
   - **Vitest Suite (`npm test`):** `EmployeeBoardOptimisticUpdate.test.tsx` tested a standalone mock hook (`useBoardOptimisticMove`) with its own `useRef` import rather than rendering `OpEmployee_Dashboard.tsx`, and `EmployeeDashboard.test.tsx` tests the System Admin org-structure `EmployeeDashboard` component rather than `OpEmployee_Dashboard.tsx`.
3. **Runtime Impact:**  
   When `ENC001` (or any `Encoder`, `Dispatcher`, `Courier`, or `Accountant`) logged in, `main.tsx` routed them to `/OpEmployee_Dashboard`, immediately executing `EmployeeDashboard`, throwing `ReferenceError: useRef is not defined`, and crashing the React render tree to a blank white page.

---

## 3. Fix Implemented

Added `useRef` to the React import on line 1 of `frontend/src/Pages/OpEmployee_Dashboard/OpEmployee_Dashboard.tsx`:

```tsx
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
```

This is a zero-overhead, direct fix that preserves the `pendingMoveIdsRef` duplicate-drop optimization without introducing any extra wrapper code or state re-renders.

---

## 4. Verification

- **Frontend Test Suite (`npm --prefix frontend test`):**  
  `61` test files passed, `597` tests passed (`vitest run`).
- **Frontend Production Build (`npm --prefix frontend run build`):**  
  Succeeded cleanly (`vite build`, `2728` modules transformed).
- **TypeScript Check (`tsc -p frontend/tsconfig.json --noEmit`):**  
  Confirmed `OpEmployee_Dashboard.tsx` no longer reports `TS2552: Cannot find name 'useRef'`.
