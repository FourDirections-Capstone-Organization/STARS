using Backend.Models;
using Backend.Models.DTOs;

namespace Backend.Modules.OrganizationalStructure;

public interface IDepartmentService
{
    Task<ApiResponseDTO<PaginatedResponseDTO<DepartmentResponseDTO>>> GetAllAsync(int pageNumber = 1, int pageSize = 10, bool includeInactive = false, CancellationToken cancellationToken = default);
    Task<ApiResponseDTO<DepartmentResponseDTO>> GetByIdAsync(Guid id, CancellationToken cancellationToken = default);
    Task<ApiResponseDTO<DepartmentResponseDTO>> CreateAsync(CreateDepartmentDTO dto, Guid managerUserId);
    Task<ApiResponseDTO<DepartmentResponseDTO>> UpdateAsync(Guid id, UpdateDepartmentDTO dto, Guid managerUserId);
    Task<ApiResponseDTO<bool>> DeleteAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default);
    Task<ApiResponseDTO<DepartmentResponseDTO>> ActivateAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default);
    Task<ApiResponseDTO<DepartmentRosterDTO>> AssignEmployeeDepartmentAsync(AssignDepartmentDTO dto, Guid managerUserId);
    Task<ApiResponseDTO<DepartmentRosterDTO>> GetDepartmentRosterAsync(Guid departmentId);
    Task<ApiResponseDTO<List<DepartmentRosterDTO>>> GetAllDepartmentRostersAsync();
    System.Threading.Tasks.Task SeedDefaultDepartmentsAsync();
    System.Threading.Tasks.Task SeedDefaultPositionsAsync();
    System.Threading.Tasks.Task AssignEncodersToEncodingDepartmentAsync();
}
