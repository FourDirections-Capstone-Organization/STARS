using Backend.Models;
using Backend.Models.DTOs;

namespace Backend.Modules.UserAccountManagement;

public interface IUserService
{
    Task<ApiResponseDTO<UserResponseDTO>> RegisterAsync(RegisterUserDTO dto, string? frontendBaseUrl = null);
    Task<ApiResponseDTO<PaginatedResponseDTO<UserResponseDTO>>> GetAllAsync(int pageNumber = 1, int pageSize = 10, string? search = null, string? role = null, Guid? departmentId = null, string? status = null);
    Task<ApiResponseDTO<UserResponseDTO>> GetByIdAsync(Guid id);
    Task<ApiResponseDTO<UserResponseDTO>> GetByEmployeeNumberAsync(string employeeNumber);
    /// <summary>
    /// Updates a profile. A new email for a verified account is held in PendingEmail until verified;
    /// frontendBaseUrl (an allowed CORS origin) builds the verification link.
    /// </summary>
    Task<ApiResponseDTO<UserResponseDTO>> UpdateAsync(Guid id, UpdateUserDTO dto, Guid? requestUserId = null, string? frontendBaseUrl = null);
    /// <summary>Clears a pending email change and invalidates its link. Allowed for a Manager or the account owner.</summary>
    Task<ApiResponseDTO<bool>> CancelPendingEmailAsync(Guid id, Guid? requestUserId);
    Task<ApiResponseDTO<bool>> DeactivateAsync(Guid id, Guid? requestUserId = null);
    Task<ApiResponseDTO<bool>> ActivateAsync(Guid id, Guid? requestUserId = null);
    /// <summary>Manager early unlock: clears a temporary login lockout and any MFA lockout.</summary>
    Task<ApiResponseDTO<bool>> UnlockAsync(Guid id, Guid? requestUserId = null);
    Task<ApiResponseDTO<bool>> ArchiveAsync(Guid id, Guid? requestUserId = null);
    Task<ApiResponseDTO<bool>> ResendLoginCredentialsAsync(Guid userId, Guid? requestUserId = null);
    /// <summary>Next PREFIX-NNN Employee ID for a 3-letter prefix (default EMP); fails for an invalid prefix.</summary>
    Task<ApiResponseDTO<string>> GenerateEmployeeNumberAsync(string? prefix = EmployeeNumberHelper.DefaultPrefix);
    System.Threading.Tasks.Task SeedDefaultManagerAsync();
    System.Threading.Tasks.Task SeedTestAccountsAsync();
}
