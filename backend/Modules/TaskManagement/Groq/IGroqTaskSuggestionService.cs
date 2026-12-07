using Backend.Models;

namespace Backend.Modules.TaskManagement.Groq;

/// <summary>
/// Service for generating bidirectional AI task text recommendations
/// (Task Title from Description and Task Description from Title) via Groq LLM.
/// </summary>
public interface IGroqTaskSuggestionService
{
    Task<ApiResponseDTO<TaskTextSuggestionResponseDTO>> SuggestTaskTextAsync(
        TaskTextSuggestionRequestDTO request,
        CancellationToken cancellationToken = default);
}
