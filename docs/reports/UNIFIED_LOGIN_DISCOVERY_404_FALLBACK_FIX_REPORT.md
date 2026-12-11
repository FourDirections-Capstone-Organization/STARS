# Unified Login Discovery 404 Fallback Fix Report

**Date:** 2026-12-11
**Repository changed:** Capstone-Frontend-Integration (pushed directly to `main`)
**Related:** `docs/reports/UNIFIED_LOGIN_SYSTEM_DISCOVERY_AND_EMPLOYEE_ID_OVERHAUL_REPORT.md` (STARS PR #131, portal PR #17)

---

## 1. Symptom

On the Unified Login page (`https://speedex-system.vercel.app/login`), the system lookup failed:

```
POST https://speedex-system.vercel.app/api/stars/api/Auth/discover-systems
HTTP/2 404, content-length: 0, 2026-12-11 02:17:25 UTC
```

## 2. Root Cause

**Why the endpoint returned 404 (transient).** Both PRs were merged at 02:11–02:12 UTC. The portal is a Vercel static build and was live within about a minute. The STARS backend went through CI/CD (`main_STARS.yml`): the build and tests finished at 02:13:33, and the Azure Web App deploy finished at 02:15:21. The App Service then restarts on the new build. At 02:17:25 the old STARS build, which has no `discover-systems` route, was still answering, and ASP.NET returns an empty-body 404 for an unknown route. The Vercel rewrite `/api/stars/(.*)` was correct throughout.

Checked after the restart: `POST /api/Auth/discover-systems` returns **200** both on the Azure host and through `https://speedex-system.vercel.app/api/stars/...`. `/api/Auth/login` and `/api/User/next-employee-number` respond as expected (400 for an empty body, 401 without a token).

**Why it mattered (the defect).** `discoverSystemsForIdentifier()` in `src/utils/systemDiscovery.ts` treated every 4xx except 429 as "this identifier exists in no system" (`{ systems: [], degraded: false }`). A 404 therefore hid the system dropdown, and submitting showed `Invalid Employee ID or password.` While the endpoint was missing, nobody could sign in. The same would happen after a STARS rollback, if the frontend deploys before the backend again, or if a proxy route breaks. The plan requires the opposite: when discovery is unavailable, offer all systems so the user is never locked out.

## 3. Fix

`src/utils/systemDiscovery.ts`:

| Response | Before | After |
| :-- | :-- | :-- |
| 200 | parsed | parsed (unchanged) |
| 400 (STARS rejected the identifier) | no systems | no systems (unchanged) |
| 429 | degraded, all systems offered | unchanged |
| 404 / 405 / other 4xx | **no systems, sign-in blocked** | next candidate (proxy, then direct URL), then degraded: all 3 systems offered |
| 5xx / network error / timeout | next candidate, then degraded | unchanged |

Degraded results are not cached, so the next lookup uses the real endpoint as soon as it is available. Credentials still go only to the system the user picks, so this does not reintroduce the password fallback.

The STARS backend needed no change. No new packages.

## 4. Tests

Three tests added to `tests/auth-routing-and-proxy.test.mjs` (Identifier-First System Discovery block), using the real `systemDiscovery.ts`:

1. A 404 from every candidate gives `degraded: true`, tries proxy then direct URL, offers STARS, DMS and FOMS as the fallback, and is not cached.
2. A 404 from the proxy falls over to the direct STARS URL and uses its answer.
3. A 400 still means "no systems" and makes no second request.

| Check | Result |
| :-- | :-- |
| `npm test` with the fix | 123 / 123 passed (120 before + 3 new) |
| `npm test` with the old `systemDiscovery.ts` | the 404 tests fail (121 pass, 2 fail), so the tests catch the defect |
| `npx tsc --noEmit` | clean |
| `npm run build` | succeeds |

## 5. Deployment Note

For future releases that add a STARS endpoint the portal depends on, merge and deploy STARS first and merge the portal after the STARS App Service has restarted. With this fix, the portal falls back gracefully if the order is reversed.
