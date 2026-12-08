# Implementation Plan: AI Task Title & Description Suggestion Fix & Performance Optimization

**Status:** IN PROGRESS (Phases 0–1 complete)  
**Problem Statement:**  
In STARS Task Management (across all 4 task creation surfaces: Operations Admin Task Modal, System Admin / Manager Task Modal, AI Task Assignment View, and Client Management / FOMS Task Form), clicking **AI Suggest Title** (and **AI Suggest Description**) displays `"Unable to generate AI suggestion."` even when the backend returns `200 OK`. In addition, the underlying fullstack AI suggestion pipeline suffers from unnecessary latency, deprecated Groq request parameters, missing request cancellation, stale modal state, and misclassified HTTP error codes.

**Target Architecture:**  
- **Aligned Fullstack Contract & Strict Type Safety:** Correctly unwrap `AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>` in `AiTextSuggestControl.tsx` (matching `AiRecommendationPanel.tsx` and the rest of `aiService.ts`), add `AbortSignal` support, and enforce `tsc --noEmit` + realistic `AxiosResponse` unit-test mocks so contract drift cannot recur.
- **Performance-Optimal Groq Suggestion Pipeline:** Configure a fast dedicated suggestion model option (`SuggestionModel`, defaulting to `openai/gpt-oss-20b` at ~1,000 tok/s — 2× faster than `openai/gpt-oss-120b` at ~500 tok/s — with `reasoning_effort: "low"`), migrate from deprecated `max_tokens` to `max_completion_tokens`, use strict Structured Outputs (`response_format: { type: "json_schema", ... }`) with graceful fallback, normalize cache keys (case/whitespace-insensitive) to boost cache hit rates, and configure `SocketsHttpHandler.PooledConnectionLifetime` on the `"groq"` `HttpClient`.
- **Responsive, Race-Free Frontend UX:** Add `AbortController` cancellation on unmount / overlapping clicks / input clear, auto-clear stale suggestions/errors when form inputs reset across modal reopens, and add a lightweight bounded client-side session cache (bypassed on `Regenerate`) for 0 ms repeat lookups.

**Scope:** Fullstack STARS (`backend/**`, `backend/Tests/**`, `frontend/src/**`, `docs/**`). **Zero new NuGet or npm packages.**

---

### Repository & Branch Mapping

> [!NOTE]
> Per repository branching rules, **all backup, feature, and step branches for this work will branch directly from `origin/main`**.

| Repository | Production / Base Branch | Backup Branch | Feature Branch | Step Branches |
| :--- | :--- | :--- | :--- | :--- |
| **STARS** (`c:\Users\mikhj\Documents\CAPSTONE-PROJECT\STARS`) | `origin/main` | `backup/main-before-ai-task-suggestion-fix-and-perf` | `feature/ai-task-suggestion-fix-and-perf` | `step-1-backend-ai-task-suggestion-perf-and-reliability`, `step-2-frontend-ai-task-suggestion-fix-and-ux`, `step-3-ai-task-suggestion-regression-and-perf-verification` |

---

## 1. Root Cause Analysis (Fullstack Audit)

A fullstack trace across `TaskController.cs`, `GroqTaskSuggestionService.cs`, `GroqSuitabilityModels.cs`, `GroqSettings.cs`, `Program.cs`, `appsettings.json`, `api.ts`, `main.tsx`, `aiService.ts`, `AiTextSuggestControl.tsx`, `AiTaskTextSuggestion.test.tsx`, and all 4 task creation forms (`AIAssignmentView.tsx`, `OpAdmin_Dashboard.tsx`, `SystemAdmin_Dashboard.tsx`, `TaskForm.tsx`) identified **5 concrete, interacting defects**:

### RC-1 (CRITICAL — Frontend): `AxiosResponse` Double-Nesting Mismatch Causes Unconditional `"Unable to generate AI suggestion."`
- **Where:** `frontend/src/components/AiTextSuggestControl/AiTextSuggestControl.tsx` (L63–85), `frontend/src/services/aiService.ts` (L123–124), `frontend/src/api.ts` (L18–19), `frontend/src/main.tsx` (L33–34), `frontend/src/test/AiTaskTextSuggestion.test.tsx` (L72–118).
- **What Happens:**
  - `api.post<T>(...)` delegates directly to `axios.post<T>(...)`, and `main.tsx:34` registers `axios.interceptors.response.use((response) => response, ...)` — meaning Axios returns the full **`AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>`** (NOT the unwrapped JSON body).
  - Working consumers like `AiRecommendationPanel.tsx:34–36` properly unwrap `const json = res.data;` before reading `json.isSuccess` and `json.data`.
  - `AiTextSuggestControl.tsx:63–79`, however, checks `if (response?.isSuccess && response.data?.suggestion)` directly on the `AxiosResponse` object. On every successful `200 OK` response, `response.isSuccess` is `undefined` and `response.message` is `undefined`, so **both** `AI Suggest Title` and `AI Suggest Description` unconditionally fall into the `else` branch:
    ```ts
    setError(response?.message || 'Unable to generate AI suggestion.');
    ```
  - **Why existing checks missed it:** `AiTaskTextSuggestion.test.tsx` mocked `aiService.suggestTaskText` with an unwrapped `ApiResponse` instead of an `AxiosResponse`, and `frontend/package.json`'s `"build": "vite build"` invokes Vite/esbuild without running `tsc --noEmit`.

### RC-2 (HIGH — Backend Performance & Reliability): Heavy Reasoning Model, Default `reasoning_effort`, Deprecated `max_tokens` & Loose JSON Mode
- **Where:** `backend/Modules/TaskManagement/Groq/GroqTaskSuggestionService.cs` (L109–120), `backend/Modules/TaskManagement/Groq/GroqSuitabilityModels.cs` (L115–132), `backend/appsettings.json` (L66–73).
- **What Happens:**
  - `GroqTaskSuggestionService` sends every short text suggestion request to `openai/gpt-oss-120b` (~500 tokens/sec) with default `reasoning_effort = "medium"`, using the **deprecated** `max_tokens` field (`max_tokens: 1024`) instead of `max_completion_tokens`.
  - For reasoning models on Groq, internal thinking tokens share the completion token budget. Running `medium` reasoning on a 120B model for a 3–10 word task title or 2–4 sentence description adds unnecessary latency and risks empty/truncated `choices[0].message.content` when thinking tokens exhaust the budget.
  - Using `response_format: { type: "json_object" }` only enforces generic JSON syntax rather than guaranteeing the `{"suggestion": "..."}` schema; switching to strict Structured Outputs (`json_schema` with `strict: true`, supported natively by `openai/gpt-oss-20b` and `openai/gpt-oss-120b`) eliminates malformed-key responses.

### RC-3 (HIGH — Backend HTTP Semantics, Cache Hit Rate & Connection Pooling)
- **Where:** `backend/Controllers/TaskController.cs` (L36–47), `backend/Modules/TaskManagement/Groq/GroqTaskSuggestionService.cs` (L122–184), `backend/Program.cs` (L359–362).
- **What Happens:**
  - `TaskController.SuggestTaskText` maps **all** failures to `400 BadRequest`, including upstream Groq `429 Too Many Requests`, missing API key (`503 Service Unavailable`), upstream `5xx` (`502 Bad Gateway`), and timeouts (`504 Gateway Timeout`).
  - `ComputeCacheKey` hashes raw case-sensitive/uncollapsed text (`"Audit  Route  4"` ≠ `"audit route 4"`), lowering server-side cache hit rates.
  - `GroqTaskSuggestionService` sends unbounded user text without clamping excessively long pasted descriptions (wasting prompt tokens and latency) and uses a 30s client timeout without a tighter per-suggestion timeout or `SocketsHttpHandler.PooledConnectionLifetime` configuration.

### RC-4 (MEDIUM — Frontend Race Conditions, Missing `AbortController`, Stale Modal State & Redundant Calls)
- **Where:** `frontend/src/components/AiTextSuggestControl/AiTextSuggestControl.tsx` (L33–108), `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` (L4155–4168).
- **What Happens:**
  - No `AbortController` is passed to Axios: closing a modal, editing the source text, or unmounting leaves requests in flight and allows stale responses to overwrite current state.
  - In `SystemAdmin_Dashboard.tsx`, `useAiTextSuggestion` is mounted at the dashboard root rather than inside the modal body, so closing and reopening the Create Task modal retains stale `suggestion` and `error` banners from the previous task.
  - Dismissing a suggestion and re-clicking the button with identical inputs triggers a redundant full HTTP roundtrip instead of serving instantaneously from a bounded client-side cache.

### RC-5 (LOW — Context Completeness in `OpAdmin_Dashboard.tsx`)
- **Where:** `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` (L986–998).
- **What Happens:** `aiDescSuggest` and `aiTitleSuggest` pass `priority` and `isDelivery`, while `AIAssignmentView.tsx` and `SystemAdmin_Dashboard.tsx` also pass `classification`. Keeping optional context cleanly aligned where available improves suggestion quality without adding complexity.

---

## 2. Standards & Credible Source Justification for Every Finding, Parameter & Fix

Every model choice, API parameter, HTTP status code, connection-pooling setting, and frontend cancellation pattern in this plan is grounded in authoritative official documentation — **zero invented values**:

| Finding / Parameter | Concrete STARS Fix / Value | Authoritative Standard & Rationale | Credible Reference |
| :--- | :--- | :--- | :--- |
| **RC-1: Unwrap `AxiosResponse.data` & Pass `AbortSignal`** | Unwrap `const body = res.data` in `AiTextSuggestControl.tsx` (keeping `aiService.suggestTaskText` returning `AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>` consistent with all sibling `aiService` methods); pass `{ signal }` via `AbortController` and ignore cancellations using `axios.isCancel(err)`. | **Axios Official Documentation** specifies that resolved promises return an `AxiosResponse` whose parsed JSON payload lives under `response.data`, and recommends native `AbortController` (`signal`) + `axios.isCancel(error)` (since v0.22.0, replacing deprecated `CancelToken`) to prevent React race conditions and stale state updates on unmount or input change. | [Axios Docs: Response Schema](https://axios-http.com/docs/res_schema) · [Axios Docs: Cancellation](https://axios-http.com/docs/cancellation) |
| **RC-2: Fast Suggestion Model (`openai/gpt-oss-20b` @ ~1,000 tok/s) & `reasoning_effort: "low"`** | Add optional `GroqSettings.SuggestionModel` (default `"openai/gpt-oss-20b"`, falling back to `Model` if explicitly overridden to a custom model) and set `reasoning_effort = "low"` for task text suggestions while leaving `GroqSuitabilityService` untouched on `openai/gpt-oss-120b`. | **Groq Official Production Models & Reasoning Documentation** lists `openai/gpt-oss-20b` at **~1,000 tokens/sec** (vs. `openai/gpt-oss-120b` at **~500 tokens/sec** — 2× throughput) and documents `reasoning_effort` (`"low"`, `"medium"`, `"high"`, default `"medium"`) to minimize internal reasoning latency for straightforward formatting/summarization tasks. | [Groq Docs: Production Models](https://console.groq.com/docs/models) · [Groq Docs: Reasoning](https://console.groq.com/docs/reasoning) |
| **RC-2: Migrate `max_tokens` → `max_completion_tokens`** | Serialize `max_completion_tokens` on `GroqChatRequest` (using `512` for `title` mode and `1024` for `description` mode, adequate for `low` reasoning + JSON output) instead of deprecated `max_tokens`. | **Groq API Reference** officially marks `max_tokens` as **deprecated** in favor of `max_completion_tokens`, and notes that reasoning models share `max_completion_tokens` across internal thinking tokens and final output tokens. | [Groq Docs: API Reference (Chat Completions)](https://console.groq.com/docs/api-reference#chat-create) · [Groq Docs: Reasoning](https://console.groq.com/docs/reasoning) |
| **RC-2: Strict Structured Outputs (`json_schema`)** | Use `response_format: { type: "json_schema", json_schema: { name: "task_text_suggestion", strict: true, schema: { type: "object", properties: { suggestion: { type: "string" } }, required: ["suggestion"], additionalProperties: false } } }` for GPT-OSS models, retaining `ParseAndSanitizeSuggestion` sanitization and fallback safety. | **Groq Structured Outputs Documentation** confirms `openai/gpt-oss-20b` and `openai/gpt-oss-120b` natively support strict `json_schema` and explicitly recommends `json_schema` over `json_object` for guaranteed key presence, type safety, and predictable parsing. | [Groq Docs: Structured Outputs](https://console.groq.com/docs/structured-outputs) |
| **RC-3: Proper HTTP Status Mapping (`400` / `429` / `502` / `503` / `504`)** | Return `400` only for client validation failures; return `429` when Groq rate-limits, `503` when API key is unconfigured, `502` on upstream Groq 5xx/invalid responses, and `504` on upstream timeout. | **IETF RFC 9110 (HTTP Semantics)** defines `400 Bad Request` (§15.5.1) strictly for client input errors, `429 Too Many Requests` (RFC 6585), `502 Bad Gateway` (§15.6.3) for invalid upstream responses, `503 Service Unavailable` (§15.6.4) for unconfigured/unavailable service, and `504 Gateway Timeout` (§15.6.5) for upstream timeouts. | [IETF RFC 9110 §15.5–15.6](https://datatracker.ietf.org/doc/html/rfc9110#section-15.5) |
| **RC-3: `SocketsHttpHandler` `PooledConnectionLifetime` & `CancellationToken` Propagation** | Configure `SocketsHttpHandler` with `PooledConnectionLifetime = TimeSpan.FromMinutes(15)` on the `"groq"` named `HttpClient` in `Program.cs`, and link a 15-second suggestion timeout token with `HttpContext.RequestAborted` (`cancellationToken`). | **Microsoft Learn (.NET HttpClient Guidelines)** recommends `SocketsHttpHandler` with `PooledConnectionLifetime = TimeSpan.FromMinutes(15)` to keep HTTP/2 connections warm while respecting DNS updates, and forwarding `CancellationToken` on every `SendAsync` call to abort upstream work immediately when clients cancel. | [Microsoft Learn: Guidelines for using HttpClient](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/http/httpclient-guidelines) · [Microsoft Learn: IHttpClientFactory](https://learn.microsoft.com/en-us/dotnet/core/extensions/httpclient-factory) |

---

## 3. End-to-End Architecture & Performance Summary

### 3.1 Connected Fullstack Request Flow

```mermaid
sequenceDiagram
    participant UI as Task Form (AiTextSuggestControl)
    participant ClientCache as Client Session Map Cache (max 20)
    participant API as TaskController (POST /api/Task/ai-suggest)
    participant Svc as GroqTaskSuggestionService + IMemoryCache
    participant Groq as Groq API (openai/gpt-oss-20b, reasoning_effort=low)

    UI->>UI: Abort any prior in-flight request (AbortController)
    alt !regenerate && ClientCache.has(normalizedKey)
        ClientCache-->>UI: Instant 0 ms cached suggestion (fromCache: true)
    else Network request
        UI->>API: POST /api/Task/ai-suggest { mode, title/description, context, regenerate } (signal)
        API->>Svc: SuggestTaskTextAsync(dto, linkedCancellationToken)
        Svc->>Svc: Validate + normalize whitespace/case -> SHA-256 cache key
        alt !regenerate && IMemoryCache hit
            Svc-->>API: 200 OK { isSuccess: true, data: { mode, suggestion, fromCache: true } }
        else Cache miss or regenerate
            Svc->>Groq: POST chat/completions (openai/gpt-oss-20b, reasoning_effort="low", max_completion_tokens, strict json_schema)
            Groq-->>Svc: {"suggestion": "..."}
            Svc->>Svc: Parse, sanitize, length-cap, store in IMemoryCache
            Svc-->>API: 200 OK { isSuccess: true, data: { mode, suggestion, fromCache: false } }
        end
        API-->>UI: AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>
        UI->>UI: Unwrap res.data -> update ClientCache + render preview card
    end
```

### 3.2 Performance Optimization Summary

| Optimization | Before | After | Expected Impact |
| :--- | :--- | :--- | :--- |
| **1. Fast Model + Low Reasoning Effort** | `openai/gpt-oss-120b` (~500 tok/s) with default `medium` reasoning | `openai/gpt-oss-20b` (~1,000 tok/s) with `reasoning_effort: "low"` + tight `max_completion_tokens` (`512` title / `1024` desc) | **~2× higher generation throughput** + substantially fewer internal reasoning tokens |
| **2. Strict `json_schema` + Bounded Prompt Input** | Loose `json_object` + unbounded prompt text | Native strict `json_schema` + prompt input cap (`MaxTitleLength` / `MaxDescriptionLength`) | Eliminates malformed-JSON retries/empty responses and caps prompt token bloat |
| **3. Normalized Server Cache Key** | Raw case/whitespace-sensitive SHA-256 key | Whitespace-collapsed, case-normalized SHA-256 key | Higher `IMemoryCache` hit rate across minor typing/casing differences |
| **4. Client-Side Bounded Session Cache** | Full Azure roundtrip on every dismiss → re-click | Bounded 20-entry `Map` cache (bypassed on `Regenerate`) | **0 ms** instant response on repeat clicks; 0 redundant backend/Groq calls |
| **5. `SocketsHttpHandler` Connection Pooling & `AbortController`** | Default handler + no client-side request abort | `PooledConnectionLifetime = 15 min` + linked 15s timeout + `AbortController` | Warm TLS/HTTP2 reuse to Groq + immediate cancellation of abandoned requests |

---

## 4. Multi-Step Checkable Implementation Plan

> [!IMPORTANT]
> **Failure Escalation Rule:** If coding or testing fails **3 consecutive times** on any step, **STOP immediately**, notify the user, and produce a failure report in `docs/reports/` instead of retrying indefinitely.

---

### Phase 0: Branch Setup & Backup Point
- [x] **0.1** Fetch latest `origin/main` (`git fetch origin main`).
- [x] **0.2** Create and push backup branch `backup/main-before-ai-task-suggestion-fix-and-perf` directly from `origin/main`.
- [x] **0.3** Create feature branch `feature/ai-task-suggestion-fix-and-perf` directly from `origin/main`.

---

### Phase 1: Backend — Fast Groq Suggestion Pipeline, Strict Schema, Normalized Cache & HTTP Status Alignment
**Step Branch:** `step-1-backend-ai-task-suggestion-perf-and-reliability` (branched from `feature/ai-task-suggestion-fix-and-perf`)

- [x] **1.1 Extend `GroqSettings` & `GroqChatRequest` (Backwards-Compatible)**
  - Edit `backend/Modules/TaskManagement/Groq/GroqSettings.cs` and `backend/appsettings.json`:
    - Add `public string SuggestionModel { get; set; } = "openai/gpt-oss-20b";` and `public int SuggestionTimeoutSeconds { get; set; } = 15;` (leaving `Model = "openai/gpt-oss-120b"` intact for `GroqSuitabilityService`).
  - Edit `backend/Modules/TaskManagement/Groq/GroqSuitabilityModels.cs`:
    - Add `MaxCompletionTokens` (`[JsonPropertyName("max_completion_tokens")]`, `WhenWritingNull`) and `ReasoningEffort` (`[JsonPropertyName("reasoning_effort")]`, `WhenWritingNull`) to `GroqChatRequest`, and support optional `JsonSchema` (`[JsonPropertyName("json_schema")]`, `WhenWritingNull`) on `GroqResponseFormat` so `GroqSuitabilityService` continues working with zero breaking changes.
- [x] **1.2 Optimize `GroqTaskSuggestionService.cs` & `GroqTaskSuggestionModels.cs`**
  - Add a clean internal/public `TaskTextSuggestionFailureKind` (or status code property on a lightweight service result / error code) so `TaskController` maps failures cleanly (`Validation` → `400`, `RateLimited` → `429`, `ServiceUnavailable` → `503`, `UpstreamError` → `502`, `Timeout` → `504`) while preserving `ApiResponseDTO<TaskTextSuggestionResponseDTO>` JSON shape (`isSuccess`, `message`, `data`) 100%.
  - Update `SuggestTaskTextAsync`:
    - Clamp incoming `trimmedTitle` / `trimmedDescription` to `MaxTitleLength` / `MaxDescriptionLength` before building prompts so oversized inputs cannot inflate token usage.
    - Normalize whitespace & lowercase in `ComputeCacheKey` so `"Audit  Route 4"` and `"audit route 4"` share the same cache entry.
    - Use `SuggestionModel` (fallback to `Model`), `ReasoningEffort = "low"`, `MaxCompletionTokens = mode == "title" ? 512 : 1024`, and strict `json_schema` `ResponseFormat` for `openai/gpt-oss-*` models (falling back to `json_object` if a custom non-GPT-OSS model is configured).
    - Apply a linked `CancellationTokenSource` with `_settings.SuggestionTimeoutSeconds` (15s) on top of the incoming request `CancellationToken`, distinguishing user cancellation from upstream timeout.
    - Harden `ParseAndSanitizeSuggestion`: handle `choices[0].message.content`, strip optional fences, validate `suggestion` non-empty, sanitize quotes/newlines/trailing periods for titles, and enforce max lengths.
- [x] **1.3 Align `TaskController.cs` & `Program.cs` Connection Pooling**
  - Edit `backend/Controllers/TaskController.cs` (`POST /api/Task/ai-suggest`): map failure categories to accurate HTTP status codes (`400`, `429`, `502`, `503`, `504`) while keeping `200 OK` and `ApiResponseDTO` body intact.
  - Edit `backend/Program.cs`: configure `SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(15) }` on the `"groq"` named `HttpClient`.
- [x] **1.4 Build, Test & Merge Step 1**
  - Run `dotnet build` and `dotnet test backend/Tests/Backend.Tests.csproj --filter "FullyQualifiedName~Groq"` to verify both `GroqTaskSuggestionServiceTests` and `GroqSuitabilityServiceTests` pass; commit and merge `step-1-backend-ai-task-suggestion-perf-and-reliability` into `feature/ai-task-suggestion-fix-and-perf`.

---

### Phase 2: Frontend — `AxiosResponse` Unwrapping Fix, `AbortController`, Client Cache & Modal Lifecycle Alignment
**Step Branch:** `step-2-frontend-ai-task-suggestion-fix-and-ux` (branched from `feature/ai-task-suggestion-fix-and-perf`)

- [ ] **2.1 Add `AbortSignal` Support to `aiService.suggestTaskText`**
  - Edit `frontend/src/services/aiService.ts`: update `suggestTaskText` signature to accept an optional `signal?: AbortSignal` parameter and forward `{ signal }` to `api.post<ApiResponse<TaskTextSuggestionResponse>>('/api/Task/ai-suggest', payload, { signal })` (preserving the exact `AxiosResponse<ApiResponse<TaskTextSuggestionResponse>>` return type consistent with all other `aiService` methods).
- [ ] **2.2 Fix & Optimize `AiTextSuggestControl.tsx`**
  - **Fix RC-1:** Unwrap `const body = response.data;` and validate `body?.isSuccess && body.data?.suggestion`, setting `suggestion` from `body.data.suggestion` and `fromCache` from `Boolean(body.data.fromCache)`, and displaying `body?.message || 'Unable to generate AI suggestion.'` on failure.
  - **Fix RC-4 (Cancellation & Race Safety):**
    - Track an `AbortController` ref per hook instance; abort any in-flight request before starting a new one, on unmount, and when `dismiss()` is called.
    - Ignore aborted requests (`axios.isCancel(err)` or `err?.name === 'CanceledError'` / `'AbortError'`) without flashing an error banner.
  - **Fix RC-4 (Stale Modal State):**
    - Auto-clear `error` whenever `trimmed` changes, and auto-reset stale `suggestion`/`error` when `trimmed.length < minLength` (which automatically cleans up `SystemAdmin_Dashboard` and all other modals on form reset/close without extra boilerplate).
    - Expose a `reset()` method on `AiTextSuggestionState` for explicit resets if needed.
  - **Performance (Bounded Client Cache):**
    - Add a simple module-level bounded `Map<string, string>` (max 20 entries, normalized key matching backend normalization, bypassed when `regenerate === true`) so dismissing and re-clicking returns in **0 ms** without a redundant network request.
  - **Actionable Error Messages:** Surface backend `err.response?.data?.message` cleanly (including friendly 429 rate-limit and 504 timeout messages).
- [ ] **2.3 Verify All 4 Task Creation Integrations**
  - Audit `AIAssignmentView.tsx`, `OpAdmin_Dashboard.tsx`, `SystemAdmin_Dashboard.tsx`, and `TaskForm.tsx` to confirm both Title and Description suggest buttons/previews stay 100% aligned with the updated hook (and no stale state leaks on modal close/reset).
- [ ] **2.4 Typecheck, Build & Merge Step 2**
  - Run `npx tsc --noEmit` (verifying zero TypeScript errors in `AiTextSuggestControl.tsx`, `aiService.ts`, and tests), `npm run build`, and `npx vitest run src/test/AiTaskTextSuggestion.test.tsx`; commit and merge `step-2-frontend-ai-task-suggestion-fix-and-ux` into `feature/ai-task-suggestion-fix-and-perf`.

---

### Phase 3: Regression, Edge-Case & Performance Verification
**Step Branch:** `step-3-ai-task-suggestion-regression-and-perf-verification` (branched from `feature/ai-task-suggestion-fix-and-perf`)

- [ ] **3.1 Backend Unit, Controller & Performance Tests (`backend/Tests/AI-Expert-System-Tests/`)**
  - Expand `GroqTaskSuggestionServiceTests.cs` to cover:
    - Request payload verification: confirms `openai/gpt-oss-20b`, `reasoning_effort: "low"`, `max_completion_tokens` (not deprecated `max_tokens`), and strict `json_schema` are sent.
    - Normalized cache-key hits (`"Audit  Route  4"` vs `"audit route 4"` → 1 upstream call).
    - Prompt input clamping for oversized descriptions (`> 2000` chars) and titles (`> 150` chars).
    - Failure classification & `TaskController` HTTP status mapping (`400` validation, `429` rate limit, `502` upstream 5xx / empty JSON, `503` missing API key, `504` timeout).
    - Cancellation propagation (`OperationCanceledException` when caller aborts vs `504` when internal 15s timeout fires).
    - **Performance Benchmark Test:** Measure normalized cache-hit throughput/latency (1,000 cache-hit lookups `< 50 ms` total, `< 0.1 ms` avg) and verify zero extra upstream calls.
- [ ] **3.2 Frontend Unit & Component Tests (`frontend/src/test/AiTaskTextSuggestion.test.tsx`)**
  - Fix mocks to return realistic **`AxiosResponse`** objects (`{ data: { isSuccess, message, data: { mode, suggestion, fromCache } }, status: 200, ... }`) — eliminating the mock mismatch that hid RC-1.
  - Add tests covering:
    - Title → Description (`mode: "description"`) and Description → Title (`mode: "title"`) end-to-end with `AxiosResponse` unwrapping.
    - Client-side session cache hit (0 extra network calls on Dismiss → Re-suggest) and `Regenerate` cache bypass.
    - `AbortController` cancellation on unmount / overlapping clicks (no error banner flashed on cancel).
    - Stale suggestion/error auto-clear when source text is cleared (modal reset scenario).
    - Error handling for backend `400`, `429`, `502`, `503`, `504` responses (displays exact server message, never generic fallback when server provides one).
- [ ] **3.3 Full Regression Suite**
  - Run full backend test suite (`dotnet test backend/Tests/Backend.Tests.csproj`) — confirm all existing AI suitability, task management, workflow, notification, and auth tests pass with 0 regressions.
  - Run full frontend test suite (`npm test`), TypeScript check (`npx tsc --noEmit`), and production build (`npm run build`).
  - Commit and merge `step-3-ai-task-suggestion-regression-and-perf-verification` into `feature/ai-task-suggestion-fix-and-perf`.

---

### Phase 4: Archival, Comprehensive Report & Production PR
- [ ] **4.1** Verify all Phases 0–3 checklist items are complete and checked off.
- [ ] **4.2** Archive this completed plan from `docs/AI_TASK_SUGGESTION_FIX_AND_PERF_PLAN.md` to `docs/archived_implementation_plans/AI_TASK_SUGGESTION_FIX_AND_PERF_PLAN.md`.
- [ ] **4.3** Write a comprehensive verification & implementation report to `docs/reports/AI_TASK_SUGGESTION_FIX_AND_PERF_REPORT.md` documenting all created/modified files, root causes resolved, test results, edge-case coverage, and performance benchmarks.
- [ ] **4.4** Push `feature/ai-task-suggestion-fix-and-perf` and create a Pull Request into `origin/main` using `gh pr create` (with clean engineering language and **zero** AI/Claude attribution).

---

## 5. Edge-Case Verification Matrix

| # | Edge Case | Expected Behavior |
| :--- | :--- | :--- |
| EC-1 | User enters >= 10 chars in Description and clicks **AI Suggest Title** | Unwraps `AxiosResponse.data`, displays preview card with sanitized title (`<= 150` chars, no quotes/trailing period); clicking **Apply** populates Task Title and clears title validation error. |
| EC-2 | User enters >= 3 chars in Title and clicks **AI Suggest Description** | Unwraps `AxiosResponse.data`, displays preview card with concise plain-text description (`<= 2000` chars); clicking **Apply** populates Description and clears description validation error. |
| EC-3 | User enters `< 3` chars in Title or `< 10` chars in Description | Corresponding AI Suggest button remains disabled with clear tooltip; backend also rejects short inputs with `400 Bad Request`. |
| EC-4 | User clicks **AI Suggest Title**, dismisses preview, then clicks **AI Suggest Title** again with same text | Served instantaneously (`0 ms`) from client-side session cache with `Cached` badge and **0** network requests. |
| EC-5 | User clicks **Regenerate** on an active preview | Bypasses both client-side cache and backend `IMemoryCache` (`regenerate: true`), fetches a fresh suggestion, and updates both caches. |
| EC-6 | Two requests differ only by letter case or extra whitespace (`"Audit  Route  4"` vs `"audit route 4"`) | Normalized cache key hits `IMemoryCache` (and client cache), avoiding redundant Groq API calls. |
| EC-7 | User clicks **AI Suggest Title** and immediately closes the modal or clears the description before response arrives | `AbortController` cancels the in-flight request; no stale preview or error banner appears when the modal is reopened. |
| EC-8 | Groq API returns `429 Too Many Requests` or times out after 15s | Backend returns `429` or `504` (not `400`) with a clear actionable message; frontend renders that specific message in the dismissible error banner. |
| EC-9 | `GroqSettings:ApiKey` is missing/empty | Backend returns `503 Service Unavailable` with graceful message; no exception thrown and 0 outbound HTTP calls made. |
| EC-10 | Existing `GroqSuitabilityService` (AI employee assignment ranking) | Untouched behavior: continues using `GroqSettings.Model` (`openai/gpt-oss-120b`), existing prompt/schema, and passes all existing suitability tests with 0 regressions. |
