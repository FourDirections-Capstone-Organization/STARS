# AI Task Suggestion Fix & Performance Report

**Date:** 2026-12-08
**Branch:** `feature/ai-task-suggestion-fix-and-perf` (step branches 1–3 merged)
**Plan:** `docs/archived_implementation_plans/AI_TASK_SUGGESTION_FIX_AND_PERF_PLAN.md`

---

## 1. Summary

**AI Suggest Title** and **AI Suggest Description** showed "Unable to generate AI suggestion." on every task creation surface even when the backend returned `200 OK`. The control read `isSuccess` from the Axios response object instead of from `response.data`. This work fixes that defect and tightens the surrounding pipeline: a faster Groq configuration, accurate HTTP status codes, request cancellation, stale-state cleanup and caching on both server and client.

## 2. Root Causes Resolved

| ID | Area | Resolution |
| :-- | :-- | :-- |
| RC-1 | Frontend | `AiTextSuggestControl` now unwraps `response.data` (`AxiosResponse<ApiResponse<...>>`), consistent with the rest of `aiService`. |
| RC-2 | Backend | Suggestions use `SuggestionModel` (default `openai/gpt-oss-20b`), `reasoning_effort: "low"`, `max_completion_tokens` (512 title / 1024 description) instead of deprecated `max_tokens`, and strict `json_schema` output. Non GPT-OSS models fall back to `json_object` without `reasoning_effort`. `GroqSuitabilityService` still uses `Model`. |
| RC-3 | Backend | `TaskController` maps failures to `400` / `429` / `502` / `503` / `504` via `TaskTextSuggestionErrorCodes`; the JSON body shape is unchanged. Cache keys ignore case and whitespace; inputs are clamped to 150 / 2000 characters; a 15 s linked timeout distinguishes upstream timeout (`504`) from caller cancellation; the `"groq"` client uses `SocketsHttpHandler.PooledConnectionLifetime = 15 min`. |
| RC-4 | Frontend | `AbortController` per hook instance (abort on unmount, new request, source change, dismiss); errors and previews clear when the source text changes or drops below the minimum; bounded 20-entry client cache (bypassed on Regenerate); `reset()` exposed. |
| RC-5 | Frontend | `OpAdmin_Dashboard` passes `classification` like the other surfaces. |

## 3. Files Changed

**Backend:** `Controllers/TaskController.cs`, `Program.cs`, `appsettings.json`, `Modules/TaskManagement/Groq/GroqSettings.cs`, `GroqSuitabilityModels.cs`, `GroqTaskSuggestionModels.cs`, `GroqTaskSuggestionService.cs`, `Tests/AI-Expert-System-Tests/GroqTaskSuggestionServiceTests.cs`.

**Frontend:** `components/AiTextSuggestControl/AiTextSuggestControl.tsx`, `services/aiService.ts`, `Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx`, `Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx`, `test/AiTaskTextSuggestion.test.tsx`.

**Docs:** the implementation plan (archived) and this report.

No new NuGet or npm packages were added.

## 4. Test Results

| Suite | Result |
| :-- | :-- |
| Backend `--filter Groq` | 60 passed, 0 failed |
| Backend full (`Backend.Tests`) | 1990 passed, 0 failed |
| Frontend `AiTaskTextSuggestion.test.tsx` | 22 passed |
| Frontend full (`vitest run`) | 894 passed, 1 failed (pre-existing, see below) |
| `npx tsc --noEmit` | 231 errors, none in `AiTextSuggestControl`, `aiService` or `AiTaskTextSuggestion.test.tsx`; same count as the pre-existing baseline |
| `npm run build` | succeeds |

**Pre-existing failure:** `QaV4Phase4Defects.test.tsx > 4.2 FomsFinancialMetricsView reads payments total and totalPages` fails identically at the base commit `4d57787` (before this feature), so it is unrelated to this change.

### Edge-case coverage (plan section 5)

- **EC-1/EC-2:** Title ↔ Description round trips with a realistic `AxiosResponse` mock (the former mock shape hid RC-1).
- **EC-3:** buttons disabled below the minimum lengths; backend validation returns `400`.
- **EC-4/EC-5:** client cache hit makes 0 extra network calls; Regenerate bypasses and refreshes it; cache is bounded to 20 entries.
- **EC-6:** case/whitespace variants share one cache entry on both server (1 upstream call) and client.
- **EC-7:** abort on unmount, abort on source change with a late stale response ignored, no error banner on cancellation.
- **EC-8:** `429` and `504` (server message shown verbatim, with actionable fallbacks when none is supplied).
- **EC-9:** missing API key returns `503` with 0 outbound HTTP calls.
- **EC-10:** `GroqSuitabilityService` tests all still pass.

### Performance

- Request payload verified: `openai/gpt-oss-20b`, `reasoning_effort: "low"`, `max_completion_tokens`, no `max_tokens`, strict `json_schema`.
- Server cache-hit benchmark: 1,000 normalized lookups complete in under 50 ms total (under 0.1 ms average) with zero extra upstream calls.
- Client cache hit: no network request on Dismiss → re-suggest.
- The throughput figures for the 20B model (about 2× the 120B model) come from Groq's published model documentation; they were not measured in this repository.
