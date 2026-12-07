# AI Task Title & Description Recommendation — Implementation Report

## 1. Overview
Added a bidirectional AI recommendation feature to STARS task creation powered by the existing **Groq LLM** integration (`GroqSettings`, `"groq"` `HttpClient`, and `IMemoryCache`):
- **Title → Description (`mode: "description"`)**: Recommends an actionable, domain-grounded task description from a user-entered task title (minimum 3 characters) and optional context (classification, priority, department, DMS delivery flag).
- **Description → Title (`mode: "title"`)**: Recommends a concise, action-oriented task title (<= 150 characters) from a user-entered task description (minimum 10 characters) and optional context.

---

## 2. Backend Changes

| File | Change | Description |
| :--- | :--- | :--- |
| `backend/Modules/TaskManagement/Groq/GroqTaskSuggestionModels.cs` | Created | Added `TaskTextSuggestionRequestDTO`, `TaskTextSuggestionResponseDTO`, and `GroqTextSuggestionEnvelope`. |
| `backend/Modules/TaskManagement/Groq/IGroqTaskSuggestionService.cs` | Created | Interface defining `SuggestTaskTextAsync`. |
| `backend/Modules/TaskManagement/Groq/GroqTaskSuggestionService.cs` | Created | Groq Chat Completions client reusing `GroqSettings`, `IHttpClientFactory` (`"groq"`), and `IMemoryCache` (SHA-256 keyed). Enforces input validation, prompt-injection resistance, JSON schema parsing, length caps (150 chars for title, 2000 chars for description), and `Regenerate` cache bypass. |
| `backend/Program.cs` | Modified | Registered `IGroqTaskSuggestionService` → `GroqTaskSuggestionService` in DI. |
| `backend/Controllers/TaskController.cs` | Modified | Injected `IGroqTaskSuggestionService` and added `POST /api/Task/ai-suggest` guarded by `AuthorizationPolicies.CoordinatorAndAbove`. |
| `backend/Tests/AI-Expert-System-Tests/GroqTaskSuggestionServiceTests.cs` | Created | Added 6 unit tests covering Title→Description, Description→Title sanitization, caching, `Regenerate` cache bypass, validation, missing API key handling, and upstream HTTP errors. |

---

## 3. Frontend Changes

| File | Change | Description |
| :--- | :--- | :--- |
| `frontend/src/services/aiService.ts` | Modified | Added `TaskTextSuggestionMode`, `TaskTextSuggestionRequest`, `TaskTextSuggestionResponse`, and `aiService.suggestTaskText`. |
| `frontend/src/components/AiTextSuggestControl/AiTextSuggestControl.tsx` | Created | Reusable `useAiTextSuggestion` hook, `AiTextSuggestButton`, and `AiTextSuggestPreview` (inline preview with **Apply**, **Regenerate**, and **Dismiss** actions so existing user input is never overwritten unexpectedly). |
| `frontend/src/components/AiTextSuggestControl/AiTextSuggestControl.css` | Created | Styling for the AI suggest trigger button, inline preview card, cache badge, and error banner. |
| `frontend/src/Pages/EmergingTechAI/AIAssignmentView.tsx` | Modified | Integrated bidirectional AI suggest buttons and preview cards on Task Title and Description fields. |
| `frontend/src/Pages/OpAdmin_Dashboard/OpAdmin_Dashboard.tsx` | Modified | Integrated bidirectional AI suggest buttons and preview cards in the Operations Admin Task Creation Modal. |
| `frontend/src/Pages/SystemAdmin_Dashboard/SystemAdmin_Dashboard.tsx` | Modified | Integrated bidirectional AI suggest buttons and preview cards in the System Admin / Manager Task Creation Modal. |
| `frontend/src/components/ClientManagement/TaskForm.tsx` | Modified | Integrated bidirectional AI suggest buttons and preview cards in the Client Management / FOMS Task Creation Form. |
| `frontend/src/test/AiTaskTextSuggestion.test.tsx` | Created | Added 3 Vitest component tests covering minimum-length disabling, Title→Description + Apply, and Description→Title + Regenerate + Dismiss. |

---

## 4. Verification Results

| Check | Command | Result |
| :--- | :--- | :--- |
| **Backend Unit Tests** | `dotnet test backend\Tests\Backend.Tests.csproj --filter "FullyQualifiedName~GroqTaskSuggestionServiceTests" --no-restore` | **Passed** (6/6 passed, 0 failed, 0 skipped) |
| **Frontend Unit Tests** | `npx vitest run src/test/AiTaskTextSuggestion.test.tsx` | **Passed** (3/3 passed) |
| **Frontend Production Build** | `npm run build` (`vite build`) | **Passed** (`dist/` built cleanly, 2619 modules transformed) |
