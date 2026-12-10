# Department Reactivation Persistence & Startup Seeding Performance Report

**Date:** 2026-12-10
**Branch:** `fix/dept-reactivation-persistence-and-seeding-perf` (step branches 1–2 merged)
**Plan:** `docs/archived_implementation_plans/DEPARTMENT_REACTIVATION_PERSISTENCE_AND_SEEDING_PERF_PLAN.md`

---

## 1. Summary

In **Organizational Structure → Departments**, a department reactivated by a Manager (or a newly created custom department) showed as Active, then silently reverted to Inactive after any backend restart or App Service idle recycle. Its employees and job positions were also moved to a default department. The cause was the startup seeder, not the reactivation endpoint, which persisted correctly. This work makes startup seeding non-destructive and idempotent, cuts its database round-trips, and hardens the related confirmation dialogs.

## 2. Root Causes Resolved

| ID | Area | Resolution |
| :-- | :-- | :-- |
| RC-1 | Backend | `SeedDefaultDepartmentsAsync()` no longer deactivates every department whose name is not one of the three defaults, and no longer migrates their users and positions. Reactivated and custom departments keep their state across restarts. |
| RC-2 | Backend | Existing default departments keep their `IsActive` value (a Manager's deactivation is respected); only an empty `Description` is backfilled. Default names match case-insensitively. Duplicate names no longer throw (`ToDictionary` replaced by a first-active lookup), and the fallback no longer indexes a dictionary key that may be missing. Orphaned active users (no department, or an inactive one) are assigned by role to an active default department, with a fallback; users in active custom departments are never moved. |
| RC-3 | Backend | Startup seeding is set-based: departments are read once, default positions are checked with one `(DepartmentId, Name)` query, and `SaveChangesAsync()` runs only when something changed. `ActivateAsync` and `DeleteAsync` check the Manager role with `AsNoTracking().AnyAsync(...)` instead of `Users.FindAsync`. |
| RC-4 | Frontend | `DepartmentsView` and `PositionsView` pass `isLoading` to `ConfirmationModal` while a Reactivate/Deactivate request is in flight and block cancel meanwhile, so a double click sends one request. The unused `CLIENT_DEPARTMENTS` constant was removed. |

## 3. Files Changed

**Backend:** `Modules/OrganizationalStructure/DepartmentService.cs`, `Tests/OrganizationalStructure/DepartmentAndJobPositionServiceTests.cs` (restart-persistence, edge-case and benchmark tests).

**Frontend:** `Pages/SystemAdmin_Dashboard/OrgStructureTab/OrgStructureTab.tsx`, `test/OrgStructureDeactivatedFilter.test.tsx`.

**Docs:** the implementation plan (archived) and this report.

No new NuGet or npm packages and no database migrations.

## 4. Test Results

| Suite | Result |
| :-- | :-- |
| Backend `--filter OrganizationalStructure` | 46 passed, 0 failed |
| Backend full (`Backend.Tests`) | 2,204 passed, 0 failed |
| Frontend full (`vitest run`) | 92 files / 1,016 tests passed, 0 failed |
| `npx tsc --noEmit` | 222 errors, all pre-existing; the 10 in `OrgStructureTab.tsx` are at lines 2900+, outside every changed hunk |
| `npm run build` | succeeds |

### Edge-case coverage (plan section 4)

- **EC-1 / EC-3:** reactivated legacy and custom departments stay active, with their users and positions, across repeated seeding runs.
- **EC-2:** a new custom department keeps its users and positions through a restart.
- **EC-4:** a deactivated default department stays inactive and receives no new default positions.
- **EC-5:** a fresh database gets three default departments and nine default positions.
- **EC-6:** duplicate default names (inactive plus active) and differently cased names do not throw and create no duplicates.
- **EC-7 / EC-8:** only orphaned active users are assigned (by role, with fallback to another active default); users in active custom or reactivated departments are untouched. With every default department inactive, seeding does not throw and leaves users unassigned.
- **EC-9:** while the activate request is pending, the confirm button is disabled and repeated clicks send one `PATCH`.
- **EC-10:** a non-manager is rejected by the lightweight `AnyAsync` role check.
- `SeedDefaultPositionsAsync()` run twice inserts the nine defaults once.
- An already-seeded restart performs no writes.

### Performance

Benchmark with 200 custom departments, 500 positions and 1,000 users (100 unassigned), run on the development machine against the in-memory test database:

| Scenario | Time |
| :-- | :-- |
| First start (seeding departments and positions) | 20.77 ms |
| Already-seeded restart (best of 3) | 2.78 ms |

Both are asserted under the 100 ms threshold. The former per-department loop (`2K` extra queries) is gone, so query count no longer grows with the number of custom departments.

## 5. Notes

- `OrgStructureQueryBenchmarkTests` use timing thresholds and can fail under heavy parallel load; they pass when run alone.
- Frontend runs leave untracked `STARS_Delivery_Summary_Report_*.pdf` artifacts in `frontend/`; they are not part of this change.
