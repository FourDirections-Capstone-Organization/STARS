# Implementation Plan: STARS–DMS POD Sync Speed Optimization & Resolve Follow-Up Request Gating

**Status:** DRAFT — AWAITING USER APPROVAL TO EXECUTE (Do Not Code Yet)  
**Problem Statement:**  
Two interconnected STARS ↔ DMS integration defects were identified in QA:
1. **STARS–DMS POD Sync Slowness & Manual Refresh/Sync Requirement:** *"STARS-DMS POD is so slow to send, the QA has to refresh the page and refresh sync just to show the POD, can you optimize it in the server even further? or is it something to do with the server speed?"*
2. **STARS Frontend/Backend "Resolve Follow-up" Premature Visibility:** *"Frontend: Resolve Follow Up, approve shows up even with it is failed/cancelled, it shouldn't show up unless DMS sends the request based on the codebase check it. Resolve Follow Up will only show if the DMS requested, but now Resolve Follow Up already shows without request."*

**Scope:**  
- **DMS (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Delivery_System_Capstone`)** — Event-driven instant STARS sync wakeup (`System.Threading.Channels`), dedicated M2M POD retrieval endpoint (`GET /api/integration/stars/delivery-orders/{starsTaskId}/pod`), safe POD-aware status sync (no silent permanent POD drop), and async client-side POD image compression in `PODModal.tsx`.
- **STARS (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`)** — M2M POD pull wiring (`GetOrFetchPodAttachmentAsync` & `SyncDeliveryStatusForTaskAsync`), HTTP `ETag` + `Cache-Control` caching on POD download, POD-aware frontend polling & reactive detail refresh in `DmsDeliveryTab.tsx`, and strict fullstack gating of **Resolve Follow-up** (`TaskView.tsx` + `DmsIntegrationService.ProcessCoordinatorDecisionAsync`) so it only appears and succeeds when DMS has sent an active redelivery request on a non-cancelled, non-terminal follow-up task.
- **Zero new NuGet or npm packages.**

---

### Repository & Branch Mapping

> [!NOTE]
> Matching the branching convention in `docs/archived_implementation_plans/`, all backup, feature, and step branches for both repositories branch directly from `origin/main`.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **DMS** (`C:\Users\mikhj\Documents\CAPSTONE-PROJECT\Delivery_System_Capstone`) | `origin/main` | `backup/main-before-stars-dms-pod-and-followup-fix` | `feature/stars-dms-pod-speed-optimization` | `step-1-dms-instant-pod-sync-and-m2m-pod-endpoint` |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-stars-dms-pod-and-followup-fix` | `feature/stars-dms-pod-speed-and-followup-gating` | `step-1-stars-backend-pod-pull-etag-and-followup-guard`, `step-2-stars-frontend-pod-reactive-sync-and-followup-gating`, `step-3-verification-archive-report-and-pr` |

---

## 1. Guardrails & Execution Rules

- **Minimal, Straightforward, Optimal Code:** Keep all changes tightly scoped to existing DMS/STARS integration services, controllers, and React components. Zero new NuGet/npm dependencies, zero SignalR/broker overengineering, and zero unrelated refactors.
- **Fullstack Alignment:** Every backend contract change (DMS M2M POD endpoint, STARS POD fetch/ETag, STARS `ProcessCoordinatorDecisionAsync` request guard) is directly wired to and verified against the frontend (`PODModal.tsx`, `DmsDeliveryTab.tsx`, `TaskView.tsx`).
- **Testing Rules:**
  - **DO NOT run unit tests for DMS** (strictly prohibited per user instruction; use compile/typecheck verification only for DMS).
  - Run STARS backend regression tests (`dotnet test`) and STARS frontend regression tests (`vitest`) to verify prior fixes remain intact (updating only existing tests that explicitly asserted the buggy unconditional Resolve Follow-up visibility).
  - Run targeted performance measurements on the POD pipeline (payload size reduction, sync wakeup latency, M2M POD fetch, and `304 Not Modified` ETag cache hits).
  - Verify all edge cases listed in Phase 3.
- **3-Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP IMMEDIATELY**, preserve the diff, write a concise failure report explaining the errors and root cause, and notify the user so a dedicated session can address it instead of retrying endlessly.
- **Archival, Reporting & PR Rules:**
  - Once all phases are verified and every checkbox is ticked:
    1. Archive this plan to `docs/archived_implementation_plans/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_PLAN.md`.
    2. Write a comprehensive final report to `docs/reports/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_REPORT.md` detailing all created/modified files, root causes fixed, regression/edge-case test results, and performance measurements.
    3. Create pull requests to `origin/main` for **both STARS and DMS** using `gh pr create` — with **no AI attribution** (no mention of Claude, AI, or automated assistants anywhere in commits or PR descriptions) and with both backup branches pushed to `origin`.

---

## 2. Forensic Root-Cause Analysis

### 2.1 Defect 1: Why STARS–DMS POD Is Slow & Requires Refresh + Manual Sync

**Direct Answer to QA ("Is it server speed?"):**  
No — the bottleneck is **not** raw server CPU speed. A fullstack trace across both repositories revealed **4 compounding architectural defects** that add up to **30–60+ seconds of delay** and cause PODs to silently disappear until a manual page refresh + sync:

| ID | Side & Exact Location | Root Cause | Measured / Observed Impact |
| :--- | :--- | :--- | :--- |
| **RC-POD-1 (CRITICAL)** | **DMS Backend:** `Delivery_System_Capstone_API/services/StarsSyncWorker.cs` (L36–48), `Configuration/StarsIntegrationOptions.cs` (L22), `appsettings.json` (`PollSeconds: 30`) | `StarsSyncWorker` sleeps blindly in `await Task.Delay(TimeSpan.FromSeconds(Math.Max(10, _options.PollSeconds)), stoppingToken)` (default **30 seconds**). Uploading a POD (`DeliveryOrderController.UploadPod` -> `DeliveryOrderService.UpdateOrderAsync`) never wakes the worker. | **Up to 30 seconds of pure idle wait** before DMS even starts sending the POD webhook to STARS. |
| **RC-POD-2 (CRITICAL)** | **DMS Frontend & Backend:** `src/pages/DRIVER/components/PODModal.tsx` (L37–54), `services/StarsSyncService.cs` (L188–196) | 1. `PODModal.tsx` encodes raw mobile camera photos up to **5 MB** via `FileReader.readAsDataURL()` with **zero resizing or compression**, producing **4–6.7 MB base64 JSON payloads** (~33% Base64 overhead).<br/>2. In `StarsSyncService.cs` (L189–196), if `POST /api/integration/dms/status` fails/times out with the huge inline base64 POD, it **strips `PodImage = null`**, retries status-only (`Delivered`), succeeds, and **advances `LastSyncedHistoryId`** — permanently abandoning the POD push! | Multi-second cross-App-Service JSON transfer & DB writes, plus **permanent silent POD loss** on any timeout or payload error. |
| **RC-POD-3 (CRITICAL)** | **DMS & STARS Backends:** DMS `Controllers/IntegrationController.cs` (L467–468, L579–580), DMS `Controllers/DeliveryOrderController.cs` (L2129–2210), STARS `Modules/DmsIntegration/DmsIntegrationService.cs` (L948–996, L2679–2714) | When STARS tries to pull a missing POD on demand, **both** pull paths fail:<br/>1. `GET /api/integration/stars/delivery-orders/{taskId}` (DMS M2M endpoint) only returns `hasPod: true/false` — **no `podImage`** and no dedicated M2M POD endpoint exists.<br/>2. `GetOrFetchPodAttachmentAsync` in STARS calls DMS's **public** `GET /api/delivery-orders/track?waybill=...` with `X-Api-Key`, which `Track()` ignores because it requires recipient OTP/last-4 verification (`unlocked == false` -> returns `podImage: null`!).<br/>3. STARS then caches a **30-second negative miss (`dms_pod_miss:{taskId}`)**, blocking subsequent fetches for 30s! | On-demand POD pull from STARS **always returns `null`** for unverified `/track` calls and caches the miss for 30 seconds. |
| **RC-POD-4 (HIGH)** | **STARS Frontend & Backend:** `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx` (L365, L504–506), `backend/Controllers/DmsIntegrationController.cs` (L159–180) | 1. `DmsDeliveryTab.tsx` (L505–506) stops its 6-second auto-poll the moment `dmsStatus` becomes `Delivered` (`isTerminal = true`), **even when `podUrl` is still `null`**.<br/>2. The detail/POD `useEffect` (L365) only depends on `[selectedDelivery?.taskId]`, so when an already-selected delivery transitions to `Delivered`, `fetchPodAndDetail()` never re-runs.<br/>3. `DownloadTaskPod` returns raw bytes with **no `ETag` / `Cache-Control` headers**, forcing full binary re-downloads on every preview open. | If `Delivered` status arrives even 1 ms before POD, the UI **freezes without POD** until QA refreshes the page and clicks Sync. |

---

### 2.2 Defect 2: "Resolve Follow-up" & Approve Showing Without DMS Request (and When Failed/Cancelled)

| ID | Side & Exact Location | Root Cause | Observed Impact |
| :--- | :--- | :--- | :--- |
| **RC-FU-1 (CRITICAL)** | **STARS Frontend:** `frontend/src/components/TaskView/TaskView.tsx` (L1150–1167, L2829–2893) | The **Resolve Follow-up** card (`data-testid="tv-dms-resolve-card"`) is gated **only** by `{!isFollowUpApproved && (...)}`. It **never checks** whether DMS has actually sent a `[Recipient Redelivery Request Received]` event (via `POST /api/integration/dms/redelivery-request`) after the latest coordinator decision, and it **never checks** whether the task or delivery order is `Cancelled`, `Completed`, `Returned`, or at terminal attempt >= 3. | Immediately after a delivery fails (no DMS request yet) — and even when the order/task is **Cancelled** or **Failed** without a request — the **Resolve Follow-up** card and **Approve** button show up. |
| **RC-FU-2 (HIGH)** | **STARS Backend:** `backend/Modules/DmsIntegration/DmsIntegrationService.cs` (L3281–3366) | `ProcessCoordinatorDecisionAsync` validates decision text and redelivery date, but **never verifies** server-side that (a) the follow-up task / delivery is not `Cancelled` / `Completed` / `Returned`, and (b) an unanswered `[Recipient Redelivery Request Received]` from DMS actually exists on the task. | Direct API calls to `POST /api/integration/dms/redelivery-decision` can bypass the UI rule and approve redelivery on unrequested or cancelled orders. |

---

## 3. Authoritative Standards & Credible References (Zero Invented Values)

Every optimization, parameter choice, and defensive rule in this plan is grounded in official authoritative documentation:

| Optimization / Rule | Concrete Value / Design | Authoritative Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **Event-Driven DMS Sync Wakeup (`RC-POD-1`)** | Singleton `IStarsSyncTrigger` backed by `Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true })`. `StarsSyncWorker` awaits either a channel signal or a 30s fallback timeout (`WaitToReadAsync` + linked CTS). | **Microsoft Learn (`System.Threading.Channels` & `BackgroundService`)**: Bounded channels with `DropOldest` provide non-blocking, lock-free, low-allocation producer wakeup (coalescing bursts into 1 signal) without blocking HTTP request threads, eliminating the 10–30s polling latency while retaining periodic reconciliation. | [Microsoft Learn: System.Threading.Channels](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels) · [Microsoft Learn: Background tasks with hosted services](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/hosted-services) |
| **Async Client-Side POD Compression (`RC-POD-2`)** | In DMS `PODModal.tsx`, resize captured images exceeding `1600px` max dimension and encode asynchronously via `HTMLCanvasElement.toBlob(cb, 'image/jpeg', 0.80)` (only keeping compressed output if smaller than original; preserving original fallback on non-canvas test environments). | **MDN Web Docs (`HTMLCanvasElement.toBlob`) & IETF RFC 4648 §4**: Base64 encoding expands binary size by ~33% (4 chars per 3 bytes). MDN explicitly recommends asynchronous `toBlob('image/jpeg', quality)` over synchronous `toDataURL()` to avoid main-thread stalls while shrinking 3–5 MB phone photos to ~100–250 KB (10–25× smaller wire payload). | [MDN: HTMLCanvasElement.toBlob()](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob) · [IETF RFC 4648 §4 (Base64)](https://datatracker.ietf.org/doc/html/rfc4648#section-4) |
| **Claim-Check M2M POD Pull Endpoint (`RC-POD-2` / `RC-POD-3`)** | Add authenticated M2M `GET /api/integration/stars/delivery-orders/{starsTaskId:guid}/pod` on DMS (`X-Api-Key` guarded) returning the raw binary image (`File(bytes, mime)` + `ETag`) or `404` when absent. Wire STARS `GetOrFetchPodAttachmentAsync` & `SyncDeliveryStatusForTaskAsync` (when `hasPod == true`) to call this M2M endpoint instead of public `/track`. | **Microsoft Azure Architecture Center (Claim-Check Pattern)**: Keeping status messages lightweight and retrieving large binary payloads on demand via a dedicated authenticated endpoint prevents payload bloat from blocking status delivery, eliminates public-endpoint OTP redaction failures, and removes redundant Base64-in-JSON serialization on pulls. | [Microsoft Learn: Claim-Check Pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/claim-check) |
| **HTTP `ETag` & `Cache-Control` on POD Download (`RC-POD-4`)** | Add strong `ETag` (derived from `TaskAttachment.Id` + `CreatedAt.Ticks`) and `Cache-Control: private, max-age=300` on `GET /api/dms-integration/tasks/{taskId}/pod/download`, returning `304 Not Modified` when `If-None-Match` matches. | **IETF RFC 9110 §8.8.3 (`ETag`) & RFC 9111 (HTTP Caching)**: `private` restricts caching to the authenticated user's browser (preserving RBAC), while `ETag` + `If-None-Match` allows instant `304 Not Modified` revalidation with zero repeated binary transfer for immutable POD photos. | [IETF RFC 9110 §8.8.3 (ETag)](https://datatracker.ietf.org/doc/html/rfc9110#section-8.8.3) · [IETF RFC 9111 (HTTP Caching)](https://datatracker.ietf.org/doc/html/rfc9111) |
| **Server-Side State-Machine Guard on Follow-Up Decisions (`RC-FU-1` / `RC-FU-2`)** | Enforce both in `TaskView.tsx` AND in `DmsIntegrationService.ProcessCoordinatorDecisionAsync` that a coordinator redelivery decision requires an active, unanswered `[Recipient Redelivery Request Received]` from DMS on a non-cancelled, non-terminal follow-up task. | **OWASP API6:2023 & Business Logic Security Cheat Sheet**: Business workflow state transitions must be enforced as an explicit state machine on the server as well as the UI — never trusting client-side visibility alone to prevent out-of-order transitions on unrequested or cancelled orders. | [OWASP API6:2023](https://owasp.org/API-Security/editions/2023/en/0xa6-unrestricted-access-to-sensitive-business-flows/) · [OWASP Business Logic Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Business_Logic_Security_Cheat_Sheet.html) |

---

## 4. Target End-to-End Architecture

### 4.1 Optimized POD Sync & Retrieval Pipeline (Sub-Second Push + Reliable M2M Pull)

```mermaid
sequenceDiagram
    participant Driver as DMS Driver UI (PODModal.tsx)
    participant DmsApi as DMS API (DeliveryOrderService + StarsSyncWorker)
    participant StarsApi as STARS API (DmsIntegrationController/Service)
    participant StarsUi as STARS UI (DmsDeliveryTab.tsx)

    Note over Driver,DmsApi: 1. Compact Capture & Instant Wakeup (0s idle delay)
    Driver->>Driver: Resize <=1600px & canvas.toBlob('image/jpeg', 0.80)<br/>(3-5 MB -> ~100-250 KB)
    Driver->>DmsApi: POST /api/delivery-orders/{id}/pod (or PUT)
    DmsApi->>DmsApi: SaveChangesAsync -> Signal IStarsSyncTrigger (Channel)
    DmsApi-->>StarsApi: Immediate POST /api/integration/dms/status (compressed POD)
    StarsApi->>StarsApi: UpsertPodAttachmentAsync + invalidate dms_pod_miss cache

    Note over DmsApi,StarsApi: 2. Claim-Check Fallback (if inline POD was ever omitted)
    StarsApi->>DmsApi: GET /api/integration/stars/delivery-orders/{taskId}/pod (X-Api-Key)
    DmsApi-->>StarsApi: 200 OK raw image/jpeg + ETag (zero OTP redaction)
    StarsApi->>StarsApi: Persist TaskAttachment locally

    Note over StarsApi,StarsUi: 3. Reactive UI & HTTP Caching (No Page Refresh Needed)
    StarsUi->>StarsApi: Auto-poll continues while Delivered && !podUrl (bounded)
    StarsApi-->>StarsUi: delivery-details with podUrl + ETag/Cache-Control: private
    StarsUi->>StarsApi: GET /pod/download?inline=true (If-None-Match -> 304 on repeat)
```

### 4.2 Connected Resolve Follow-Up State Machine (STARS Fullstack)

```mermaid
stateDiagram-v2
    [*] --> FailedAwaitingRequest: DMS POST /failure-followup
    FailedAwaitingRequest --> CancelledOrTerminal: DMS Order Cancelled / Task Cancelled / Attempt >= 3
    FailedAwaitingRequest --> PendingCoordinatorDecision: DMS POST /redelivery-request<br/>([Recipient Redelivery Request Received])
    PendingCoordinatorDecision --> CancelledOrTerminal: DMS Order Cancelled / Task Cancelled
    PendingCoordinatorDecision --> DecisionSubmitted: Coordinator POST /redelivery-decision<br/>(Approved / Rejected / Return to Sender)
    DecisionSubmitted --> PendingCoordinatorDecision: Subsequent Failure + New DMS /redelivery-request
    DecisionSubmitted --> CancelledOrTerminal: Rejected / Return to Sender / Task Completed

    note right of FailedAwaitingRequest
        Resolve Follow-up card HIDDEN
        Shows read-only "Awaiting redelivery request from DMS"
        Backend rejects /redelivery-decision (400)
    end note
    note right of PendingCoordinatorDecision
        Resolve Follow-up card SHOWN
        (Approve / Reject / Return to Sender)
    end note
    note right of CancelledOrTerminal
        Resolve Follow-up card HIDDEN
        Backend rejects /redelivery-decision (400)
    end note
```

---

## 5. Multi-Step Checkable Implementation Plan

### Phase 0: Git Hygiene, Backup Points & Baseline Verification
- [x] **Step 0.1:** Verify clean working state and fetch `origin/main` in **both** STARS and DMS repositories.
- [x] **Step 0.2:** Create and push backup branches from `origin/main`:
  - STARS: `backup/main-before-stars-dms-pod-and-followup-fix`
  - DMS: `backup/main-before-stars-dms-pod-and-followup-fix`
- [x] **Step 0.3:** Create and push feature branches from `origin/main`:
  - STARS: `feature/stars-dms-pod-speed-and-followup-gating`
  - DMS: `feature/stars-dms-pod-speed-optimization`
- [x] **Step 0.4:** Record STARS baseline test pass counts (`dotnet test backend/Tests/Backend.Tests.csproj` and `npm --prefix frontend test -- --run`). *(Per user rules: do NOT run unit tests for DMS.)*

---

### Phase 1: DMS POD Speed Optimization & M2M POD Endpoint (`step-1-dms-instant-pod-sync-and-m2m-pod-endpoint`)
- [x] **Step 1.1 (DMS Branch):** Create branch `step-1-dms-instant-pod-sync-and-m2m-pod-endpoint` from `feature/stars-dms-pod-speed-optimization` in DMS.
- [x] **Step 1.2 (DMS Event-Driven Sync Wakeup — `RC-POD-1`):**
  - Add a lightweight singleton `IStarsSyncTrigger` / `StarsSyncTrigger` using `Channel.CreateBounded<bool>(new BoundedChannelOptions(1) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true })` (registered in `Program.cs`).
  - Update `StarsSyncWorker.cs` to wait on `WaitForSignalOrTimeoutAsync(delay, stoppingToken)` instead of blind `Task.Delay(delay, stoppingToken)` so a signaled update triggers `PushPendingStatusUpdatesAsync` within milliseconds while preserving the 30s periodic reconciliation fallback.
  - Inject `IStarsSyncTrigger?` (optional/default-null for constructor backwards compatibility) into `DeliveryOrderService.cs` and call `NotifyPendingSync()` right after `SaveChangesAsync` in `UpdateOrderAsync` whenever a delivery status changes or `podCapturedNow` is true.
- [x] **Step 1.3 (DMS M2M Binary POD Endpoint & Safe Sync — `RC-POD-2` / `RC-POD-3`):**
  - Add `[HttpGet("delivery-orders/{starsTaskId:guid}/pod")]` to `IntegrationController.cs` (guarded by `RejectUnlessAuthorised()` using `X-Api-Key`), looking up the order via `StarsOrderLinks` (with optional `?waybillNo=` / `?orderId=` fallback matching `GetByStarsTask`), projecting **only** `{ o.PodImage, o.PotImage, o.LastUpdated }`, decoding the data URL to raw image bytes, setting `ETag` + `Cache-Control: private, max-age=300`, and returning `File(bytes, mime)` (or `404` if no proof exists).
  - In `StarsSyncService.cs`, preserve fast status delivery without silent permanent data loss: keep `includeProof` for `Delivered`/`Completed`, add `HasPod = row.HasPod` in `StarsStatusUpdate` so even if a fallback status-only retry ever occurs, STARS immediately knows `hasPod: true` and pulls the POD via the M2M `/pod` endpoint instead of losing it forever. Also enable `AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate` on the `"stars"` `HttpClient` handler in `Program.cs`.
- [x] **Step 1.4 (DMS Frontend Async POD Compression — `RC-POD-2`):**
  - Update `src/pages/DRIVER/components/PODModal.tsx` to asynchronously downscale captured photos exceeding `1600px` on the longest edge and re-encode via `HTMLCanvasElement.toBlob(..., 'image/jpeg', 0.80)` (keeping the smaller of original vs compressed, with safe fallback to `FileReader` if canvas is unavailable).
- [x] **Step 1.5 (DMS Build Verification Only — No Unit Tests):**
  - Run `dotnet build Delivery_System_Capstone_API/SPXDeliveryAPI.csproj` and `npm run build` in DMS to confirm zero compile/type errors. *(Do NOT run DMS unit tests.)*
  - Commit and merge `step-1-dms-instant-pod-sync-and-m2m-pod-endpoint` into `feature/stars-dms-pod-speed-optimization`.

> [!NOTE]
> **Phase 0–1 execution notes (2026-12-09):**
> - STARS baseline: backend **2073/2073** passed, frontend **908/908** passed (85 files).
> - DMS targets .NET 10: the .NET 10.0.405 SDK was installed side by side with 9.0.321 to compile it. `dotnet build` = 0 errors; `npm run build` (`tsc -b && vite build`) and `eslint` on `PODModal.tsx` are clean. DMS unit tests were not run.
> - DMS commit `e0ba00a`, merged as `6647a2a` and pushed. The `/pod` ETag is a SHA-256 of the image bytes (content-based), and the endpoint serves the **POD only**: POT keeps its own path. The trigger is also signalled when an order is cancelled.

---

### Phase 2: STARS Backend POD Pull/Caching & Follow-Up State-Machine Guard (`step-1-stars-backend-pod-pull-etag-and-followup-guard`)
- [x] **Step 2.1 (STARS Branch):** Create branch `step-1-stars-backend-pod-pull-etag-and-followup-guard` from `feature/stars-dms-pod-speed-and-followup-gating`.
- [x] **Step 2.2 (STARS M2M POD Pull & Negative-Cache Fix — `RC-POD-3`):**
  - Update `DmsIntegrationService.GetOrFetchPodAttachmentAsync` to call DMS's new authenticated M2M endpoint `GET /api/integration/stars/delivery-orders/{taskId}/pod` (passing `X-Api-Key` and optional `waybillNo`/`orderId`), converting the returned binary `image/jpeg` or `image/png` into a stored `TaskAttachment` via `UpsertPodAttachmentAsync` (falling back to `/api/delivery-orders/track` only if DMS returns `404`/`405` on older deployments).
  - Update `SyncDeliveryStatusForTaskAsync`: when DMS returns `hasPod == true` and no `podImage` is inline and `localPod == null`, immediately invoke `GetOrFetchPodAttachmentAsync(taskId, detail.DmsWaybillNo)` (bypassing any stale `dms_pod_miss` cache entry) so manual or auto sync immediately persists and returns `podUrl` in the same response.
  - Update `ProcessStatusUpdateAsync`: if the webhook carries `HasPod == true` without inline `PodImage`/`PodUrl`, clear `dms_pod_miss:{taskId}` and trigger on-demand M2M POD hydration via `GetOrFetchPodAttachmentAsync`.
  - Reduce `dms_pod_miss:{taskId}` TTL from `30s` to `5s` so a POD arriving right after a check is never hidden for half a minute.
- [x] **Step 2.3 (STARS HTTP `ETag` & `Cache-Control` on POD Download — `RC-POD-4`):**
  - Update `DmsIntegrationController.DownloadTaskPod` (and `DownloadTaskPodAsync` return tuple to include `ETag` derived from `attachment.Id` + `attachment.CreatedAt.Ticks`) to emit `Cache-Control: private, max-age=300` and `ETag`, returning `304 Not Modified` when `If-None-Match` matches.
- [x] **Step 2.4 (STARS Backend Follow-Up Decision Guard — `RC-FU-2`):**
  - Update `DmsIntegrationService.ProcessCoordinatorDecisionAsync` to enforce server-side state-machine rules when a follow-up task exists:
    1. Reject if `task.Status` is `Cancelled` or `Completed`, or if `detail.DmsStatus` is `Cancelled`/`Returned`/`Delivered`, or if an `[Order Cancelled in DMS]` comment exists.
    2. Reject if the follow-up task has **no pending `[Recipient Redelivery Request Received]` comment** after the latest `[Coordinator Decision: ...]` comment (returning a clear failure message: `"Cannot submit redelivery decision: no pending redelivery request has been received from DMS."`).
- [x] **Step 2.5 (STARS Backend Tests):**
  - Add unit tests in `backend/Tests/DmsIntegration/DmsIntegrationTests.cs` covering:
    - M2M `/pod` binary pull + `TaskAttachment` persistence + `SyncDeliveryStatusForTaskAsync` `hasPod: true` hydration.
    - `ETag` / `304 Not Modified` caching on `DownloadTaskPod`.
    - `ProcessCoordinatorDecisionAsync` rejecting unrequested follow-ups, rejecting cancelled/completed tasks, accepting after `[Recipient Redelivery Request Received]`, rejecting duplicate decision after resolution, and accepting again after a second DMS request.
  - Run `dotnet test backend/Tests/Backend.Tests.csproj` — all tests must pass.
  - Commit and merge into `feature/stars-dms-pod-speed-and-followup-gating`.

> [!NOTE]
> **Phase 2 execution notes (2026-12-09):**
> - Backend **2089/2089** passed (2073 baseline + 16 new). One full run first failed on the timing-based `KpiReportsIntegrationTests.Perf_SafeFormulaParser_1000CustomFormulaEvaluations_AreMemoizedAndFast`, which this change does not touch; it passed alone and on the full rerun.
> - Commit `4d47f77`, merged as `a877331` and pushed.
> - The `/track` fallback only runs when `/pod` answers 404/405. The POD pull now uses a per-call `CancellationTokenSource` timeout instead of setting `HttpClient.Timeout` on a client that may already have sent a request.
> - The decision guard also rejects a waybill with no STARS task at all (no request can exist there). `TaskView.tsx` is the only caller of `/redelivery-decision`. Closed DMS statuses are matched exactly (`cancelled`, `canceled`, `returned`, `delivered`, `completed`). Rejected decisions return `400` from the controller.

---

### Phase 3: STARS Frontend POD Reactive Sync & Resolve Follow-Up Gating (`step-2-stars-frontend-pod-reactive-sync-and-followup-gating`)
- [x] **Step 3.1 (STARS Branch):** Create branch `step-2-stars-frontend-pod-reactive-sync-and-followup-gating` from `feature/stars-dms-pod-speed-and-followup-gating`.
- [x] **Step 3.2 (STARS Frontend POD Polling & Reactive Refresh — `RC-POD-4`):**
  - In `frontend/src/components/DmsDeliveryTab/DmsDeliveryTab.tsx`:
    - Update the terminal-status stop condition in the auto-poll `useEffect` (L504–506): if the delivery is `Delivered` or `Completed` **without** `podUrl` (`!selectedDelivery.podUrl && !podData?.podUrl`), keep polling (with a short bounded retry budget, e.g., up to 5 polls at 3s intervals) so the POD appears automatically without requiring a page refresh or manual sync click! Stop immediately once `podUrl` arrives or the retry budget completes.
    - Re-trigger `fetchPodAndDetail` cleanly when `selectedDelivery.dmsStatus` transitions into a POD-eligible status (`Delivered`/`Completed`) while `podData` is still null.
- [x] **Step 3.3 (STARS Frontend Resolve Follow-Up Strict Gating — `RC-FU-1`):**
  - In `frontend/src/components/TaskView/TaskView.tsx`:
    - Compute explicit state flags from `task.taskStatus`, `deliveryDetail`, `followUpComments`, `timelineEvents`, `effectiveAttemptCount`, and `decisionSuccess`:
      - `isFollowUpCancelledOrTerminal`: `true` if `task.taskStatus` is `Cancelled` or `Completed`, OR `deliveryDetail?.dmsStatus` / `dmsRawStatus` contains `cancel`, `returned`, `delivered`, or `completed`, OR `followUpComments` contains `[Order Cancelled in DMS]`, OR `effectiveAttemptCount >= 3`.
      - `hasPendingDmsRedeliveryRequest`: `true` **only** if `decisionSuccess == null` AND there is a `recipient-request` (`[Recipient Redelivery Request Received]`) event in `timelineEvents` whose index is strictly greater than any `decision` (`[Coordinator Decision: ...]`) event!
      - `canShowResolveFollowUp`: `!isFollowUpCancelledOrTerminal && hasPendingDmsRedeliveryRequest`.
    - Gate `data-testid="tv-dms-resolve-card"` strictly on `{canShowResolveFollowUp && (...)}`.
    - When `!canShowResolveFollowUp`, show a concise, read-only status banner (`data-testid="tv-dms-resolve-awaiting-request"`) explaining the current state (e.g., *"Order Cancelled / Closed — Redelivery actions unavailable"* when cancelled/terminal, *"Decision Recorded"* when resolved, or *"Awaiting redelivery request from DMS — Resolve Follow-up options will appear once DMS submits a recipient redelivery request"* when failed without request).
- [x] **Step 3.4 (STARS Frontend Tests):**
  - Update `frontend/src/test/TaskViewDmsRedeliveryDecision.test.tsx` to align with the fixed behavior (passing a `[Recipient Redelivery Request Received]` comment in decision-submission tests) AND add explicit test cases verifying:
    1. Failed follow-up task **without** DMS request -> `tv-dms-resolve-card` and `decision-option-approve` do **NOT** render; awaiting-request notice renders.
    2. Cancelled task or Cancelled delivery (`dmsStatus: 'Cancelled'` or `[Order Cancelled in DMS]` comment), **even if** a prior redelivery request comment existed -> `tv-dms-resolve-card` and `decision-option-approve` do **NOT** render.
    3. Follow-up task **with** `[Recipient Redelivery Request Received]` from DMS -> `tv-dms-resolve-card` renders with Approve / Reject / Return to Sender.
    4. After a Coordinator decision (`Approved`, `Rejected`, or `Return to Sender`) -> `tv-dms-resolve-card` hides again; if a subsequent `[Recipient Redelivery Request Received]` arrives after Attempt #2, it reappears.
    5. Attempt count >= 3 (terminal Return to Sender) -> `tv-dms-resolve-card` and `Approve` do **NOT** render.
  - Add tests in `frontend/src/test/DmsCallPatternOptimizations.test.tsx` (or a focused test file) verifying `DmsDeliveryTab` continues bounded polling when `Delivered` arrives with `podUrl: null` and immediately renders POD once returned, then stops polling.
  - Run `npm --prefix frontend test -- --run` and `npm --prefix frontend run build` — all tests and build must pass.
  - Commit and merge into `feature/stars-dms-pod-speed-and-followup-gating`.

> [!NOTE]
> **Phase 3 execution notes (2026-12-09):**
> - Frontend **918/918** passed (86 files; baseline 908/85). `npm run build` is clean, and `tsc --noEmit` still reports the same 231 pre-existing errors with or without this change.
> - Commit `574d8de`, merged as `ca39664` and pushed.
> - The bounded POD poll tests are in a new focused file, `frontend/src/test/DmsPodReactiveSync.test.tsx` (fake timers): it re-syncs every 3s, renders the POD when it arrives, stops after 5 attempts, and does not poll when the POD is already present.
> - `TaskView.tsx` uses a single `resolveFollowUpState` (`closed` / `decided` / `awaiting-request` / `pending`) in place of the separate flags. After a decision, a later `[Failure Follow-up Update]` with no new request shows "Awaiting redelivery request". The success message for a submitted decision moved from the card (which now closes) to the read-only banner.
> - The attempt-3 test used to expect the card with Approve disabled. It now expects no card, as Step 3.4 item 5 requires.

---

### Phase 4: Full Verification, Performance Benchmarking, Archival, Report & PRs (`step-3-verification-archive-report-and-pr`)
- [x] **Step 4.1 (Regression Verification — STARS Only):**
  - Run full STARS backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj --configuration Release`).
  - Run full STARS frontend test suite (`npm --prefix frontend test -- --run`) and production build (`npm --prefix frontend run build`).
  - Confirm DMS backend (`dotnet build`) and DMS frontend (`npm run build`) compile cleanly. *(Do NOT run DMS unit tests.)*
- [x] **Step 4.2 (Performance Verification):**
  - Measure and record concrete before/after metrics:
    1. **DMS Sync Wakeup Latency:** Blind 30s poll delay vs `IStarsSyncTrigger` channel wakeup (<50 ms in-process trigger).
    2. **POD Payload Size:** Uncompressed 3–5 MB base64 JSON vs compressed `<=1600px` JPEG `0.80` (~100–250 KB, >85–95% reduction).
    3. **STARS POD Repeat Fetch:** Full binary re-download vs HTTP `304 Not Modified` with `ETag`.
- [x] **Step 4.3 (Edge-Case Verification Matrix):**
  - Verify every edge case across both features:
    - [x] POD uploaded via `POST /api/delivery-orders/{id}/pod` triggers instant STARS push.
    - [x] POD uploaded via `PUT /api/delivery-orders/{id}` triggers instant STARS push.
    - [x] Inline POD stripped/omitted fallback still hydrates POD cleanly via DMS M2M `/pod` endpoint.
    - [x] `Delivered` arriving before POD continues bounded auto-poll in `DmsDeliveryTab` and displays POD automatically without page refresh.
    - [x] Resolve Follow-up hidden on Failed delivery with no DMS request.
    - [x] Resolve Follow-up hidden on Cancelled task/delivery (even with prior request).
    - [x] Resolve Follow-up hidden on Attempt >= 3 / Completed / already-decided follow-up.
    - [x] Resolve Follow-up shown ONLY when DMS sends an unanswered `[Recipient Redelivery Request Received]`, and backend rejects unrequested/cancelled API calls with `400`.
- [x] **Step 4.4 (Archive Plan & Write Comprehensive Report):**
  - Check off all completed steps in this plan and archive it to `docs/archived_implementation_plans/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_PLAN.md`.
  - Create comprehensive final report at `docs/reports/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_REPORT.md` containing modified/created file inventory, root-cause fixes, regression results, edge-case verification, and performance deltas.
- [x] **Step 4.5 (Create PRs via `gh` for Both Repositories):**
  - Push feature branches and backup branches to `origin` for both STARS and DMS.
  - Create PRs targeting `main` using `gh pr create` for **both STARS and DMS** (strictly zero AI references in titles, bodies, or commits).

> [!NOTE]
> **Phase 4 execution notes (2026-12-09):** STARS backend **2089/2089**, frontend **918/918**, STARS build clean; DMS `dotnet build` 0 errors and `npm run build` clean (DMS unit tests not run). Details in `docs/reports/STARS_DMS_POD_SPEED_AND_FOLLOWUP_GATING_REPORT.md`.

