using System.Linq.Expressions;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Microsoft.EntityFrameworkCore;

namespace Backend.Modules.OrganizationalStructure;

public class JobPositionService : IJobPositionService
{
    private readonly AppDbContext _db;

    // Shared SQL projection: department name is a join, active member count a COUNT subquery.
    private static readonly Expression<Func<JobPosition, JobPositionResponseDTO>> ToResponseDto = jp => new JobPositionResponseDTO
    {
        Id = jp.Id,
        Name = jp.Name,
        DepartmentId = jp.DepartmentId,
        DepartmentName = jp.Department != null ? jp.Department.Name : null,
        IsActive = jp.IsActive,
        CreatedAt = jp.CreatedAt,
        UserCount = jp.Users.Count(u => u.IsActive && !u.IsDeactivated)
    };

    public JobPositionService(AppDbContext db)
    {
        _db = db;
    }

    public Task<ApiResponseDTO<PaginatedResponseDTO<JobPositionResponseDTO>>> GetAllAsync(
        int pageNumber = 1,
        int pageSize = 10,
        bool includeInactive = false,
        CancellationToken cancellationToken = default)
    {
        return GetPageAsync(_db.JobPositions.AsNoTracking(), pageNumber, pageSize, includeInactive, cancellationToken);
    }

    public Task<ApiResponseDTO<PaginatedResponseDTO<JobPositionResponseDTO>>> GetByDepartmentAsync(
        Guid departmentId,
        int pageNumber = 1,
        int pageSize = 10,
        bool includeInactive = false,
        CancellationToken cancellationToken = default)
    {
        var query = _db.JobPositions.AsNoTracking().Where(jp => jp.DepartmentId == departmentId);
        return GetPageAsync(query, pageNumber, pageSize, includeInactive, cancellationToken);
    }

    // Projection-only paging: no Include() (EF Core ignores it under Select) and no tracking.
    private static async Task<ApiResponseDTO<PaginatedResponseDTO<JobPositionResponseDTO>>> GetPageAsync(
        IQueryable<JobPosition> query,
        int pageNumber,
        int pageSize,
        bool includeInactive,
        CancellationToken cancellationToken)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        if (!includeInactive)
            query = query.Where(jp => jp.IsActive);

        var totalCount = await query.CountAsync(cancellationToken);

        var ordered = includeInactive
            ? query.OrderByDescending(jp => jp.IsActive).ThenBy(jp => jp.Name)
            : query.OrderBy(jp => jp.Name);

        var positions = await ordered
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .Select(ToResponseDto)
            .ToListAsync(cancellationToken);

        var paginatedResult = new PaginatedResponseDTO<JobPositionResponseDTO>
        {
            Items = positions,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize
        };

        return ApiResponseDTO<PaginatedResponseDTO<JobPositionResponseDTO>>.Success(paginatedResult);
    }

    public async Task<ApiResponseDTO<JobPositionResponseDTO>> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        // Department name and member count come from SQL; the Users collection is never materialized.
        var response = await _db.JobPositions
            .AsNoTracking()
            .Where(jp => jp.Id == id && jp.IsActive)
            .Select(ToResponseDto)
            .FirstOrDefaultAsync(cancellationToken);

        if (response is null)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position not found");

        return ApiResponseDTO<JobPositionResponseDTO>.Success(response);
    }

    public async Task<ApiResponseDTO<JobPositionResponseDTO>> CreateAsync(CreateJobPositionDTO dto)
    {
        // Check if department exists
        var departmentExists = await _db.Departments
            .AnyAsync(d => d.Id == dto.DepartmentId && d.IsActive);

        if (!departmentExists)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Department not found or is inactive");

        // Check if position with same name exists in the same department
        var exists = await _db.JobPositions
            .AnyAsync(jp => jp.DepartmentId == dto.DepartmentId 
                && jp.Name.ToLower() == dto.Name.ToLower() 
                && jp.IsActive);

        if (exists)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position with this name already exists in this department");

        var position = new JobPosition
        {
            Name = dto.Name,
            DepartmentId = dto.DepartmentId,
            IsActive = true,
            CreatedAt = DateTime.UtcNow
        };

        _db.JobPositions.Add(position);
        await _db.SaveChangesAsync();

        // Reload with department info
        await _db.Entry(position).Reference(p => p.Department).LoadAsync();

        var response = new JobPositionResponseDTO
        {
            Id = position.Id,
            Name = position.Name,
            DepartmentId = position.DepartmentId,
            DepartmentName = position.Department?.Name,
            IsActive = position.IsActive,
            CreatedAt = position.CreatedAt,
            UserCount = 0  
        };

        return ApiResponseDTO<JobPositionResponseDTO>.Success(response, "Job position created successfully");
    }

    public async Task<ApiResponseDTO<JobPositionResponseDTO>> UpdateAsync(Guid id, UpdateJobPositionDTO dto)
    {
        var position = await _db.JobPositions
            .Include(jp => jp.Department)
            .Include(jp => jp.Users)
            .FirstOrDefaultAsync(jp => jp.Id == id && jp.IsActive);

        if (position is null)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position not found");

        // Check if the new department exists
        var departmentExists = await _db.Departments
            .AnyAsync(d => d.Id == dto.DepartmentId && d.IsActive);

        if (!departmentExists)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Department not found or is inactive");

        // Check if new name conflicts
        var nameConflict = await _db.JobPositions
            .AnyAsync(jp => jp.Id != id 
                && jp.DepartmentId == dto.DepartmentId 
                && jp.Name.ToLower() == dto.Name.ToLower() 
                && jp.IsActive);

        if (nameConflict)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position with this name already exists in this department");

        position.Name = dto.Name;
        position.DepartmentId = dto.DepartmentId;
        position.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        // Reload the department info
        await _db.Entry(position).Reference(p => p.Department).LoadAsync();

        var response = new JobPositionResponseDTO
        {
            Id = position.Id,
            Name = position.Name,
            DepartmentId = position.DepartmentId,
            DepartmentName = position.Department?.Name,
            IsActive = position.IsActive,
            CreatedAt = position.CreatedAt,
            UserCount = position.Users.Count(u => u.IsActive && !u.IsDeactivated)
        };

        return ApiResponseDTO<JobPositionResponseDTO>.Success(response, "Job position updated successfully");
    }

    public async Task<ApiResponseDTO<bool>> DeleteAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var position = await _db.JobPositions
            .FirstOrDefaultAsync(jp => jp.Id == id, cancellationToken);

        if (position is null)
            return ApiResponseDTO<bool>.Failure("Job position not found");

        if (!position.IsActive)
            return ApiResponseDTO<bool>.Failure("Job position is already inactive");

        // SQL EXISTS: short-circuits on the first active holder instead of loading every user.
        var hasActiveUsers = await _db.Users
            .AnyAsync(u => u.JobPositionId == id && u.IsActive && !u.IsDeactivated, cancellationToken);
        if (hasActiveUsers)
            return ApiResponseDTO<bool>.Failure("Cannot delete job position with active users. Transfer users first.");

        // Soft delete
        position.IsActive = false;
        position.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync(cancellationToken);

        return ApiResponseDTO<bool>.Success(true, "Job position deactivated successfully");
    }

    public async Task<ApiResponseDTO<JobPositionResponseDTO>> ActivateAsync(Guid id, CancellationToken cancellationToken = default)
    {
        var position = await _db.JobPositions
            .FirstOrDefaultAsync(jp => jp.Id == id, cancellationToken);

        if (position is null)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position not found");

        if (position.IsActive)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Job position is already active");

        var parentDepartmentActive = await _db.Departments
            .AnyAsync(d => d.Id == position.DepartmentId && d.IsActive, cancellationToken);

        if (!parentDepartmentActive)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Cannot activate job position because its parent department is inactive. Activate the department first.");

        // A position created after this one was deactivated may now own the name in this department.
        var nameConflict = await _db.JobPositions
            .AnyAsync(jp => jp.Id != id
                && jp.DepartmentId == position.DepartmentId
                && jp.IsActive
                && jp.Name.ToLower() == position.Name.ToLower(), cancellationToken);

        if (nameConflict)
            return ApiResponseDTO<JobPositionResponseDTO>.Failure("Cannot activate job position because an active position with this name already exists in this department.");

        position.IsActive = true;
        position.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync(cancellationToken);

        var response = await _db.JobPositions
            .AsNoTracking()
            .Where(jp => jp.Id == id)
            .Select(ToResponseDto)
            .FirstAsync(cancellationToken);

        return ApiResponseDTO<JobPositionResponseDTO>.Success(response, "Job position reactivated successfully");
    }
}
