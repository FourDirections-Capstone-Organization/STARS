using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Task = System.Threading.Tasks.Task;

namespace Backend.Modules.TaskManagement;

public class AuditLogService : IAuditLogService
{
    private readonly AppDbContext _db;
    private readonly ILogger<AuditLogService> _logger;
    private static readonly System.Text.RegularExpressions.Regex GuidRegex =
        new(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}",
            System.Text.RegularExpressions.RegexOptions.Compiled);

    public AuditLogService(AppDbContext db, ILogger<AuditLogService> logger)
    {
        _db = db;
        _logger = logger;
    }

    public void StageLog(
        Guid? userId,
        AuditActionType actionType,
        string targetEntity,
        Guid? targetEntityId,
        string? ipAddress,
        string description,
        string module,
        string? oldValue = null,
        string? newValue = null)
    {
        var safeDesc = string.IsNullOrEmpty(description) ? string.Empty : (description.Length > 500 ? description[..497] + "..." : description);
        var safeEntity = string.IsNullOrEmpty(targetEntity) ? "Unknown" : (targetEntity.Length > 100 ? targetEntity[..100] : targetEntity);
        var safeModule = string.IsNullOrEmpty(module) ? "General" : (module.Length > 100 ? module[..100] : module);
        var safeIp = string.IsNullOrEmpty(ipAddress) ? null : (ipAddress.Length > 50 ? ipAddress[..50] : ipAddress);

        var entry = new AuditLog
        {
            UserId = userId,
            ActionType = actionType,
            TargetEntity = safeEntity,
            TargetEntityId = targetEntityId,
            IpAddress = safeIp,
            Description = safeDesc,
            Module = safeModule,
            OldValue = oldValue,
            NewValue = newValue,
            Timestamp = DateTime.UtcNow
        };

        _db.AuditLogs.Add(entry);
    }

    public async Task LogAsync(
        Guid? userId,
        AuditActionType actionType,
        string targetEntity,
        Guid? targetEntityId,
        string? ipAddress,
        string description,
        string module,
        string? oldValue = null,
        string? newValue = null)
    {
        try
        {
            StageLog(userId, actionType, targetEntity, targetEntityId, ipAddress, description, module, oldValue, newValue);
            await _db.SaveChangesAsync();
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to write audit log entry. Action: {Action}, Entity: {Entity}, User: {User}",
                actionType, targetEntity, userId);

            throw new InvalidOperationException(
                "Audit log write failed — action blocked until logging succeeds.", ex);
        }
    }

    public async Task<ApiResponseDTO<PaginatedResponseDTO<AuditLogResponseDTO>>> GetAllAsync(int pageNumber = 1, int pageSize = 10, AuditLogFilterDTO? filters = null)
    {
        pageNumber = Math.Max(1, pageNumber);
        pageSize = Math.Clamp(pageSize, 1, 100);

        var query = _db.AuditLogs
            .AsNoTracking()
            .Include(a => a.User)
            .AsQueryable();

        if (filters != null)
        {
            if (filters.DateRangeStart.HasValue)
                query = query.Where(a => a.Timestamp >= DateTime.SpecifyKind(filters.DateRangeStart.Value, DateTimeKind.Utc));

            if (filters.DateRangeEnd.HasValue)
                query = query.Where(a => a.Timestamp <= DateTime.SpecifyKind(filters.DateRangeEnd.Value, DateTimeKind.Utc).Date.AddDays(1));

            if (filters.UserId.HasValue)
                query = query.Where(a => a.UserId == filters.UserId.Value);

            if (filters.ActionType.HasValue)
                query = query.Where(a => a.ActionType == filters.ActionType.Value);

            if (!string.IsNullOrWhiteSpace(filters.Module))
                query = query.Where(a => a.Module == filters.Module);

            if (!string.IsNullOrWhiteSpace(filters.TargetEntity))
                query = query.Where(a => a.TargetEntity == filters.TargetEntity);
        }

        var totalCount = await query.CountAsync();

        var entries = await query
            .OrderByDescending(a => a.Timestamp)
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync();

        var referencedGuids = entries
            .Where(e => !string.IsNullOrEmpty(e.Description) && e.Description.Contains("user ", StringComparison.OrdinalIgnoreCase))
            .SelectMany(e => GuidRegex.Matches(e.Description!).Select(m => Guid.TryParse(m.Value, out var g) ? g : Guid.Empty))
            .Where(g => g != Guid.Empty)
            .Distinct()
            .ToList();

        Dictionary<Guid, string> userMap = new();
        if (referencedGuids.Count > 0)
        {
            userMap = await _db.Users
                .AsNoTracking()
                .Where(u => referencedGuids.Contains(u.Id))
                .ToDictionaryAsync(u => u.Id, u => $"{u.FirstName} {u.LastName}".Trim());
        }

        var response = entries.Select(e => MapToResponseDTO(e, userMap)).ToList();

        var paginatedResult = new PaginatedResponseDTO<AuditLogResponseDTO>
        {
            Items = response,
            TotalCount = totalCount,
            PageNumber = pageNumber,
            PageSize = pageSize
        };

        return ApiResponseDTO<PaginatedResponseDTO<AuditLogResponseDTO>>.Success(paginatedResult);
    }

    public async Task<ApiResponseDTO<AuditLogResponseDTO>> GetByIdAsync(Guid id)
    {
        var entry = await _db.AuditLogs
            .Include(a => a.User)
            .FirstOrDefaultAsync(a => a.Id == id);

        if (entry is null)
            return ApiResponseDTO<AuditLogResponseDTO>.Failure("Audit log entry not found.");

        Dictionary<Guid, string> userMap = new();
        if (!string.IsNullOrEmpty(entry.Description) && entry.Description.Contains("user ", StringComparison.OrdinalIgnoreCase))
        {
            var guidRegex = new System.Text.RegularExpressions.Regex(@"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");
            var guids = guidRegex.Matches(entry.Description)
                .Select(m => Guid.TryParse(m.Value, out var g) ? g : Guid.Empty)
                .Where(g => g != Guid.Empty)
                .Distinct()
                .ToList();

            if (guids.Count > 0)
            {
                userMap = await _db.Users
                    .Where(u => guids.Contains(u.Id))
                    .ToDictionaryAsync(u => u.Id, u => $"{u.FirstName} {u.LastName}".Trim());
            }
        }

        return ApiResponseDTO<AuditLogResponseDTO>.Success(MapToResponseDTO(entry, userMap));
    }

    public async Task LogAccessAsync(Guid userId, string? ipAddress)
    {
        var user = await _db.Users.FindAsync(userId);
        var userName = user is not null
            ? $"{user.FirstName} {user.LastName}".Trim()
            : "Unknown";
        var role = user?.Role.ToString() ?? "Unknown";

        await LogAsync(
            userId,
            AuditActionType.Read,
            "AuditLog",
            null,
            ipAddress,
            $"{role} {userName} accessed audit log",
            "AuditLog");
    }

    public async Task LogAccessDeniedAsync(Guid? userId, string? ipAddress, string targetEntity)
    {
        string actorName;
        if (userId.HasValue)
        {
            var user = await _db.Users.FindAsync(userId.Value);
            actorName = user is not null
                ? $"{user.FirstName} {user.LastName}".Trim()
                : "Unknown";
        }
        else
        {
            actorName = "Anonymous";
        }

        await LogAsync(
            userId,
            AuditActionType.AccessDenied,
            targetEntity,
            null,
            ipAddress,
            $"Unauthorized access attempt to {targetEntity} by {actorName}",
            "AuditLog");
    }

    public async Task LogBlockedModificationAsync(
        Guid? userId,
        string? ipAddress,
        string attemptedAction,
        Guid? targetEntityId)
    {
        string actorName;
        if (userId.HasValue)
        {
            var user = await _db.Users.FindAsync(userId.Value);
            actorName = user is not null
                ? $"{user.FirstName} {user.LastName}".Trim()
                : "Unknown";
        }
        else
        {
            actorName = "Anonymous";
        }

        await LogAsync(
            userId,
            AuditActionType.BlockedAction,
            "AuditLog",
            targetEntityId,
            ipAddress,
            $"Blocked attempt by {actorName} to {attemptedAction} audit log entry",
            "AuditLog");
    }

    private AuditLogResponseDTO MapToResponseDTO(AuditLog entry, Dictionary<Guid, string>? userMap = null)
    {
        var description = entry.Description;
        if (!string.IsNullOrEmpty(description))
        {
            if (entry.User != null && entry.UserId.HasValue)
            {
                var actorName = $"{entry.User.FirstName} {entry.User.LastName}".Trim();
                if (!string.IsNullOrEmpty(actorName))
                {
                    description = System.Text.RegularExpressions.Regex.Replace(
                        description,
                        $@"user\s+{System.Text.RegularExpressions.Regex.Escape(entry.UserId.Value.ToString())}",
                        actorName,
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                }
            }

            if (userMap != null)
            {
                foreach (var (userId, name) in userMap)
                {
                    if (!string.IsNullOrEmpty(name))
                    {
                        description = System.Text.RegularExpressions.Regex.Replace(
                            description,
                            $@"user\s+{System.Text.RegularExpressions.Regex.Escape(userId.ToString())}",
                            name,
                            System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                    }
                }
            }
        }
        else
        {
            var actor = entry.User is not null
                ? $"{entry.User.FirstName} {entry.User.LastName}".Trim()
                : "System";
            var entity = !string.IsNullOrWhiteSpace(entry.TargetEntity) ? entry.TargetEntity : "record";
            var idSnippet = entry.TargetEntityId.HasValue ? $" (#{entry.TargetEntityId.Value.ToString().Substring(0, Math.Min(8, entry.TargetEntityId.Value.ToString().Length))})" : "";

            description = entry.ActionType switch
            {
                AuditActionType.Create => $"{actor} created new {entity.ToLowerInvariant()}{idSnippet}",
                AuditActionType.Update => $"{actor} updated {entity.ToLowerInvariant()}{idSnippet}",
                AuditActionType.Delete => $"{actor} deleted {entity.ToLowerInvariant()}{idSnippet}",
                AuditActionType.StatusChange => !string.IsNullOrWhiteSpace(entry.NewValue)
                    ? $"{actor} changed {entity.ToLowerInvariant()} status to \"{entry.NewValue}\""
                    : $"{actor} changed {entity.ToLowerInvariant()} status",
                AuditActionType.Login => $"{actor} logged into the system",
                AuditActionType.Logout => $"{actor} logged out",
                AuditActionType.Upload => $"{actor} uploaded attachment for {entity.ToLowerInvariant()}{idSnippet}",
                AuditActionType.Export => $"{actor} exported {entity.ToLowerInvariant()} report data",
                AuditActionType.AccessDenied => $"Unauthorized access attempt to {entity}",
                AuditActionType.BlockedAction => $"Blocked action attempt on {entity}",
                AuditActionType.DuplicateOverride => $"{actor} confirmed duplicate task override",
                _ => $"{actor} performed {entry.ActionType} on {entity.ToLowerInvariant()}{idSnippet}"
            };
        }

        return new AuditLogResponseDTO
        {
            Id = entry.Id,
            UserId = entry.UserId,
            ActorName = entry.User is not null
                ? $"{entry.User.FirstName} {entry.User.LastName}".Trim()
                : null,
            ActorRole = entry.User?.Role.ToString(),
            ActionType = entry.ActionType.ToString(),
            Timestamp = entry.Timestamp,
            TargetEntity = entry.TargetEntity,
            TargetEntityId = entry.TargetEntityId,
            IpAddress = entry.IpAddress,
            OldValue = entry.OldValue,
            NewValue = entry.NewValue,
            Description = description,
            Module = entry.Module
        };
    }
}
