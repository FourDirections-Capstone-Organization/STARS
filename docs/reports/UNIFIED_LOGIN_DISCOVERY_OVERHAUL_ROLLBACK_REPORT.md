# Unified Login Discovery & Employee ID Overhaul Rollback Report

**Date:** 2026-12-11
**Repositories:** STARS and Capstone-Frontend-Integration (`main` in both)

---

## 1. Summary

At the owner's request, `main` in both repositories was restored to the pre-implementation backups taken before the Unified Login System Discovery & Employee ID Overhaul. The overhaul, including the later 404 fallback fix, is preserved on new backup branches so it can be restored at any time.

The rollback was done with a normal commit whose tree equals the backup (`git read-tree -u --reset <backup>`), so no history was rewritten and no force-push was needed. `git diff <backup> HEAD` is empty in both repositories.

## 2. Branches and Commits

| | STARS | Capstone-Frontend-Integration |
| :-- | :-- | :-- |
| Restored state (pre-implementation backup) | `backup/main-before-unified-login-discovery-and-id-overhaul` = `558963f` | `backup/main-before-unified-login-system-discovery` = `5925fa1` |
| Overhaul state saved (`main` before rollback) | `backup/main-with-unified-login-discovery-and-id-overhaul` = `3e6dadf` | `backup/main-with-unified-login-system-discovery` = `ff640c5` |
| Rollback commit on `main` | `045b533` | `39d2e77` |

Reverted: STARS PR #131 (discovery endpoint, `AAA-NNN` IDs, prefix UI, tests, plan archive and report), portal PR #17 (identifier-first login, strict routing, `normalizeEmployeeId` change) and portal commit `ff640c5` (404 fallback). The STARS reports for the overhaul and the 404 fix leave `main` with the rollback and remain on the `with-...` backup branch.

## 3. Verification (on the rollback commits, before pushing)

| Suite | Result | Pre-overhaul baseline |
| :-- | :-- | :-- |
| STARS backend `dotnet test` | 2,204 / 2,204 passed | 2,204 |
| STARS frontend `vitest run` | 1,014 / 1,016 in the full run; the 2 failures were 5 s timeouts while the backend suite ran at the same time (`DeliveryAnalyticsDriverNames`, `OrgStructureAssignmentAndTransfers`), and both files passed 17 / 17 when rerun alone | 1,016 |
| STARS frontend `npm run build` | succeeds | succeeds |
| Portal `npm test` | 99 / 99 passed | 99 |
| Portal `npx tsc --noEmit` / `npm run build` | clean / succeeds | clean / succeeds |

Live check after deployment: see section 5.

## 4. Data Notes

- No database migrations were part of the overhaul, so the schema needs no change.
- Employees registered in STARS while the overhaul was live keep their `AAA-NNN` Employee IDs. The restored generator only reads purely numeric IDs, so it ignores them and continues the 4-digit sequence; the two formats coexist and stay unique.

## 5. Live Deployment Check

- **STARS:** CI and CD for `045b533` passed (deploy finished 02:46:01 UTC). From 02:49:19 UTC the live backend served the restored build, checked both on the Azure host and through `https://speedex-system.vercel.app/api/stars`:

  | Request | Result | Meaning |
  | :-- | :-- | :-- |
  | `POST /api/Auth/discover-systems` | 404 | endpoint removed, as before the overhaul |
  | `POST /api/Auth/login` with an empty body | 400 validation error | login endpoint up |
  | `POST /api/Auth/login` with an unknown ID and wrong password | `{"isSuccess":false,"message":"Invalid credentials"}` | normal pre-overhaul response |
  | `GET /api/User/next-employee-number` without a token | 401 | endpoint up and protected |

- **Portal:** Vercel serves the restored build. Its `LoginPage` chunk calls `/api/Auth/login` and contains no `discover-systems` call, so the Unified Login uses the original sequential STARS → DMS → FOMS sign-in again.

This report is the only file on STARS `main` that is not part of the restored backup tree.

## 6. How to Restore the Overhaul

In each repository, create a commit on `main` whose tree equals the `with-...` backup and push it:

```
git checkout --detach origin/main
git read-tree -u --reset origin/backup/main-with-unified-login-discovery-and-id-overhaul   # STARS
git read-tree -u --reset origin/backup/main-with-unified-login-system-discovery           # portal
git commit -m "..."; git push origin HEAD:main
```

Deploy STARS first and push the portal after the STARS App Service has restarted, so the portal never calls a discovery endpoint that is not live yet.
