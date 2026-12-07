# Historical Incident & Remediation Report: SEC-08 False-Positive Audit Finding After BE-4 Optimization

**Date:** 2026-11-30  
**Domain:** SEC-08 — Session Revocation Guard on Logout & Resuscitation Prevention (`CWE-613`, `OWASP A07:2021`)  
**Related Plan / Optimization:** `docs/archive/plans/login-performance-optimization.md` (Phase 2 BE-4 & Phase 4 Step 9)  
**Affected Files:**
- `backend/Middleware/SessionTimeoutMiddleware.cs` (inspected; runtime behavior verified intact)
- `scripts/generate-security-audit-pdf.mjs` (fixed static check)
- `docs/STARS_Security_Audit_Report.pdf` (regenerated: 21/21 COMPLIANT / VERIFIED)

---

## 1. Executive Summary

Following the login performance optimization (`feature/login-performance-optimization`, merged into `refactoring/bug-fix` via commit `3386b6a`), running the automated security audit script (`node scripts/generate-security-audit-pdf.mjs`) reported **20/21 domains COMPLIANT / VERIFIED** with **1 actionable finding**:

> `SEC-08`: `SessionTimeoutMiddleware does not terminate session when LastActivityAt is null.`

Investigation confirmed that **runtime session termination was never broken**. Instead, the **BE-4** performance optimization (`commit 1fe889f`) refactored `SessionTimeoutMiddleware` to use a lightweight `AsNoTracking()` projection (`sessionState`) instead of loading a full tracked `User` entity (`user`). Because `scripts/generate-security-audit-pdf.mjs` performed a brittle literal substring check for `!user.LastActivityAt.HasValue`, it failed to match `!sessionState.LastActivityAt.HasValue` and raised a false-positive finding.

---

## 2. Root Cause Analysis

### 2.1 Before BE-4 (`commit c4f73db`)
In the original SEC-08 implementation, `SessionTimeoutMiddleware.InvokeAsync` loaded the entire `User` entity with change tracking on every authenticated request:

```csharp
var user = await db.Users.FindAsync(userId);
...
if (!user.LastActivityAt.HasValue)
{
    context.Response.StatusCode = 401;
    await context.Response.WriteAsJsonAsync(new
    {
        message = "Session is terminated or logged out. Please log in again.",
        code = "SESSION_TERMINATED"
    });
    return;
}
```

### 2.2 After BE-4 (`commit 1fe889f`)
To eliminate unnecessary column reads and EF Core change-tracking overhead on the hot path, BE-4 replaced `db.Users.FindAsync(userId)` with a 3-column `AsNoTracking()` projection into `sessionState`:

```csharp
var sessionState = await db.Users
    .AsNoTracking()
    .Where(u => u.Id == userId)
    .Select(u => new { u.IsActive, u.IsDeactivated, u.LastActivityAt })
    .FirstOrDefaultAsync();
...
if (!sessionState.LastActivityAt.HasValue)
{
    context.Response.StatusCode = 401;
    await context.Response.WriteAsJsonAsync(new
    {
        message = "Session is terminated or logged out. Please log in again.",
        code = "SESSION_TERMINATED"
    });
    return;
}
```

### 2.3 Why `generate-security-audit-pdf.mjs` Flagged SEC-08
In `scripts/generate-security-audit-pdf.mjs` (line 175), Check 8 (`SEC-08`) validated `SessionTimeoutMiddleware.cs` using:

```js
if (!middleware.includes('SESSION_TERMINATED') || !middleware.includes('!user.LastActivityAt.HasValue')) {
  throw new Error('SessionTimeoutMiddleware does not terminate session when LastActivityAt is null.');
}
```

Because `user.LastActivityAt` was renamed to `sessionState.LastActivityAt` in the projection, `.includes('!user.LastActivityAt.HasValue')` returned `false`, even though the `SESSION_TERMINATED` guard and HTTP 401 enforcement remained functionally identical.

---

## 3. Solution Implemented

Rather than reverting the BE-4 `AsNoTracking()` hot-path optimization or renaming `sessionState` back to `user` (which would misrepresent an anonymous projection as a full `User` entity), the static check in `scripts/generate-security-audit-pdf.mjs` was updated to match any identifier performing the null-activity guard:

```js
const middleware = await fs.readFile('backend/Middleware/SessionTimeoutMiddleware.cs', 'utf8');
if (!middleware.includes('SESSION_TERMINATED') || !/!\s*\w+\.LastActivityAt\.HasValue/.test(middleware)) {
  throw new Error('SessionTimeoutMiddleware does not terminate session when LastActivityAt is null.');
}
```

This keeps the fix minimal, preserves the BE-4 runtime performance improvement (`AsNoTracking()` 3-column projection with zero writes when `inactiveMinutes < 1`), and ensures the audit script continues to enforce both the `SESSION_TERMINATED` response code and the `!<var>.LastActivityAt.HasValue` check.

---

## 4. Verification

1. **Security Unit Tests (`SessionRevocationSecurityTests`):**
   - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release --filter "FullyQualifiedName~SessionRevocationSecurityTests"`
   - Result: **5/5 passed** (`InvokeAsync_LoggedOutUserWithNullLastActivity_Returns401AndPreventsResuscitation` verified HTTP 401 and `LastActivityAt` remains `null`).
2. **Full Backend Test Suite:**
   - `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`
   - Verified all tests pass with 0 failures.
3. **Security Audit PDF Generation:**
   - `node scripts/generate-security-audit-pdf.mjs`
   - Result: **21/21 domains COMPLIANT / VERIFIED** (`0 Actionable Penetration Findings`), regenerating `docs/STARS_Security_Audit_Report.pdf`.
