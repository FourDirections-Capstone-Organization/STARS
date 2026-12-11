using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.TaskManagement;

namespace Backend.Modules.OrganizationalStructure;

public class DepartmentService : IDepartmentService
{
    private readonly AppDbContext _db;
    private readonly IAuditLogService _auditLogService;

    public static readonly string[] ClientDepartments = new[]
    {
        "Coordinator & Customer Service Team",
        "Dispatch Team",
        "Forwarding Team"
    };

    // Shared SQL projection: active member / position counts are translated to COUNT subqueries.
    private static readonly Expression<Func<Department, DepartmentResponseDTO>> ToResponseDto = d => new DepartmentResponseDTO
    {
        Id = d.Id,
        Name = d.Name,
        Description = d.Description,
        IsActive = d.IsActive,
        CreatedAt = d.CreatedAt,
        UserCount = d.Users.Count(u => u.IsActive && !u.IsDeactivated),
        PositionCount = d.JobPositions.Count(jp => jp.IsActive)
    };

    public DepartmentService(AppDbContext db, IAuditLogService auditLogService)
    {
        _db = db;
        _auditLogService = auditLogService;
    }

    // SQL EXISTS role check: no User row is materialized or tracked.
    private Task<bool> IsManagerAsync(Guid userId, CancellationToken cancellationToken) =>
        _db.Users.AsNoTracking().AnyAsync(u => u.Id == userId && u.Role == UserRole.Manager, cancellationToken);

    public async Task<ApiResponseDTO<PaginatedResponseDTO<DepartmentResponseDTO>>> GetAllAsync(
        int pageNumber = 1,
        int pageSize = 10,
        bool includeInactive = false,
        CancellationToken cancellationToken = default)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        // Projection-only query: no Include() (EF Core ignores it under Select) and no tracking.
        var query = _db.Departments.AsNoTracking();
        if (!includeInactive)
            query = query.Where(d => d.IsActive);

        var totalCount = await query.CountAsync(cancellationToken);

        var ordered = includeInactive
            ? query.OrderByDescending(d => d.IsActive).ThenBy(d => d.Name)
            : query.OrderBy(d => d.Name);

        var departments = await ordered
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .Select(ToResponseDto)
            .ToListAsync(cancellationToken);

        var paginatedResult = new PaginatedResponseDTO<DepartmentResponseDTO>
        {
            Items = departments,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize
        };

        return ApiResponseDTO<PaginatedResponseDTO<DepartmentResponseDTO>>.Success(paginatedResult);
    }

    public async Task<ApiResponseDTO<DepartmentResponseDTO>> GetByIdAsync(Guid id, CancellationToken cancellationToken = default)
    {
        // Counts are computed in SQL; the Users / JobPositions collections are never materialized.
        var response = await _db.Departments
            .AsNoTracking()
            .Where(d => d.Id == id && d.IsActive)
            .Select(ToResponseDto)
            .FirstOrDefaultAsync(cancellationToken);

        if (response is null)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department not found");

        return ApiResponseDTO<DepartmentResponseDTO>.Success(response);
    }

    public async Task<ApiResponseDTO<DepartmentResponseDTO>> CreateAsync(CreateDepartmentDTO dto, Guid managerUserId)
    {
        var manager = await _db.Users.FindAsync(managerUserId);
        if (manager is null || manager.Role != UserRole.Manager)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Only Managers are allowed to create department groupings");

        var exists = await _db.Departments
            .AnyAsync(d => d.Name.ToLower() == dto.Name.ToLower() && d.IsActive);

        if (exists)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department with this name already exists");

        var department = new Department
        {
            Name = dto.Name,
            Description = dto.Description,
            IsActive = true,
            CreatedAt = DateTime.UtcNow
        };

        _db.Departments.Add(department);
        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            managerUserId,
            AuditActionType.Create,
            "Department",
            department.Id,
            null,
            $"Department '{department.Name}' created by Manager",
            "Department Management");

        var response = new DepartmentResponseDTO
        {
            Id = department.Id,
            Name = department.Name,
            Description = department.Description,
            IsActive = department.IsActive,
            CreatedAt = department.CreatedAt,
            UserCount = 0,
            PositionCount = 0
        };

        return ApiResponseDTO<DepartmentResponseDTO>.Success(response, "Department created successfully");
    }

    public async Task<ApiResponseDTO<DepartmentResponseDTO>> UpdateAsync(Guid id, UpdateDepartmentDTO dto, Guid managerUserId)
    {
        var manager = await _db.Users.FindAsync(managerUserId);
        if (manager is null || manager.Role != UserRole.Manager)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Only Managers are allowed to modify department groupings");

        var department = await _db.Departments
            .Include(d => d.Users)
            .Include(d => d.JobPositions)
            .FirstOrDefaultAsync(d => d.Id == id && d.IsActive);

        if (department is null)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department not found");

        var nameConflict = await _db.Departments
            .AnyAsync(d => d.Id != id && d.Name.ToLower() == dto.Name.ToLower() && d.IsActive);

        if (nameConflict)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department with this name already exists.");

        var oldName = department.Name;
        department.Name = dto.Name;
        department.Description = dto.Description;
        department.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            managerUserId,
            AuditActionType.Update,
            "Department",
            department.Id,
            null,
            $"Department '{oldName}' updated to '{department.Name}' by Manager",
            "Department Management");

        var response = new DepartmentResponseDTO
        {
            Id = department.Id,
            Name = department.Name,
            Description = department.Description,
            IsActive = department.IsActive,
            CreatedAt = department.CreatedAt,
            UserCount = department.Users.Count(u => u.IsActive && !u.IsDeactivated),
            PositionCount = department.JobPositions.Count(jp => jp.IsActive)
        };

        return ApiResponseDTO<DepartmentResponseDTO>.Success(response, "Department updated successfully");
    }

    public async Task<ApiResponseDTO<bool>> DeleteAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default)
    {
        if (!await IsManagerAsync(managerUserId, cancellationToken))
            return ApiResponseDTO<bool>.Failure("Only Managers are allowed to modify department groupings");

        var department = await _db.Departments
            .FirstOrDefaultAsync(d => d.Id == id, cancellationToken);

        if (department is null)
            return ApiResponseDTO<bool>.Failure("Department not found");

        if (!department.IsActive)
            return ApiResponseDTO<bool>.Failure("Department is already inactive");

        // SQL EXISTS: short-circuits on the first active member instead of loading every user.
        var hasActiveUsers = await _db.Users
            .AnyAsync(u => u.DepartmentId == id && u.IsActive && !u.IsDeactivated, cancellationToken);
        if (hasActiveUsers)
            return ApiResponseDTO<bool>.Failure("Cannot deactivate department with active users. Assign or transfer users first.");

        department.IsActive = false;
        department.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync(cancellationToken);

        await _auditLogService.LogAsync(
            managerUserId,
            AuditActionType.Delete,
            "Department",
            department.Id,
            null,
            $"Department '{department.Name}' deactivated by Manager",
            "Department Management");

        return ApiResponseDTO<bool>.Success(true, "Department deactivated successfully");
    }

    public async Task<ApiResponseDTO<DepartmentResponseDTO>> ActivateAsync(Guid id, Guid managerUserId, CancellationToken cancellationToken = default)
    {
        if (!await IsManagerAsync(managerUserId, cancellationToken))
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Only Managers are allowed to modify department groupings");

        var department = await _db.Departments
            .FirstOrDefaultAsync(d => d.Id == id, cancellationToken);

        if (department is null)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department not found");

        if (department.IsActive)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Department is already active");

        // A department created after this one was deactivated may now own the name.
        var nameConflict = await _db.Departments
            .AnyAsync(d => d.Id != id && d.IsActive && d.Name.ToLower() == department.Name.ToLower(), cancellationToken);

        if (nameConflict)
            return ApiResponseDTO<DepartmentResponseDTO>.Failure("Cannot activate department because an active department with this name already exists.");

        department.IsActive = true;
        department.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync(cancellationToken);

        await _auditLogService.LogAsync(
            managerUserId,
            AuditActionType.Update,
            "Department",
            department.Id,
            null,
            $"Department '{department.Name}' reactivated by Manager",
            "Department Management");

        var response = await _db.Departments
            .AsNoTracking()
            .Where(d => d.Id == id)
            .Select(ToResponseDto)
            .FirstAsync(cancellationToken);

        return ApiResponseDTO<DepartmentResponseDTO>.Success(response, "Department reactivated successfully");
    }

    public async Task<ApiResponseDTO<DepartmentRosterDTO>> AssignEmployeeDepartmentAsync(AssignDepartmentDTO dto, Guid managerUserId)
    {
        var manager = await _db.Users.FindAsync(managerUserId);
        if (manager is null || manager.Role != UserRole.Manager)
            return ApiResponseDTO<DepartmentRosterDTO>.Failure("Only Managers are allowed to assign employees to departments");

        var employee = await _db.Users
            .Include(u => u.Department)
            .Include(u => u.JobPosition)
            .FirstOrDefaultAsync(u => u.Id == dto.EmployeeId);

        if (employee is null)
            return ApiResponseDTO<DepartmentRosterDTO>.Failure("Employee account not found in database");

        if (employee.IsDeactivated || !employee.IsActive)
            return ApiResponseDTO<DepartmentRosterDTO>.Failure("Cannot assign a deactivated employee account");

        var department = await _db.Departments
            .FirstOrDefaultAsync(d => d.Id == dto.DepartmentId && d.IsActive);

        if (department is null)
            return ApiResponseDTO<DepartmentRosterDTO>.Failure("Selected department not found or is inactive.");

        var oldDeptName = employee.Department?.Name ?? "Unassigned";

        employee.DepartmentId = department.Id;

        if (dto.JobPositionId.HasValue)
        {
            var jobPos = await _db.JobPositions
                .FirstOrDefaultAsync(jp => jp.Id == dto.JobPositionId.Value && jp.IsActive && jp.DepartmentId == department.Id);

            if (jobPos is not null)
            {
                employee.JobPositionId = jobPos.Id;
            }
        }
        else if (employee.JobPosition != null && employee.JobPosition.DepartmentId != department.Id)
        {
            employee.JobPositionId = null;
        }

        employee.UpdatedAt = DateTime.UtcNow;
        await _db.SaveChangesAsync();

        var empFullName = $"{employee.FirstName} {employee.LastName}".Trim();

        await _auditLogService.LogAsync(
            managerUserId,
            AuditActionType.Update,
            "DepartmentAssignment",
            employee.Id,
            null,
            $"Employee {empFullName} (#{employee.EmployeeNumber}) assigned to department: '{department.Name}' (Previous: '{oldDeptName}'). Position updated.",
            "Department Management");

        var roster = await GetDepartmentRosterAsync(department.Id);
        return ApiResponseDTO<DepartmentRosterDTO>.Success(roster.Data!, $"Employee {empFullName} successfully assigned to {department.Name}");
    }

    public async Task<ApiResponseDTO<DepartmentRosterDTO>> GetDepartmentRosterAsync(Guid departmentId)
    {
        var dept = await _db.Departments
            .Include(d => d.Users.Where(u => u.IsActive && !u.IsDeactivated))
                .ThenInclude(u => u.JobPosition)
            .FirstOrDefaultAsync(d => d.Id == departmentId && d.IsActive);

        if (dept is null)
            return ApiResponseDTO<DepartmentRosterDTO>.Failure("Department not found");

        var members = dept.Users
            .Where(u => u.IsActive && !u.IsDeactivated)
            .OrderBy(u => u.Role)
            .ThenBy(u => u.LastName)
            .Select(u => new DepartmentMemberDTO
            {
                Id = u.Id,
                EmployeeNumber = u.EmployeeNumber,
                FullName = $"{u.FirstName} {u.LastName}".Trim(),
                Email = u.Email,
                Role = u.Role.ToString(),
                JobPositionId = u.JobPositionId?.ToString(),
                JobPositionName = u.JobPosition?.Name ?? "—",
                IsActive = u.IsActive && !u.IsDeactivated
            })
            .ToList();

        var roster = new DepartmentRosterDTO
        {
            DepartmentId = dept.Id,
            DepartmentName = dept.Name,
            Description = dept.Description,
            UserCount = members.Count,
            Members = members
        };

        return ApiResponseDTO<DepartmentRosterDTO>.Success(roster);
    }

    public async Task<ApiResponseDTO<List<DepartmentRosterDTO>>> GetAllDepartmentRostersAsync()
    {
        var departments = await _db.Departments
            .Where(d => d.IsActive)
            .Include(d => d.Users.Where(u => u.IsActive && !u.IsDeactivated))
                .ThenInclude(u => u.JobPosition)
            .OrderBy(d => d.Name)
            .ToListAsync();

        var list = new List<DepartmentRosterDTO>();

        foreach (var dept in departments)
        {
            var members = dept.Users
                .Where(u => u.IsActive && !u.IsDeactivated)
                .OrderBy(u => u.Role)
                .ThenBy(u => u.LastName)
                .Select(u => new DepartmentMemberDTO
                {
                    Id = u.Id,
                    EmployeeNumber = u.EmployeeNumber,
                    FullName = $"{u.FirstName} {u.LastName}".Trim(),
                    Email = u.Email,
                    Role = u.Role.ToString(),
                    JobPositionId = u.JobPositionId?.ToString(),
                    JobPositionName = u.JobPosition?.Name ?? "—",
                    IsActive = u.IsActive && !u.IsDeactivated
                })
                .ToList();

            list.Add(new DepartmentRosterDTO
            {
                DepartmentId = dept.Id,
                DepartmentName = dept.Name,
                Description = dept.Description,
                UserCount = members.Count,
                Members = members
            });
        }

        return ApiResponseDTO<List<DepartmentRosterDTO>>.Success(list);
    }

    private const string CoordinatorDepartmentName = "Coordinator & Customer Service Team";
    private const string DispatchDepartmentName = "Dispatch Team";
    private const string ForwardingDepartmentName = "Forwarding Team";
    private const string CoordinatingDepartmentName = "Coordinating Department";
    private const string EncodingDepartmentName = "Encoding Department";

    private static readonly (string Name, string Description)[] DefaultDepartments =
    {
        (CoordinatingDepartmentName, "Handles coordination, operations management, and workflow oversight"),
        (EncodingDepartmentName, "Handles data encoding and operational record processing"),
        (CoordinatorDepartmentName, "Handles customer coordination, operations scheduling, and client service operations"),
        (DispatchDepartmentName, "Manages task dispatching, logistics execution, and fleet tracking"),
        (ForwardingDepartmentName, "Handles forwarding, cargo transit, deliveries, and data encoding")
    };

    private static readonly (string Name, string DepartmentName)[] DefaultPositions =
    {
        ("Manager", CoordinatingDepartmentName),
        ("Coordinator", CoordinatingDepartmentName),
        ("Encoder", EncodingDepartmentName),

        ("Operational Manager", CoordinatorDepartmentName),
        ("Customer Service Lead", CoordinatorDepartmentName),

        ("Operational Admin", DispatchDepartmentName),
        ("Dispatcher Specialist", DispatchDepartmentName),
        ("Operational Team", DispatchDepartmentName),

        ("Operational Admin", ForwardingDepartmentName),
        ("Forwarding Specialist", ForwardingDepartmentName),
        ("Courier / Driver", ForwardingDepartmentName),
        ("Encoder", ForwardingDepartmentName)
    };

    /// <summary>
    /// Picks the row for a default department name among rows that may differ in casing or
    /// be duplicated: an active row first, then the one spelled exactly like the default.
    /// </summary>
    private static T? PickByName<T>(IEnumerable<T> rows, string name, Func<T, string> nameOf, Func<T, bool> isActive) =>
        rows.Where(r => string.Equals(nameOf(r), name, StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(isActive)
            .ThenByDescending(r => nameOf(r) == name)
            .FirstOrDefault();

    /// <summary>
    /// Runs on every startup. Idempotent and non-destructive: it only inserts default departments
    /// that do not exist yet and gives unassigned active employees a department. It never changes
    /// the IsActive state of an existing department and never moves employees or positions out of
    /// an active department, so Manager activations, deactivations and custom departments survive
    /// restarts. When everything is already seeded it reads twice and writes nothing.
    /// </summary>
    public async System.Threading.Tasks.Task SeedDefaultDepartmentsAsync()
    {
        var allDepts = await _db.Departments.ToListAsync();
        var hasChanges = false;

        foreach (var (name, description) in DefaultDepartments)
        {
            var existing = PickByName(allDepts, name, d => d.Name, d => d.IsActive);
            if (existing is null)
            {
                var created = new Department
                {
                    Name = name,
                    Description = description,
                    IsActive = true,
                    CreatedAt = DateTime.UtcNow
                };
                _db.Departments.Add(created);
                allDepts.Add(created);
                hasChanges = true;
            }
            else if (string.IsNullOrEmpty(existing.Description))
            {
                existing.Description = description;
                hasChanges = true;
            }
        }

        // Unassigned active employees go to an active default department matching their role.
        var activeDepts = allDepts.Where(d => d.IsActive).ToList();
        var coordDept = PickByName(activeDepts, CoordinatorDepartmentName, d => d.Name, _ => true);
        var dispatchDept = PickByName(activeDepts, DispatchDepartmentName, d => d.Name, _ => true);
        var forwardingDept = PickByName(activeDepts, ForwardingDepartmentName, d => d.Name, _ => true);
        var fallbackDept = coordDept ?? dispatchDept ?? forwardingDept;

        if (fallbackDept is not null)
        {
            var activeDeptIds = activeDepts.Select(d => d.Id).ToList();
            var orphanedUsers = await _db.Users
                .Where(u => u.IsActive && !u.IsDeactivated
                    && (u.DepartmentId == null || !activeDeptIds.Contains(u.DepartmentId.Value)))
                .ToListAsync();

            foreach (var user in orphanedUsers)
            {
                var target = user.Role switch
                {
                    UserRole.Manager or UserRole.Coordinator => coordDept,
                    UserRole.Dispatcher => dispatchDept,
                    _ => forwardingDept
                } ?? fallbackDept;

                user.DepartmentId = target.Id;
                user.UpdatedAt = DateTime.UtcNow;
                hasChanges = true;
            }
        }

        if (hasChanges)
            await _db.SaveChangesAsync();
    }

    /// <summary>
    /// Runs on every startup. Inserts the default job positions missing from the active default
    /// departments in two reads and at most one write. A default position that exists in any
    /// state (including one a Manager deactivated) is left alone.
    /// </summary>
    public async System.Threading.Tasks.Task SeedDefaultPositionsAsync()
    {
        var defaultNamesLower = DefaultDepartments.Select(d => d.Name.ToLower()).ToList();
        var departments = await _db.Departments
            .AsNoTracking()
            .Where(d => d.IsActive && defaultNamesLower.Contains(d.Name.ToLower()))
            .Select(d => new { d.Id, d.Name })
            .ToListAsync();

        if (departments.Count == 0)
            return;

        var departmentIds = departments.Select(d => d.Id).ToList();

        // Rename legacy "Encoding" job position in Encoding Department to "Encoder" (idempotent).
        var encodingDept = PickByName(departments, EncodingDepartmentName, d => d.Name, _ => true);
        var renamedLegacyPosition = false;
        if (encodingDept is not null)
        {
            var legacyEncodingPositions = await _db.JobPositions
                .Where(jp => jp.DepartmentId == encodingDept.Id && jp.Name.ToLower() == "encoding")
                .ToListAsync();

            if (legacyEncodingPositions.Count > 0)
            {
                var hasEncoderAlready = await _db.JobPositions
                    .AsNoTracking()
                    .AnyAsync(jp => jp.DepartmentId == encodingDept.Id && jp.Name.ToLower() == "encoder");

                if (!hasEncoderAlready)
                {
                    legacyEncodingPositions[0].Name = "Encoder";
                    renamedLegacyPosition = true;
                }
            }
        }

        var existingPairs = await _db.JobPositions
            .AsNoTracking()
            .Where(jp => departmentIds.Contains(jp.DepartmentId))
            .Select(jp => new { jp.DepartmentId, jp.Name })
            .ToListAsync();

        var existing = new HashSet<(Guid DepartmentId, string Name)>(
            existingPairs.Select(p => (p.DepartmentId, p.Name.ToLowerInvariant())));
        if (renamedLegacyPosition && encodingDept is not null)
            existing.Add((encodingDept.Id, "encoder"));

        var toAdd = new List<JobPosition>();
        foreach (var (name, departmentName) in DefaultPositions)
        {
            var dept = PickByName(departments, departmentName, d => d.Name, _ => true);
            if (dept is null || !existing.Add((dept.Id, name.ToLowerInvariant())))
                continue;

            toAdd.Add(new JobPosition
            {
                Name = name,
                DepartmentId = dept.Id,
                IsActive = true,
                CreatedAt = DateTime.UtcNow
            });
        }

        if (toAdd.Count > 0 || renamedLegacyPosition)
        {
            if (toAdd.Count > 0)
                _db.JobPositions.AddRange(toAdd);
            await _db.SaveChangesAsync();
        }
    }

    /// <summary>
    /// Ensures Encoding Department (Encoder position) and Coordinating Department (Coordinator position)
    /// are active, moves all Encoder/Dispatcher/Courier accounts under Encoding Department as Encoder,
    /// and ensures all Coordinator accounts are under Coordinating Department with the Coordinator position.
    /// Idempotent.
    /// </summary>
    public async System.Threading.Tasks.Task AssignEncodersToEncodingDepartmentAsync()
    {
        var targetDeptNamesLower = new[]
        {
            EncodingDepartmentName.ToLower(),
            CoordinatingDepartmentName.ToLower()
        };

        var matchingDepts = await _db.Departments
            .Where(d => targetDeptNamesLower.Contains(d.Name.ToLower()))
            .ToListAsync();

        var encodingDept = PickByName(matchingDepts, EncodingDepartmentName, d => d.Name, d => d.IsActive);
        var coordinatingDept = PickByName(matchingDepts, CoordinatingDepartmentName, d => d.Name, d => d.IsActive);

        var hasStructureChanges = false;
        JobPosition? encoderPos = null;
        JobPosition? coordinatorPos = null;

        if (encodingDept is not null)
        {
            if (!encodingDept.IsActive)
            {
                encodingDept.IsActive = true;
                hasStructureChanges = true;
            }

            var encodingDeptPositions = await _db.JobPositions
                .Where(jp => jp.DepartmentId == encodingDept.Id
                    && (jp.Name.ToLower() == "encoder" || jp.Name.ToLower() == "encoding"))
                .ToListAsync();

            encoderPos = PickByName(encodingDeptPositions, "Encoder", p => p.Name, p => p.IsActive)
                ?? PickByName(encodingDeptPositions, "Encoding", p => p.Name, p => p.IsActive);

            if (encoderPos is null)
            {
                encoderPos = new JobPosition
                {
                    Name = "Encoder",
                    DepartmentId = encodingDept.Id,
                    IsActive = true,
                    CreatedAt = DateTime.UtcNow
                };
                _db.JobPositions.Add(encoderPos);
                hasStructureChanges = true;
            }
            else
            {
                if (!string.Equals(encoderPos.Name, "Encoder", StringComparison.Ordinal))
                {
                    encoderPos.Name = "Encoder";
                    hasStructureChanges = true;
                }
                if (!encoderPos.IsActive)
                {
                    encoderPos.IsActive = true;
                    hasStructureChanges = true;
                }
            }
        }

        if (coordinatingDept is not null)
        {
            if (!coordinatingDept.IsActive)
            {
                coordinatingDept.IsActive = true;
                hasStructureChanges = true;
            }

            var coordDeptPositions = await _db.JobPositions
                .Where(jp => jp.DepartmentId == coordinatingDept.Id
                    && jp.Name.ToLower() == "coordinator")
                .ToListAsync();

            coordinatorPos = PickByName(coordDeptPositions, "Coordinator", p => p.Name, p => p.IsActive);
            if (coordinatorPos is null)
            {
                coordinatorPos = new JobPosition
                {
                    Name = "Coordinator",
                    DepartmentId = coordinatingDept.Id,
                    IsActive = true,
                    CreatedAt = DateTime.UtcNow
                };
                _db.JobPositions.Add(coordinatorPos);
                hasStructureChanges = true;
            }
            else if (!coordinatorPos.IsActive)
            {
                coordinatorPos.IsActive = true;
                hasStructureChanges = true;
            }
        }

        if (hasStructureChanges)
        {
            await _db.SaveChangesAsync();
        }

        var now = DateTime.UtcNow;
        var updatedUsers = 0;

        if (encodingDept is not null && encoderPos is not null)
        {
            var toEncodeUsers = await _db.Users
                .Where(u => (u.Role == UserRole.Encoder || u.Role == UserRole.Dispatcher || u.Role == UserRole.Courier)
                    && (u.Role != UserRole.Encoder || u.DepartmentId != encodingDept.Id || u.JobPositionId != encoderPos.Id))
                .ToListAsync();

            foreach (var user in toEncodeUsers)
            {
                user.Role = UserRole.Encoder;
                user.DepartmentId = encodingDept.Id;
                user.JobPositionId = encoderPos.Id;
                user.UpdatedAt = now;
                updatedUsers++;
            }
        }

        if (coordinatingDept is not null && coordinatorPos is not null)
        {
            var toCoordUsers = await _db.Users
                .Where(u => u.Role == UserRole.Coordinator
                    && (u.DepartmentId != coordinatingDept.Id || u.JobPositionId != coordinatorPos.Id))
                .ToListAsync();

            foreach (var user in toCoordUsers)
            {
                user.DepartmentId = coordinatingDept.Id;
                user.JobPositionId = coordinatorPos.Id;
                user.UpdatedAt = now;
                updatedUsers++;
            }
        }

        if (updatedUsers > 0)
        {
            await _db.SaveChangesAsync();
            Console.WriteLine($"[STARTUP] Aligned {updatedUsers} account(s) to Encoding/Coordinating Departments.");
        }
    }
}
