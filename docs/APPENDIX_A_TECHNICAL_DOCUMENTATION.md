# Appendix A: Technical Documentation

**System Name:** Speedex Task Allocation and Recommendation System (STARS)  
**Document Purpose:** Technical System Manual and Architectural Reference  
**Target Platform:** ASP.NET Core 9 (`net9.0`), React 18 / TypeScript 5.6 (Vite 8.0), PostgreSQL 16  

This appendix serves as the technical manual for the **Speedex Task Allocation and Recommendation System (STARS)**. It explains how the system is built, how it connects to other Speedex enterprise platforms, how data is stored and secured, how quality and performance are verified, and how administrators and developers maintain and troubleshoot the application. Technical concepts are paired with plain-language explanations so both technical staff and non-technical stakeholders can understand how the system operates.

---

## A.1 System Architecture

STARS is designed using a **three-tier, decoupled client-server architecture**. In plain terms, the user interface (what employees see in their web browser), the business logic (the server rules and calculations), and the database (where records are permanently saved) are separated into independent layers. Separating these layers improves security, makes updates safer, and allows each part of the system to scale independently.

### A.1.1 Architectural Layers

1. **Presentation Layer (Frontend Web Application)**
   - **Technology:** React 18.3 and TypeScript 5.6 Single Page Application (SPA), compiled with Vite 8.0 and the React SWC compiler (`frontend/vite.config.ts`).
   - **User Interface Libraries:** Styled using Tailwind CSS alongside Material-UI Date Pickers (`@mui/x-date-pickers`), Emotion, Tabler Icons, and Lucide React. Interactive performance charts and scorecards are rendered with Recharts, while client-side document exports use `jsPDF` and `html2canvas`.
   - **Communication and Session Handling:** All network calls pass through a centralized HTTP helper (`frontend/src/api.ts`) and global Axios interceptors (`frontend/src/main.tsx`). These interceptors automatically attach the user's authentication token to outgoing requests, silently renew expired tokens using a refresh token, and redirect the browser if a session times out or an account is deactivated.
   - **Web Hosting:** In containerized local/Docker deployments, static files are served by an Nginx Alpine web server (`frontend/Dockerfile`, `frontend/nginx.conf`) that also proxies `/api/`, `/scalar/`, `/openapi/`, and `/hubs/` traffic to the backend. In cloud production, the frontend is hosted on Vercel (`https://stars-two-chi.vercel.app`).

2. **Application and Business Logic Layer (Backend API)**
   - **Technology:** ASP.NET Core 9 (`net9.0`) Web API running on the 64-bit Kestrel web server (`backend/Program.cs`).
   - **Modular Organization:** Requests enter through **31 API controllers** (`backend/Controllers/`) and are processed by **12 domain modules** (`backend/Modules/`):
     - `AuthenticationAndCredentials` (login, JWT issuance, password resets, email verification)
     - `RoleBasedAccessControl` (permission policies for 6 user roles)
     - `UserAccountManagement` (employee accounts, multi-system access flags, profile updates)
     - `OrganizationalStructure` (departments, job positions, teams, org hierarchy, transfers)
     - `TaskManagement` (task creation, finite-state workflow, comments, attachments, templates, duplicate detection, AI suitability, SLA risk prediction)
     - `DmsIntegration` (outbound courier dispatch, inbound delivery webhooks, POD retrieval)
     - `FomsIntegration` (invoice endorsements, collection alerts, client account sync, liquidation corrections, financial exports)
     - `Analytics` (dashboards, configurable KPI formula engine, reports, daily biomarker scans)
     - `PerformanceEvaluation` (evaluation templates, 360 reviews, AI development plans)
     - `Notifications` (in-app notifications, announcements, overdue/deadline alerts)
     - `Email` (SMTP notifications via MailKit)
     - `Utilities` (CORS origin validation, SHA-256 token hashing, binary file signature inspection)
   - **Document Generation and Background Workers:** Server-side PDF scorecards and operational reports are generated with QuestPDF, and spreadsheet exports use ClosedXML. Four hosted background services run continuously alongside the API to check overdue tasks, generate recurring tasks, run daily SLA biomarker scans, and process queued DMS webhook events.

3. **Data Persistence and External Services Layer**
   - **Primary Database:** PostgreSQL 16 relational database managed through Entity Framework Core 9 (`Npgsql.EntityFrameworkCore.PostgreSQL`).
   - **External Services:** Connects over HTTPS to the Groq Cloud AI API (for natural-language employee suitability explanations and development plans), the Delivery Management System (DMS), the Financial Operations Management System (FOMS), the Speedex Central Single Sign-On (SSO) portal, and an SMTP mail relay (`smtp.gmail.com:587`).

### A.1.2 Deployment Topology

| Environment | Frontend Runtime | Backend Runtime | Database Runtime |
| :--- | :--- | :--- | :--- |
| **Local Development (Bare Metal)** | Vite dev server (HTTPS, proxies `/api` to `localhost:5100`) | `dotnet run` on Kestrel (`http://localhost:5100`) | Local PostgreSQL 16 or Docker PostgreSQL (`localhost:5433`) |
| **Local Container Stack (`docker-compose.yml`)** | Nginx Alpine container (`http://localhost:80`) | .NET 9 ASP.NET Core container (`http://localhost:5100`, internal `8080`) | `postgres:16-alpine` container (host `5433`, internal `db:5432`) + pgAdmin (`http://localhost:5050`) |
| **Cloud Production (Microsoft Azure & Vercel)** | Vercel CDN (`https://stars-two-chi.vercel.app`) | Azure App Service Linux 64-bit container (`southeastasia`, AlwaysOn and HTTP/2 enabled) | Azure Database for PostgreSQL Flexible Server (`max_connections = 100`) |

---

## A.2 Information Systems Integration

STARS does not operate in isolation; it acts as the central task and workforce orchestration hub within the Speedex enterprise ecosystem. Integrations allow departments to share account credentials, dispatch physical deliveries, and coordinate financial collections automatically without manual re-encoding.

### A.2.1 Speedex Central Portal and Single Sign-On (SSO)

- **Purpose:** Allows employees to sign in once at the Speedex Central Portal (`https://speedex-system.vercel.app`) and seamlessly switch between authorized subsystems (STARS, DMS, and FOMS) without logging in repeatedly.
- **How It Works:**
  - Each user record tracks system permissions in `AllowedSystems` (e.g., `"STARS,DMS,FOMS"`), along with subsystem-specific metadata (`DmsRole`, `DmsAreas`, `FomsRole`).
  - When a user moves between the Central Portal and STARS, `frontend/src/components/Auth/authRedirect.ts` handles token handoff via URL hash fragments (`#token=...&refreshToken=...`) and verifies that any `redirect_uri` belongs to an explicitly whitelisted domain (`speedex-system.vercel.app`, `localhost`, or `127.0.0.1`) to prevent open-redirect attacks.
  - `AuthSyncWatcher.tsx` and `useAuthSync.ts` synchronize login and logout events across open browser tabs. When a user signs out of STARS, single-system accounts are returned directly to the Central Login page, while multi-system accounts are returned to the Central Portal selector (unless the logout was caused by inactivity timeout).
  - Cross-system account provisioning in `UserService.cs` and the probe endpoint `GET /api/integration/check-user-exists` prevent duplicate emails or employee numbers across Speedex systems.

### A.2.2 Delivery Management System (DMS) Integration

- **Connected Endpoint:** `DmsIntegration:BaseUrl` (configured for `https://dts-api-gab-byafd0h2aha6a9c9.japaneast-01.azurewebsites.net`) using `X-Api-Key` machine-to-machine (M2M) authentication (`DmsIntegrationService.cs`, `DmsIntegrationController.cs`).
- **Integration Workflows:**
  1. **Outbound Delivery Order Dispatch (Integration 1):** Coordinators attach recipient and shipment details (`TaskDeliveryDetail`) to a STARS task. STARS transmits the order to DMS over HTTPS and stores the returned `DmsOrderId` and waybill number (`DmsWaybillNo`).
  2. **Live Delivery Status and Proof of Delivery (Integration 2):** DMS pushes real-time courier status updates and completion milestones to STARS (`POST /api/integration/dms/status`), or coordinators can manually trigger a pull sync (`POST /api/dms-integration/tasks/{taskId}/sync`). Once delivered, Proof of Delivery (POD) files can be previewed or downloaded securely with role checks (`GET /api/dms-integration/tasks/{taskId}/pod/download`).
  3. **Driver Performance Batch Analytics (Integration 3):** DMS sends periodic batch delivery completion records (`POST /api/integration/dms/performance-batch`) stored in `DmsDeliveryPerformances`, allowing STARS to compute on-time versus late delivery summaries (`GET /api/integration/dms/performance-summary`).
  4. **Failed Delivery Follow-Up and Redelivery Loop (Integration 4):** When a delivery or pickup fails, DMS notifies STARS (`POST /api/integration/dms/failure-followup`), which automatically creates or updates a coordinator follow-up task. Recipients can submit redelivery requests (`POST /api/integration/dms/redelivery-request`), coordinators approve or reject them (`POST /api/integration/dms/redelivery-decision`, enforcing that redelivery cannot occur on the same day as approval), and expired 2-day windows or 3 failed attempts trigger an automatic Return-to-Sender (`RTS`) status back to DMS.
  5. **Order Cancellation Sync (Integration 5):** Cancellation notifications from DMS (`POST /api/integration/dms/cancellation`) preserve the STARS task state machine integrity, record an audit remark, and alert coordinators and managers.

### A.2.3 Financial Operations Management System (FOMS) Integration

- **Connected Endpoint:** `FomsIntegration:BaseUrl` (configured for `https://fomsintegration-amfve2fdccbdgbgy.eastasia-01.azurewebsites.net`) using `X-Api-Key` M2M authentication (`FomsIntegrationService.cs`, `FomsIntegrationController.cs`).
- **Integration Workflows:**
  1. **Physical Invoice Endorsement (Integration 1):** FOMS submits finalized invoices (`POST /api/integration/foms/endorsement-request`) to create endorsement delivery tasks in STARS (`TaskFomsInvoiceDetail`). Once the signed receiving copy is uploaded (`PUT /api/foms-integration/tasks/{taskId}/sign-endorsement`), STARS dispatches a completion callback back to FOMS.
  2. **Payment and Invoice Status Sync (Integration 2):** FOMS pushes real-time payment updates (`POST /api/integration/foms/payment-status`) into `FomsClientFinancialStatuses`, powering financial dashboards (`GET /api/integration/foms/dashboard-summary`).
  3. **Overdue Receivable Routing (Integration 3):** FOMS aging alerts (`POST /api/integration/foms/overdue-alert`) automatically generate Collection Follow-Up tasks (`TaskFomsCollectionDetail`) routed to the appropriate coordinator, who later records collection outcomes back to FOMS.
  4. **Client Account Lifecycle Sync (Integration 4):** Individual and batch client updates (`POST /api/integration/foms/client-sync` and `/batch`) keep `FomsClientAccounts` synchronized and allow managers to assign account coordinators.
  5. **Expense Liquidation Corrections (Integration 5):** FOMS flags rejected or overdue liquidations (`POST /api/integration/foms/liquidation-correction`), creating a correction task (`TaskFomsLiquidationDetail`) where assignees submit corrected receipts and coordinators send the verified callback to FOMS.

### A.2.4 External AI Service and Email Relay

- **Groq Cloud AI (`GroqSuitabilityService.cs`, `AiRecommendationGenerationService.cs`):** Sends structured, metric-grounded prompts to Groq's OpenAI-compatible chat completions endpoint (`https://api.groq.com/openai/v1/chat/completions`, configured model `openai/gpt-oss-120b` in `appsettings.json`, 30-second HTTP timeout) to produce plain-language candidate suitability rationales and employee development plan suggestions. Responses are cached in memory for 60 minutes using a SHA-256 fingerprint of task and candidate metrics. If the API key is missing, rate-limited, or unreachable, `SuitabilityFallbackGenerator` seamlessly supplies deterministic heuristic explanations so task assignment never fails.
- **SMTP Email Service (`EmailService.cs`):** Uses MailKit over TLS (`smtp.gmail.com`, port 587) to send account verification links, password reset emails, and overdue task warnings.

---

## A.4 Database Schema and Data Management

STARS stores all operational, organizational, and analytical records in **PostgreSQL 16**, managed through Entity Framework Core 9 (`backend/Data/AppDbContext.cs`). The schema comprises **39 entity models** (`backend/Models/`) maintained through **33 EF Core migrations** (`backend/Migrations/`), supplemented by an idempotent startup schema verifier (`DatabaseStartupDdl.cs`) and automated default data seeders.

### A.4.1 Core Entity Groups

1. **Identity and Organizational Structure**
   - `Users`: Stores employee identity (`Id` UUID, unique `EmployeeNumber`, unique `Email`, filtered unique `Username`), role (`Manager`, `Coordinator`, `Dispatcher`, `Encoder`, `Courier`, `Accountant`), availability status, department and job position links, multi-system permissions (`AllowedSystems`, `DmsRole`, `DmsAreas`, `FomsRole`), terms acceptance tracking, SHA-256 hashed tokens, and session timestamp (`LastActivityAt`).
   - `Departments` & `JobPositions`: Define organizational units and job roles.
   - `Teams` & `TeamMembers`: Group employees under a team leader. A unique index on `TeamMembers.UserId` guarantees that an employee can belong to only one team at a time.

2. **Task Management and Collaboration**
   - `Tasks`: Central operational table storing `TaskNumber`, title, description, `PriorityLevel` (`Low`, `Medium`, `High`, `Urgent`), `Classification` (`RoutineDailyTask`, `SpecialTask`), finite-state `Status` (`NotStarted`, `InProgress`, `DonePendingReview`, `Completed`, `OnHold`, `Cancelled`), `AssignmentScope` (`SingleEmployee`, `Team`, `Department`), `Deadline`, `RevisedDeadline`, `IsSLALocked`, `SlaRiskLevel`, `IsConfidential`, and workflow remarks (`HoldReason`, `CancellationReason`, `ProgressNotes`, `ReviewRemarks`, `PushBackComment`).
   - `TaskAssignments`: Join table linking tasks to assigned users (unique composite index on `TaskId` and `AssignedUserId`).
   - `TaskAttachments`, `TaskComments`, & `TaskCommentAttachments`: File metadata and threaded discussions linked to tasks. Comments support soft deletion (`IsDeleted`) rather than permanent erasure.
   - `TaskTemplates`: Blueprints for recurring (`Daily`, `Weekly`, `Monthly`) and department-standardized tasks.

3. **External Integration Records**
   - `TaskDeliveryDetails` & `DmsDeliveryPerformances`: Store 1-to-1 delivery order metadata (`DmsWaybillNo`, `DmsOrderId`, courier name, package metadata) and historical courier delivery performance metrics (unique `WaybillNo`).
   - `TaskFomsInvoiceDetails`, `TaskFomsCollectionDetails`, `TaskFomsLiquidationDetails`: Store 1-to-1 FOMS operational details linked to STARS tasks.
   - `FomsClientAccounts` & `FomsClientFinancialStatuses`: Maintain synchronized client master records (unique `ClientAccountId`) and invoice financial balances (unique `InvoiceNumber`).

4. **KPIs, Performance Reviews, and Analytics**
   - `KpiConfigurations` & `KpiItems`: Store active KPI rule sets, thresholds (Green/Amber/Red), and custom formulas evaluated safely by `SafeFormulaParser`.
   - `EvaluationTemplates`, `EvaluationSections`, `EvaluationCriteria`, & `RatingBands`: Define structured 360-degree review rubrics.
   - `PerformanceReviews`, `CriterionRatings` (unique on `ReviewId + EmployeeId + CriterionId`), `AiRecommendations`, & `DevelopmentPlanItems`: Store review cycles, frozen score snapshots (`FrozenScoresJson`), self/manager ratings, AI coaching outputs, and employee growth action items.
   - `BiomarkerAlerts` & `Recommendations`: Record automated SLA risk warnings and coordinator suitability/performance notes.

5. **Governance, Messaging, and Audit Trails**
   - `AuditLogs`: Immutable activity trail recording user actions (`Login`, `Logout`, `Create`, `Read`, `Update`, `Delete`, `StatusChange`, `Upload`, `Export`, `AccessDenied`, `BlockedAction`, `DuplicateOverride`), affected entity, IP address, module, and timestamps.
   - `Notifications`, `NotificationSettings`, `Announcements`, `AnnouncementAcknowledgments`, & `AnnouncementComments`: Manage operational alerts and company-wide notices with read/acknowledgment tracking.

### A.4.2 Data Integrity, Indexing, and Connection Management

- **Referential Integrity Rules:**
  - `DeleteBehavior.Restrict` protects parent records such as `Departments`, `JobPositions`, `Users` (task creators, assignees, comment authors), and `EvaluationTemplates` from accidental deletion while active work references them.
  - `DeleteBehavior.Cascade` cleans up dependent child items (such as `TaskAssignments`, `TaskAttachments`, `TaskComments`, `CriterionRatings`, and `KpiItems`) when a parent task, review, or configuration is removed.
  - `DeleteBehavior.SetNull` preserves historical records (such as `AuditLogs`, `Notifications`, and `FomsClientAccounts`) if an associated user or task link is cleared.
- **Performance Indexing:** Composite B-Tree indexes are configured in `AppDbContext.cs` on frequent query paths, including `(Status, AssignedDepartmentId, Deadline)`, `(CreatedById, Status)`, `(RecipientId, IsRead)`, `(TaskId, IsDeleted)`, and `(TargetEntity, TargetEntityId, ActionType, Timestamp)`.
- **Connection Pooling:** To prevent the server from opening and closing database connections on every single request, `Program.cs` uses Entity Framework Core context pooling (`AddDbContextPool<AppDbContext>` with `poolSize: 80`) combined with Npgsql connection pooling defaults (`MinPoolSize = 10`, `MaxPoolSize = 75`, `ConnectionLifetime = 300` seconds, `Timeout = 15` seconds, `CommandTimeout = 30` seconds).
- **Archival Strategy:** Rather than permanently deleting employee records (which would break task history and audit logs), administrators deactivate accounts (`IsDeactivated = true`, `IsActive = false`), preserving historical traceability while immediately blocking access.

---

## A.7 Security Measures

STARS is hardened against industry-standard web and API threats, including the OWASP Top 10 and OWASP API Security Top 10. All **21 evaluated security domains** documented in [SECURITY_AUDIT_REPORT.md](SECURITY_AUDIT_REPORT.md) have been verified and remediated.

| Security Layer | Mechanism in STARS | Plain-Language Purpose |
| :--- | :--- | :--- |
| **Password Hashing** | ASP.NET Core Identity `PasswordHasher<User>` (PBKDF2 with HMAC-SHA512, 100,000 iterations) | Scrambles passwords mathematically so even if the database were stolen, original passwords cannot be read. |
| **Token & Session Security** | 15-minute JWT access tokens (`ClockSkew = TimeSpan.Zero`), 7-day refresh tokens, SHA-256 storage via `TokenHasher.cs` | Access passes expire quickly; longer-lived refresh passes and reset codes are hashed before saving so raw secrets never sit in the database. |
| **Inactivity & Revocation** | `SessionTimeoutMiddleware.cs` (15-minute timeout) + revocation on logout, password change/reset, and deactivation | Automatically logs out idle users, rejects logged-out tokens (`SESSION_TERMINATED`), and cuts off old sessions immediately when passwords change or accounts are disabled. |
| **Role-Based Access Control (RBAC)** | `AuthorizationPolicies.cs` (`ManagerOnly`, `CoordinatorAndAbove`, `CoordinatorOnly`, `CanManageUsers`, `CanAccessAuditLogs`) | Restricts sensitive actions (such as user creation, KPI rules, and audit logs) strictly to authorized roles. |
| **Object-Level Access (BOLA/IDOR)** | `AttachmentService.cs`, `TaskCommentController.cs`, `DmsIntegrationService.cs`, and `UserService.cs` mass-assignment stripping | Ensures users can only download files from tasks they belong to, and prevents standard employees from editing their own role or department via API requests. |
| **Browser & Network Headers** | `SecurityHeadersMiddleware.cs` (`X-Frame-Options: SAMEORIGIN`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, CSP) + HTTPS/HSTS | Blocks clickjacking, stops browsers from guessing malicious file types, and restricts which domains can communicate with the app. |
| **CORS & Origin Validation** | `CorsPolicyHelper.cs`, `AllowedHosts`, `AuthController.cs`, `EmailVerificationController.cs` | Allows browser credential requests only from approved Speedex/STARS domains and validates origin headers before generating reset or verification links. |
| **File Upload Inspection** | `FileSignatureValidator.cs` (max 20 MB; `.pdf`, `.docx`, `.xlsx`, `.jpg`, `.png`) | Reads the actual binary header ("magic bytes") of uploaded files so an executable renamed to `.pdf` is rejected. |
| **Rate Limiting & Anti-Enumeration** | ASP.NET Core `RateLimiter` (150 req/min global; 30 req/min `AuthRateLimit` on login and email verification) + uniform auth responses | Prevents automated brute-force password guessing or email-flooding attacks while keeping `/api/health` monitoring exempt. |
| **Formula & Error Hygiene** | `SafeFormulaParser.cs`, global exception handler (`Program.cs`), password log redaction in `UserService.cs` | Evaluates custom KPI math safely without running arbitrary code, hides internal server stack traces in production, and redacts temporary passwords from logs. |
| **Machine-to-Machine Security** | Shared `X-Api-Key` headers on `/api/integration/dms/*` and `/api/integration/foms/*`, secrets externalized via environment variables | Authenticates external DMS/FOMS servers independently of user logins and keeps real API keys out of source code. |

---

## A.8 Testing and Quality Assurance

STARS uses multiple layers of automated and manual testing to confirm that new features and bug fixes do not introduce regressions.

### A.8.1 Automated Backend Test Suite

- **Framework and Tools:** xUnit 2.9.3, Moq 4.20.72, FluentAssertions 8.10.0, `Microsoft.AspNetCore.Mvc.Testing`, and Entity Framework Core InMemory (`backend/Tests/Backend.Tests.csproj`).
- **Scope:** **121 test files** comprising **1,120+ automated unit and integration tests** covering authentication, JWT/refresh token revocation, RBAC and object-level attachment authorization, task state transitions, duplicate detection, DMS webhooks and redelivery rules, FOMS endorsement/collection/liquidation flows, safe KPI formula parsing, AI fallback scoring, and security hardening.
- **Execution Command:**
  ```powershell
  dotnet test backend/Tests/Backend.Tests.csproj
  ```

### A.8.2 Automated Frontend Test Suite

- **Framework and Tools:** Vitest 4.1.9, React Testing Library (`@testing-library/react`), `@testing-library/user-event`, `@testing-library/jest-dom`, and `jsdom` (`frontend/package.json`). Playwright (`@playwright/test` 1.61.1) is also included in development dependencies for end-to-end browser test scripts.
- **Scope:** **57 test files** comprising **573 unit and component tests** covering role-based dashboards, Kanban/list task views, pre-delivery modal workflows, duplicate warning dialogs, KPI configuration modals, deep linking, and analytics visualizations.
- **Execution Command:**
  ```powershell
  npm --prefix frontend test -- --run
  ```

### A.8.3 Security, Composition, and Performance Verification

- **Dependency and Security Audits:** Automated Static Application Security Testing (SAST), Software Composition Analysis (`npm audit` reporting 0 known vulnerabilities in frontend packages), OWASP ZAP dynamic scanning, and manual API penetration testing across all 31 controllers and 12 modules.
- **Performance Benchmarking:** Load, stress (25 to 200 concurrent Virtual Users), and spike-recovery benchmarks executed via `autocannon` (`scripts/perf-test-runner.mjs`) against the Azure production deployment, documented in [PERFORMANCE_TEST_REPORT.md](PERFORMANCE_TEST_REPORT.md) and [STARS_Scalability_Analysis_And_Roadmap.md](STARS_Scalability_Analysis_And_Roadmap.md).

### A.8.4 Continuous Integration (CI) Quality Gate

Every push and pull request triggers `.github/workflows/ci.yml` on GitHub Actions:
- **Backend Job:** Restores NuGet packages, compiles in `Release` mode (`net9.0`), and executes `dotnet test`.
- **Frontend Job:** Installs dependencies with `npm ci`, builds the production Vite bundle (`npm run build`), and runs `npm test`.
- **Automated Issue Tracking:** If either job fails, CI automatically opens a `bug`-labeled GitHub issue linking to the failing run and closes it automatically once the branch passes again (assisted by `.github/workflows/cleanup-ci-issues.yml`).

---

## A.9 System Monitoring and Maintenance

### A.9.1 Health Probes and Diagnostic Endpoints

STARS exposes lightweight endpoints in `backend/Program.cs` so cloud platforms and administrators can verify system health without overloading the database:

- **`GET /`:** Returns basic service status (`"running"`), active environment name, and current UTC timestamp.
- **`GET /api/health/live`:** Fast liveness probe with zero database queries; confirms the ASP.NET Core container is responsive.
- **`GET /api/health`:** Readiness probe verifying database connectivity (`CanConnectAsync()`) and FOMS table readiness (`FomsClientFinancialStatuses`). Uses a **10-second `IMemoryCache`** (`SystemHealthProbeStatus`) to protect the PostgreSQL connection pool during high-frequency health checks.

### A.9.2 Automated Background Maintenance Services

| Background Service | Schedule / Trigger | Operational Responsibility |
| :--- | :--- | :--- |
| `OverdueCheckService` | Every 15 minutes | Identifies overdue tasks and approaching deadlines; sends in-app notifications, SMTP emails, and audit log entries without repeating existing overdue alerts. |
| `RecurringTaskGenerator` | Every 1 hour | Scans active `TaskTemplates` whose `NextGenerationDate` has elapsed and instantiates new tasks with unique incremental titles and default/round-robin assignees. |
| `BiomarkerScanService` | Daily at 00:00 UTC (or manual `POST /api/analytics/biomarker/trigger-scan`) | Evaluates department and employee SLA health against `BiomarkerThresholds` (such as minimum 70% on-time rate, max 10 overdue backlog, 48-hour stuck tasks, and 7 inactive days) and saves `BiomarkerAlerts`. |
| `DmsWebhookProcessorService` | Continuous (channel consumer) | Reads queued `DmsStatusWebhookDTO` payloads from `DmsWebhookQueue` (bounded capacity: 10,000) for asynchronous status processing. |

### A.9.3 Logging and Routine Maintenance Procedures

- **Application Logs:** Structured logs are emitted through ASP.NET Core `ILogger` (`Default: Information`, `Microsoft.AspNetCore: Warning`). Locally, operators inspect logs via `docker compose logs -f backend` and `docker compose logs -f frontend`; in Azure, logs stream to Azure App Service diagnostic logs.
- **Database Administration:** Locally accessible via pgAdmin at `http://localhost:5050`. Schema updates are applied automatically at startup via `DatabaseStartupDdl.ApplyStartupDdlAsync(db)` and `db.Database.MigrateAsync()`, followed by idempotent seeders (`SeedDefaultDepartmentsAsync`, `SeedDefaultPositionsAsync`, `SeedDefaultSettingsAsync`, and `KpiDefaultSeeder`).
- **Cloud Configuration Standards:** Production Azure App Service runs with `alwaysOn = true` (prevents idle container shutdown), 64-bit worker process (`use32BitWorkerProcess = false`), HTTP/2 enabled, ARR affinity disabled (`clientAffinityEnabled = false`), and PostgreSQL `max_connections = 100`.
- **Periodic Maintenance Checklist:**
  1. Rotate `JwtSettings:SecretKey`, SMTP credentials, and DMS/FOMS `InboundApiKey` / `OutboundApiKey` values periodically via Azure Application Settings.
  2. Remove or disable seeded test accounts (`DEFAULT_MANAGER.md`) prior to live organizational rollout and change the default Manager password.
  3. Monitor `AuditLogs`, `BiomarkerAlerts`, and `FomsClientFinancialStatuses` sync errors.
  4. Schedule automated backups on Azure Database for PostgreSQL Flexible Server and run `npm audit` / NuGet package updates before major releases.

---

## A.10 APIs and Integration Points

STARS exposes a RESTful JSON API over HTTPS. Interactive API documentation (OpenAPI 3.0 and Scalar UI) is available in the `Development` environment at `/scalar/v1` and `/openapi/v1.json`. User-facing endpoints return standardized `ApiResponseDTO<T>` envelopes and require a valid `Authorization: Bearer <token>` header unless marked `[AllowAnonymous]`. Machine-to-machine endpoints authenticate using an `X-Api-Key` header.

### A.10.1 Internal Application API Endpoints (JWT Protected)

| Domain Group | Controller(s) | Base Route(s) & Key Operations |
| :--- | :--- | :--- |
| **Authentication & Verification** | `AuthController`, `EmailVerificationController` | `/api/Auth` (`login`, `logout`, `refresh-token`, `me`, `forgot-password`, `reset-password`, `change-password`, `verify-password`, `accept-terms`, `onboarding-status/{employeeNumber}`, `complete-onboarding`); `/api/email-verification` (`verify`, `resend`, `status/{userId}`) |
| **Users, Roles & Profiles** | `UserController`, `RoleController`, `ProfileController`, `TransferController` | `/api/User` (`register`, CRUD, `employee-number/{employeeNumber}`, `activate`, `deactivate`, `next-employee-number`); `/api/Role` (role permissions, `my-permissions`, role updates); `/api/Profile/update-profile`; `/api/Transfer/{userId}` |
| **Organizational Structure** | `DepartmentController`, `JobPositionController`, `TeamController`, `HierarchyController` | `/api/Department` (CRUD, `rosters`, `assign`); `/api/job-positions` (CRUD); `/api/Team` (CRUD, member transfers, `tasks`, `workload`); `/api/Hierarchy` (`structure`, `employee/{id}`, `search`, `map`) |
| **Tasks, Comments & Attachments** | `TaskController`, `TaskCommentController`, `AttachmentController`, `TaskTemplateController`, `DuplicateController` | `/api/Task` (CRUD, `assignable-users`, `status`, `progress`, `review`, `hold`, `resume`, `cancel`, `restore`, `bin-records`, `empty-bin`); `/api/tasks/{taskId}/comments`; `/api/tasks/{taskId}/attachments` & `/api/attachments/{id}/download`; `/api/TaskTemplate` (CRUD, `deploy`); `/api/Duplicate` (`check`, `decision`) |
| **AI Suitability & SLA Risk** | `SuitabilityController`, `RecommendationController`, `SlaRiskController`, `ExpertSystemConfigController` | `/api/tasks/{taskId}/suitability` & `explain`, `/api/suitability/preview`; `/api/tasks/{taskId}/recommendations` & `/api/users/{userId}/recommendations`; `/api/tasks/{taskId}/sla-risk` & `explain`; `/api/admin/expert-system/config` |
| **Dashboards, KPIs & Reports** | `DashboardController`, `AnalyticsBiomarkerController`, `KpiController`, `ReportController`, `PerformanceEvaluationController` | `/api/Dashboard` (`metrics`, `workload/department`, `employee-availability`); `/api/analytics/biomarker` (`latest`, `history`, `trigger-scan`); `/api/kpi` (`evaluate`, `scorecard`, `export/*`, `configurations`, `formula/test`); `/api/reports` (`kpi`, `performance`, `task-completion`, `operational-summary`, `financial`, `export`); `/api/performance` (templates, reviews, ratings, `transition`, `ai-recommend`, `development-plan`, CSV export) |
| **Notifications, Announcements & Audit** | `NotificationController`, `NotificationSettingsController`, `AnnouncementController`, `AuditLogController` | `/api/Notification` (list, `unread-count`, `read`, `read-all`); `/api/NotificationSettings`; `/api/Announcement` (`active`, `all`, `attachment`, `acknowledge`, `comments`); `/api/audit-logs` (`my`, list, export) |

### A.10.2 Cross-System Integration Endpoints (DMS & FOMS)

- **DMS Internal (JWT Protected, `/api/dms-integration/*`):** Manage task delivery details (`PUT/GET .../delivery-details`), view summaries (`GET /deliveries`, `GET /pending-orders`), retry dispatch (`POST .../resend`), pull status (`POST .../sync`), and inspect/download POD files (`GET .../pod`, `GET .../pod/download`).
- **DMS Machine-to-Machine (`X-Api-Key` Protected, `/api/integration/dms/*`):**
  - `POST /api/integration/dms/status` — Receives live courier status updates and POD completion.
  - `POST /api/integration/dms/performance-batch` — Receives batch driver completion analytics.
  - `POST /api/integration/dms/failure-followup` — Receives failed delivery/pickup alerts and triggers follow-up tasks or 3-attempt RTS.
  - `POST /api/integration/dms/redelivery-request` & `POST /api/integration/dms/redelivery-decision` — Manages recipient redelivery requests and coordinator decisions (also accepts Coordinator/Manager JWT).
  - `POST /api/integration/dms/check-expired-windows` — Evaluates expired 2-day redelivery windows.
  - `POST /api/integration/dms/cancellation` — Processes order cancellations from DMS.
  - `GET /api/integration/dms/performance-summary`, `POST /api/integration/dms/dispatch`, `GET /api/integration/dms/tasks/{taskId}/delivery-details` — M2M analytics and dispatch triggers.
- **FOMS Internal (JWT Protected, `/api/foms-integration/*` and `/api/foms/export`):** Retrieve/submit invoice endorsements, collection alerts/outcomes, client coordinator assignments, liquidation corrections, and FOMS data exports.
- **FOMS Machine-to-Machine (`X-Api-Key` Protected, `/api/integration/foms/*` and `/api/integration/check-user-exists`):**
  - `POST /api/integration/foms/endorsement-request` — Creates invoice endorsement tasks in STARS.
  - `POST /api/integration/foms/payment-status` — Syncs invoice payment status updates.
  - `POST /api/integration/foms/overdue-alert` — Triggers overdue receivable collection tasks.
  - `POST /api/integration/foms/client-sync` & `/batch` — Syncs client account records.
  - `POST /api/integration/foms/liquidation-correction` — Creates liquidation correction tasks.
  - `GET /api/integration/foms/dashboard-summary` — Provides aggregated client balances and overdue metrics (also accepts authenticated user JWT).
  - `POST /api/integration/foms/dispatch-completion`, `dispatch-collection-outcome`, `dispatch-assign-coordinator`, `dispatch-liquidation-callback` — M2M callback dispatch endpoints.
  - `GET /api/integration/check-user-exists` — Cross-system email and employee number uniqueness check.

---

## A.12 Known Issues and Troubleshooting

| Issue / Symptom | Root Cause | Resolution / Workaround |
| :--- | :--- | :--- |
| **Slow logins or timeouts above ~50–100 concurrent Virtual Users** | On the Azure for Students tier (App Service Basic B1 with 1 shared vCPU and PostgreSQL B1ms with 2 GB RAM), 100,000-iteration PBKDF2 password hashing takes ~18 ms per login, saturating a single core under synthetic zero-delay bursts (`STARS_Scalability_Analysis_And_Roadmap.md`). | `AuthRateLimit` (30 req/min per IP) and `IMemoryCache` on `/api/health` protect the server during spikes. Under normal human usage ("think time" of 4–10 seconds), the server supports several hundred users. Scaling to Azure B2/S1 + PgBouncer removes this ceiling without code changes. |
| **DMS status webhook latency under heavy concurrency** | Calling `ProcessStatusUpdateAsync` synchronously inside `POST /api/integration/dms/status` can take several seconds under database contention (`PERFORMANCE_TEST_REPORT.md`). | `DmsWebhookQueue` (`Channel<DmsStatusWebhookDTO>`) and `DmsWebhookProcessorService` are registered in `Program.cs` to process webhook events asynchronously in the background when enabled on the controller path. |
| **File upload fails with HTTP 413 (Payload Too Large) or HTTP 400** | Nginx defaults to a 1 MB limit unless configured; backend enforces a 20 MB ceiling (`20971520` bytes), restricts extensions (`.pdf`, `.docx`, `.xlsx`, `.jpg`, `.png`), and checks binary magic bytes (`FileSignatureValidator.cs`). | `frontend/nginx.conf` explicitly sets `client_max_body_size 20m;`. Ensure uploaded files are under 20 MB and are genuine, uncorrupted files (not renamed executables or unsupported formats). |
| **Application fails to start on missing DB or JWT key** | `Program.cs` enforces fail-fast checks: `ConnectionStrings:DefaultConnection` must be present and `JwtSettings:SecretKey` must be at least 32 characters. | Set `ConnectionStrings__DefaultConnection` and `JwtSettings__SecretKey` (32+ characters) in environment variables or Azure App Service Configuration. |
| **M2M webhook returns HTTP 503 ("integration is not configured")** | `DmsIntegration:InboundApiKey` or `FomsIntegration:InboundApiKey` is empty in server configuration. | Configure the matching `InboundApiKey` and `OutboundApiKey` values via environment variables (`DmsIntegration__InboundApiKey`, `FomsIntegration__InboundApiKey`, etc.). |
| **AI suitability returns generic/rule-based explanations instead of LLM prose** | `GroqSettings:ApiKey` (`GROQ_API_KEY`) is unset, expired, or Groq API is rate-limited/unreachable. | Normal fault-tolerant behavior via `SuitabilityFallbackGenerator`. Verify `GROQ_API_KEY` (or `Groq__ApiKey`) in environment settings and allow up to 60 minutes for cached evaluations to refresh. |
| **Local PostgreSQL port 5432 conflict in Docker** | A locally installed PostgreSQL service already occupies host port `5432`. | `docker-compose.yml` maps the database container to host port `5433` (`5433:5432`), while backend containers connect internally over `db:5432`. |
| **Unexpected HTTP 401 (`SESSION_TERMINATED` or `SESSION_TIMEOUT`)** | User exceeded the 15-minute inactivity window, logged out, changed/reset their password, or was deactivated by a Manager. | Expected security enforcement (`SessionTimeoutMiddleware.cs`). Log in again via Speedex Central Login; deactivated accounts require Manager reactivation. |
| **CORS errors or rejected password-reset/verification links** | Requests originating from unlisted domains are blocked by `CorsPolicyHelper.cs`, `AllowedHosts`, and `AuthController.GetClientBaseUrl()`. | Ensure requests originate from an approved host (`stars-two-chi.vercel.app`, `speedex-system.vercel.app`, etc.) or `localhost`/`127.0.0.1` when `ASPNETCORE_ENVIRONMENT=Development`. |
| **Client-side JWT persistence risk (SEC-14 architectural note)** | Tokens are currently kept in browser `localStorage` to support cross-portal SSO hash-fragment handoffs. | Accepted transitional design; a formal migration blueprint to `HttpOnly`, `Secure`, `SameSite=Strict` cookies is documented in [rfc-cookie-based-authentication.md](rfc-cookie-based-authentication.md). |

---

## A.13 Version Control and Source Code Repository

STARS is managed under Git version control and hosted on GitHub.

- **Repository URL:** `https://github.com/FourDirections-Capstone-Organization/STARS.git` (`origin`)
- **Top-Level Repository Layout:**
  - `backend/` — ASP.NET Core 9 Web API (`Controllers/`, `Data/`, `Middleware/`, `Migrations/`, `Models/`, `Modules/`, `Tests/`, `Dockerfile`, `Backend.csproj`)
  - `frontend/` — React 18 / TypeScript SPA (`src/`, `public/`, `vite.config.ts`, `nginx.conf`, `package.json`, `Dockerfile`)
  - `docs/` — Technical plans, security audit reports, performance benchmarks, scalability roadmap, requirements, and archived implementation plans
  - `scripts/` — Performance load test runner (`perf-test-runner.mjs`), SQL audit helpers, and PDF report generators
  - `.github/workflows/` — GitHub Actions CI (`ci.yml`, `cleanup-ci-issues.yml`) and Azure CD deployment workflow (`refactoring-bug-fix_stars.yml`)
  - Root configuration files: `docker-compose.yml`, `README.md`, `AGENTS.md`, `DEFAULT_MANAGER.md`

### A.13.1 Branching Strategy and Contribution Workflow

Per project governance rules (`AGENTS.md` and `docs/PLAN.md`), development follows a strict branch-isolation workflow:

1. **Primary Integration and Deployment Branch (`refactoring/bug-fix`):** Serves as the active production deployment branch. Direct pushes to `refactoring/bug-fix` during feature development are prohibited; changes enter only through tested merges.
2. **Default Repository Branch (`main`):** Baseline remote reference branch (`origin/HEAD -> origin/main`).
3. **Feature and Fix Branches (`feature/<name>`, `feat/<name>`, `fix/<name>`):** Branched from `origin/refactoring/bug-fix` for cohesive feature modules, cross-system integrations, or defect fixes (e.g., `feature/capstone-security-remediation`, `feat/stars-dms-integration-4-revised`, `fix/pre-delivery-task-creation`).
4. **Step Branches (`step-N-<short-name>`):** Each planned implementation step is developed on its own short-lived branch, verified against both `dotnet test` and `npm test`, committed, and merged back into the active feature branch.
5. **Backup Branches (`backup/refactoring-bug-fix-before-*`):** Snapshot branches preserved before major architectural merges or integrations to allow instant rollback if needed.

### A.13.2 Automated Build and Deployment Pipeline

- **Continuous Integration (`.github/workflows/ci.yml`):** Executes on every push and pull request across all branches, compiling and testing both the `.NET 9` backend and `Node 22` / Vite frontend.
- **Continuous Deployment (`.github/workflows/refactoring-bug-fix_stars.yml`):** Triggers automatically on pushes to `refactoring/bug-fix` (or via manual `workflow_dispatch`). It builds the backend in `Release` configuration, runs `dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`, publishes the application artifact, authenticates to Microsoft Azure via OIDC (`azure/login@v2`), and deploys to the `STARS` Azure Web App (`Production` slot).
