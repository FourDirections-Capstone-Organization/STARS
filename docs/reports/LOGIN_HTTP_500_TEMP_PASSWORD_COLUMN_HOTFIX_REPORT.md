# Hotfix: Unified Login Rejects Every Account (HTTP 500 after PR #119)

**Date:** 2026-12-10
**Branch:** `fix/temp-password-expiry-startup-ddl` → `main`
**Backup branch:** `backup/main-before-temp-password-ddl-hotfix`

## Symptom

After PR #119 (verify-first onboarding) deployed at 02:16 UTC, the unified login portal (Capstone-Frontend-Integration) showed "invalid" for MGR001. The portal was not at fault: the STARS API failed every login.

```
POST https://stars-…azurewebsites.net/api/Auth/login
{"identifier":"ZZPROBE000","password":"…"}      (an ID that does not exist)
→ HTTP 500 {"isSuccess":false,"message":"An unexpected server error occurred. Please try again later."}
```

An unknown ID should return a generic invalid-credentials response, not a 500. So every account was affected, not just MGR001.

## Root Cause

PR #119 added the nullable column `Users.TempPasswordExpiresAtUtc` through the EF migration `20261210014854_AddTempPasswordExpiresAtUtc` only.

At startup, production runs `DatabaseStartupDdl.ApplyStartupDdlAsync` and then `MigrateAsync`, which is wrapped in a try/catch that only logs a warning. Every earlier `Users` column (lockout, MFA, TOTP, archive, etc.) also has an `ADD COLUMN IF NOT EXISTS` line in the startup DDL, because migrations do not reliably apply in production. The new column had no such line. With migrate failing, the column was missing. EF selects every mapped column in each `Users` query, so the login lookup threw a Postgres "column does not exist" error and returned HTTP 500.

The unit tests did not catch this because they use the InMemory provider, which has no schema.

## Fix

| File | Change |
| :--- | :--- |
| `backend/Data/DatabaseStartupDdl.cs` | `ALTER TABLE "Users" ADD COLUMN IF NOT EXISTS "TempPasswordExpiresAtUtc" timestamp with time zone NULL;`. This is idempotent and matches the migration (nullable, no default, so existing accounts keep `NULL` = no expiry). |
| `backend/Tests/DatabaseStartupDdlUserColumnsTests.cs` (new) | Guard test: every column EF maps on `Users` must be either in the original baseline or added by an idempotent startup DDL line. Without the fix it fails and names `TempPasswordExpiresAtUtc`, so a future `Users` column cannot repeat this outage. |

No application logic changed, and no data is modified.

## Verification

| Check | Result |
| :--- | :--- |
| Guard test without the DDL fix | Fails: `Users columns without an idempotent startup DDL line: TempPasswordExpiresAtUtc` |
| Guard test with the fix | Passes |
| `dotnet test backend/Tests/Backend.Tests.csproj -c Release` | 2131 / 2131 passed (one timing benchmark failed once under CPU contention and passed when run alone and on the full rerun) |
| Production probe after deploy (PR #120, deployed 02:52 UTC) | `POST /api/Auth/login` with an unknown ID → HTTP 200 `{"isSuccess":false,"message":"Invalid credentials"}` (was HTTP 500). Login works again. |
