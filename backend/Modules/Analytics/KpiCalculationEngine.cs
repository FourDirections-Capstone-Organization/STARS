using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using BackendTask = Backend.Models.Task;

namespace Backend.Modules.Analytics;

public class KpiCalculationEngine : IKpiCalculationEngine
{
    private readonly AppDbContext _db;
    private readonly ILogger<KpiCalculationEngine> _logger;
    private readonly ISafeFormulaParser _formulaParser;
    private readonly IKpiVariableRegistry _variableRegistry;
    private readonly IMemoryCache? _cache;

    public KpiCalculationEngine(
        AppDbContext db,
        ILogger<KpiCalculationEngine> logger,
        ISafeFormulaParser? formulaParser = null,
        IKpiVariableRegistry? variableRegistry = null,
        IMemoryCache? cache = null)
    {
        _cache = cache;
        _db = db;
        _logger = logger;
        _formulaParser = formulaParser ?? new SafeFormulaParser();
        _variableRegistry = variableRegistry ?? new KpiVariableRegistry();
    }

    #region Single Employee Evaluation

    public async System.Threading.Tasks.Task<EmployeeKpiEvaluationResultDTO> CalculateEmployeeKpiAsync(
        Guid employeeId,
        DateTime startDate,
        DateTime endDate,
        Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedStart, normalizedEnd) = NormalizeDateRange(startDate, endDate);

        var user = await _db.Users
            .AsNoTracking()
            .Include(u => u.Department)
            .Include(u => u.JobPosition)
            .FirstOrDefaultAsync(u => u.Id == employeeId, cancellationToken);

        if (user == null)
        {
            throw new KeyNotFoundException($"Employee with ID '{employeeId}' was not found.");
        }

        // Resolve prospective KPI configuration
        var configuration = await ResolveConfigurationAsync(user, normalizedStart, normalizedEnd, configurationId, cancellationToken);

        // Fetch employee's assigned tasks relevant to the timeframe using a lean projection (no Cartesian Attachments join)
        var projectedTasks = await _db.Tasks
            .AsNoTracking()
            .Where(t => t.Assignments.Any(a => a.AssignedUserId == employeeId))
            .Where(t => (t.CreatedAt >= normalizedStart && t.CreatedAt <= normalizedEnd)
                     || ((t.UpdatedAt ?? t.CreatedAt) >= normalizedStart && (t.UpdatedAt ?? t.CreatedAt) <= normalizedEnd)
                     || t.Assignments.Any(a => a.AssignedUserId == employeeId && a.AssignedAt >= normalizedStart && a.AssignedAt <= normalizedEnd))
            .Select(t => new ProjectedKpiTask
            {
                Id = t.Id,
                Status = t.Status,
                CreatedAt = t.CreatedAt,
                UpdatedAt = t.UpdatedAt,
                Deadline = t.Deadline,
                RevisedDeadline = t.RevisedDeadline,
                PushBackComment = t.PushBackComment,
                CancellationReason = t.CancellationReason,
                HasAttachments = t.Attachments.Any(),
                Assignments = t.Assignments
                    .Where(a => a.AssignedUserId == employeeId)
                    .Select(a => new ProjectedKpiAssignment
                    {
                        AssignedUserId = a.AssignedUserId,
                        AssignedAt = a.AssignedAt
                    })
                    .ToList()
            })
            .ToListAsync(cancellationToken);

        // Single indexed AuditLogs pass: rework detection + On-Hold intervals (FR-064: immutable records only)
        var (reworkTaskIds, holdIntervals) = await LoadStatusHistoryAsync(projectedTasks, cancellationToken);

        return CalculateFromProjectedTasks(
            new ProjectedKpiUser
            {
                Id = user.Id,
                FirstName = user.FirstName,
                LastName = user.LastName,
                EmployeeNumber = user.EmployeeNumber,
                DepartmentId = user.DepartmentId,
                DepartmentName = user.Department?.Name,
                JobPositionTitle = user.JobPosition?.Name,
                Role = user.Role,
                HireDate = user.HireDate ?? user.CreatedAt
            },
            projectedTasks,
            reworkTaskIds,
            normalizedStart,
            normalizedEnd,
            configuration,
            holdIntervals);
    }

    public EmployeeKpiEvaluationResultDTO CalculateFromTasks(
        User employee,
        IReadOnlyList<BackendTask> tasks,
        IReadOnlySet<Guid> reworkTaskIds,
        DateTime startDate,
        DateTime endDate,
        KpiConfiguration? configuration = null)
    {
        var projectedUser = new ProjectedKpiUser
        {
            Id = employee.Id,
            FirstName = employee.FirstName,
            LastName = employee.LastName,
            EmployeeNumber = employee.EmployeeNumber,
            DepartmentId = employee.DepartmentId,
            DepartmentName = employee.Department?.Name,
            JobPositionTitle = employee.JobPosition?.Name,
            Role = employee.Role,
            HireDate = employee.HireDate ?? employee.CreatedAt
        };

        var projectedTasks = tasks.Select(t => new ProjectedKpiTask
        {
            Id = t.Id,
            Status = t.Status,
            CreatedAt = t.CreatedAt,
            UpdatedAt = t.UpdatedAt,
            Deadline = t.Deadline,
            RevisedDeadline = t.RevisedDeadline,
            PushBackComment = t.PushBackComment,
            CancellationReason = t.CancellationReason,
            HasAttachments = t.Attachments != null && t.Attachments.Count > 0,
            Assignments = t.Assignments?
                .Select(a => new ProjectedKpiAssignment
                {
                    AssignedUserId = a.AssignedUserId,
                    AssignedAt = a.AssignedAt
                })
                .ToList() ?? new List<ProjectedKpiAssignment>()
        }).ToList();

        return CalculateFromProjectedTasks(projectedUser, projectedTasks, reworkTaskIds, startDate, endDate, configuration);
    }

    private EmployeeKpiEvaluationResultDTO CalculateFromProjectedTasks(
        ProjectedKpiUser employee,
        IReadOnlyList<ProjectedKpiTask> allTasks,
        IReadOnlySet<Guid> reworkTaskIds,
        DateTime startDate,
        DateTime endDate,
        KpiConfiguration? configuration = null,
        IReadOnlyDictionary<Guid, List<(DateTime Start, DateTime? End)>>? holdIntervals = null)
    {
        var config = configuration ?? CreateDefaultFallbackConfiguration();

        // FR-061 exclusions: cancelled tasks / customer-caused failures leave the eligible denominator.
        var tasks = allTasks.Where(t => !IsExcluded(t, config)).ToList();

        int totalAssigned = tasks.Count;
        var completedTasks = tasks.Where(t => t.Status == Backend.Models.Enums.TaskStatus.Completed).ToList();
        int completedCount = completedTasks.Count;

        int onTimeCount = 0;
        int inFullCount = 0;
        int otifCount = 0;
        int reworkCount = 0;
        double totalHandlingHours = 0.0;
        var grace = TimeSpan.FromMinutes(Math.Max(0, config.OnTimeGraceWindowMinutes));

        foreach (var task in completedTasks)
        {
            var completionTime = task.UpdatedAt ?? task.CreatedAt;
            var effectiveDeadline = task.RevisedDeadline ?? task.Deadline;

            var assignment = task.Assignments.FirstOrDefault(a => a.AssignedUserId == employee.Id);
            var startTime = assignment?.AssignedAt ?? task.CreatedAt;
            var endTime = task.UpdatedAt ?? task.CreatedAt;
            if (endTime < startTime) endTime = startTime;

            var heldHours = 0.0;
            if (config.ExcludeOnHoldTime && holdIntervals != null && holdIntervals.TryGetValue(task.Id, out var holds))
            {
                heldHours = SumHeldHours(holds, startTime, endTime);
            }

            // On-Hold time pauses the SLA window as well as handling time.
            bool isOnTime = completionTime <= effectiveDeadline.Add(grace).AddHours(heldHours);
            if (isOnTime) onTimeCount++;

            bool isInFull = task.HasAttachments;
            if (isInFull) inFullCount++;

            if (isOnTime && isInFull) otifCount++;

            bool hasRework = reworkTaskIds.Contains(task.Id) || !string.IsNullOrWhiteSpace(task.PushBackComment);
            if (hasRework) reworkCount++;

            totalHandlingHours += Math.Max(0.0, (endTime - startTime).TotalHours - heldHours);
        }

        int accurateCount = Math.Max(0, completedCount - reworkCount);

        var (metrics, overallScore, overallRating) = EvaluateMetrics(
            config,
            totalAssigned,
            completedCount,
            onTimeCount,
            inFullCount,
            otifCount,
            reworkCount,
            accurateCount,
            totalHandlingHours);

        // FR-061: new-hire grace period and minimum task count leave the employee unscored.
        var (scoringStatus, scoringReason) = DetermineScoringStatus(employee, config, totalAssigned, endDate);
        if (scoringStatus != ScoringStatuses.Scored)
        {
            overallScore = 0.0;
            overallRating = "Amber"; // neutral: never raises a Red alert for an exempt / unscored employee
        }

        return new EmployeeKpiEvaluationResultDTO
        {
            EmployeeId = employee.Id,
            EmployeeName = $"{employee.FirstName} {employee.LastName}".Trim(),
            EmployeeNumber = employee.EmployeeNumber,
            DepartmentId = employee.DepartmentId,
            DepartmentName = employee.DepartmentName,
            JobPositionTitle = employee.JobPositionTitle,
            Role = employee.Role.ToString(),
            PeriodStart = startDate,
            PeriodEnd = endDate,
            ConfigurationId = config.Id,
            ConfigurationTitle = config.Title,
            ConfigurationVersion = config.VersionNumber,
            ScoringStatus = scoringStatus,
            ScoringStatusReason = scoringReason,
            TotalAssignedTasks = totalAssigned,
            CompletedTasksCount = completedCount,
            OnTimeTasksCount = onTimeCount,
            InFullTasksCount = inFullCount,
            OtifTasksCount = otifCount,
            ReworkTasksCount = reworkCount,
            AccurateTasksCount = accurateCount,
            TotalHandlingHours = Math.Round(totalHandlingHours, 2),
            OverallScore = overallScore,
            OverallRating = overallRating,
            OverallGreenThreshold = config.OverallGreenThreshold,
            OverallAmberThreshold = config.OverallAmberThreshold,
            OverallRedThreshold = config.OverallRedThreshold,
            Metrics = metrics
        };
    }

    private static class ScoringStatuses
    {
        public const string Scored = "Scored";
        public const string InsufficientData = "InsufficientData";
        public const string NewHireGrace = "NewHireGrace";
    }

    private static bool IsExcluded(ProjectedKpiTask task, KpiConfiguration config)
    {
        if (task.Status != Backend.Models.Enums.TaskStatus.Cancelled) return false;
        if (config.ExcludeCancelledTasks) return true;

        return config.ExcludeCustomerCausedFailures
            && !string.IsNullOrWhiteSpace(task.CancellationReason)
            && task.CancellationReason.Contains("customer", StringComparison.OrdinalIgnoreCase);
    }

    private static (string Status, string? Reason) DetermineScoringStatus(
        ProjectedKpiUser employee,
        KpiConfiguration config,
        int eligibleTaskCount,
        DateTime periodEnd)
    {
        if (config.NewHireGraceDays > 0 && employee.HireDate.HasValue)
        {
            var graceEnds = employee.HireDate.Value.AddDays(config.NewHireGraceDays);
            if (periodEnd <= graceEnds)
            {
                return (ScoringStatuses.NewHireGrace,
                    $"Within the {config.NewHireGraceDays}-day new-hire grace period (ends {graceEnds:yyyy-MM-dd}).");
            }
        }

        if (config.MinimumTaskCount > 0 && eligibleTaskCount < config.MinimumTaskCount)
        {
            return (ScoringStatuses.InsufficientData,
                $"{eligibleTaskCount} eligible task(s); at least {config.MinimumTaskCount} required to be scored.");
        }

        return (ScoringStatuses.Scored, null);
    }

    private static double SumHeldHours(List<(DateTime Start, DateTime? End)> holds, DateTime from, DateTime to)
    {
        double hours = 0.0;
        foreach (var (start, end) in holds)
        {
            var s = start < from ? from : start;
            var e = end.HasValue && end.Value < to ? end.Value : to;
            if (e > s) hours += (e - s).TotalHours;
        }
        return hours;
    }

    /// <summary>
    /// One indexed AuditLogs query (StatusChange) for the given tasks, yielding both rework task ids
    /// (DonePendingReview -> InProgress) and On-Hold intervals (immutable status history).
    /// </summary>
    private async System.Threading.Tasks.Task<(HashSet<Guid> Rework, Dictionary<Guid, List<(DateTime Start, DateTime? End)>> Holds)> LoadStatusHistoryAsync(
        IReadOnlyList<ProjectedKpiTask> tasks,
        CancellationToken cancellationToken)
    {
        var rework = new HashSet<Guid>();
        var holds = new Dictionary<Guid, List<(DateTime Start, DateTime? End)>>();

        var completedTaskIds = tasks
            .Where(t => t.Status == Backend.Models.Enums.TaskStatus.Completed)
            .Select(t => t.Id)
            .Distinct()
            .ToList();

        if (completedTaskIds.Count == 0) return (rework, holds);

        var logs = await _db.AuditLogs
            .AsNoTracking()
            .Where(a => a.TargetEntity == "Task"
                && a.TargetEntityId.HasValue
                && completedTaskIds.Contains(a.TargetEntityId.Value)
                && a.ActionType == AuditActionType.StatusChange
                && ((a.OldValue == "DonePendingReview" && a.NewValue == "InProgress")
                    || a.OldValue == "OnHold"
                    || a.NewValue == "OnHold"
                    || (a.Description != null && a.Description.Contains("rework"))))
            .OrderBy(a => a.Timestamp)
            .Select(a => new { TaskId = a.TargetEntityId!.Value, a.OldValue, a.NewValue, a.Description, a.Timestamp })
            .ToListAsync(cancellationToken);

        foreach (var log in logs)
        {
            if ((log.OldValue == "DonePendingReview" && log.NewValue == "InProgress")
                || (log.Description != null && log.Description.Contains("rework", StringComparison.Ordinal)))
            {
                rework.Add(log.TaskId);
            }

            if (log.NewValue == "OnHold" && log.OldValue != "OnHold")
            {
                if (!holds.TryGetValue(log.TaskId, out var list)) holds[log.TaskId] = list = new();
                if (list.Count == 0 || list[^1].End.HasValue) list.Add((log.Timestamp, null));
            }
            else if (log.OldValue == "OnHold" && log.NewValue != "OnHold"
                && holds.TryGetValue(log.TaskId, out var open) && open.Count > 0 && !open[^1].End.HasValue)
            {
                open[^1] = (open[^1].Start, log.Timestamp);
            }
        }

        return (rework, holds);
    }

    #endregion

    #region Hierarchical Scope Aggregation

    public async System.Threading.Tasks.Task<DepartmentKpiEvaluationResultDTO> CalculateDepartmentKpiAsync(
        Guid departmentId,
        DateTime startDate,
        DateTime endDate,
        UserRole? roleFilter = null,
        Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedStart, normalizedEnd) = NormalizeDateRange(startDate, endDate);

        var department = await _db.Departments
            .AsNoTracking()
            .FirstOrDefaultAsync(d => d.Id == departmentId, cancellationToken);

        if (department == null)
        {
            throw new KeyNotFoundException($"Department with ID '{departmentId}' was not found.");
        }

        var teams = await _db.Teams
            .AsNoTracking()
            .Include(t => t.TeamLeader)
            .Include(t => t.Members)
            .Where(t => t.DepartmentId == departmentId && t.IsActive)
            .ToListAsync(cancellationToken);

        var (loadedConfigs, defaultSeedConfig) = await LoadConfigurationsAsync(normalizedStart, normalizedEnd, configurationId, cancellationToken);
        roleFilter = ResolveEffectiveRoleFilter(roleFilter, configurationId, loadedConfigs);

        var usersQuery = _db.Users
            .AsNoTracking()
            .Where(u => u.DepartmentId == departmentId);

        if (roleFilter.HasValue)
        {
            usersQuery = usersQuery.Where(u => u.Role == roleFilter.Value);
        }

        var userList = await usersQuery
            .OrderBy(u => u.FirstName)
            .ThenBy(u => u.LastName)
            .Select(u => new ProjectedKpiUser
            {
                Id = u.Id,
                FirstName = u.FirstName,
                LastName = u.LastName,
                EmployeeNumber = u.EmployeeNumber,
                DepartmentId = u.DepartmentId,
                DepartmentName = department.Name,
                JobPositionTitle = u.JobPosition != null ? u.JobPosition.Name : null,
                Role = u.Role,
                HireDate = u.HireDate ?? u.CreatedAt
            })
            .ToListAsync(cancellationToken);

        var employeeEvaluations = await EvaluateEmployeesBatchAsync(
            userList,
            normalizedStart,
            normalizedEnd,
            configurationId,
            cancellationToken,
            loadedConfigs,
            defaultSeedConfig);

        var config = ResolveConfigurationForScopeInMemory(departmentId, roleFilter, loadedConfigs, defaultSeedConfig, configurationId);

        return AggregateDepartmentEvaluation(
            department,
            teams,
            employeeEvaluations,
            normalizedStart,
            normalizedEnd,
            roleFilter?.ToString(),
            config);
    }

    public async System.Threading.Tasks.Task<TeamKpiEvaluationResultDTO> CalculateTeamKpiAsync(
        Guid teamId,
        DateTime startDate,
        DateTime endDate,
        UserRole? roleFilter = null,
        Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedStart, normalizedEnd) = NormalizeDateRange(startDate, endDate);

        var team = await _db.Teams
            .AsNoTracking()
            .Include(t => t.Department)
            .Include(t => t.TeamLeader)
            .Include(t => t.Members)
            .FirstOrDefaultAsync(t => t.Id == teamId, cancellationToken);

        if (team == null)
        {
            throw new KeyNotFoundException($"Team with ID '{teamId}' was not found.");
        }

        var (loadedConfigs, defaultSeedConfig) = await LoadConfigurationsAsync(normalizedStart, normalizedEnd, configurationId, cancellationToken);
        roleFilter = ResolveEffectiveRoleFilter(roleFilter, configurationId, loadedConfigs);

        var memberIds = team.Members.Select(m => m.UserId).Distinct().ToList();
        var userList = new List<ProjectedKpiUser>();
        if (memberIds.Count > 0)
        {
            var usersQuery = _db.Users
                .AsNoTracking()
                .Where(u => memberIds.Contains(u.Id));

            if (roleFilter.HasValue)
            {
                usersQuery = usersQuery.Where(u => u.Role == roleFilter.Value);
            }

            userList = await usersQuery
                .OrderBy(u => u.FirstName)
                .ThenBy(u => u.LastName)
                .Select(u => new ProjectedKpiUser
                {
                    Id = u.Id,
                    FirstName = u.FirstName,
                    LastName = u.LastName,
                    EmployeeNumber = u.EmployeeNumber,
                    DepartmentId = u.DepartmentId,
                    DepartmentName = u.Department != null ? u.Department.Name : null,
                    JobPositionTitle = u.JobPosition != null ? u.JobPosition.Name : null,
                    Role = u.Role,
                    HireDate = u.HireDate ?? u.CreatedAt
                })
                .ToListAsync(cancellationToken);
        }

        var memberEvaluations = await EvaluateEmployeesBatchAsync(
            userList,
            normalizedStart,
            normalizedEnd,
            configurationId,
            cancellationToken,
            loadedConfigs,
            defaultSeedConfig);

        var config = ResolveConfigurationForScopeInMemory(team.DepartmentId, roleFilter, loadedConfigs, defaultSeedConfig, configurationId);

        return AggregateTeamEvaluation(
            team,
            memberEvaluations,
            normalizedStart,
            normalizedEnd,
            roleFilter?.ToString(),
            config);
    }

    public async System.Threading.Tasks.Task<KpiHierarchyScopeResultDTO> CalculateHierarchicalScopeAsync(
        Guid? departmentId,
        Guid? teamId,
        DateTime startDate,
        DateTime endDate,
        UserRole? roleFilter = null,
        Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var (normalizedStart, normalizedEnd) = NormalizeDateRange(startDate, endDate);

        if (teamId.HasValue)
        {
            var teamResult = await CalculateTeamKpiAsync(teamId.Value, normalizedStart, normalizedEnd, roleFilter, configurationId, cancellationToken);
            return new KpiHierarchyScopeResultDTO
            {
                ScopeLevel = "Team",
                ScopeId = teamResult.TeamId,
                ScopeName = teamResult.TeamName,
                ParentScopeId = teamResult.DepartmentId,
                ParentScopeName = teamResult.DepartmentName,
                PeriodStart = normalizedStart,
                PeriodEnd = normalizedEnd,
                RoleFilter = teamResult.RoleFilter,
                ConfigurationId = teamResult.ConfigurationId,
                ConfigurationTitle = teamResult.ConfigurationTitle,
                ConfigurationVersion = teamResult.ConfigurationVersion,
                TotalDepartments = teamResult.DepartmentId.HasValue ? 1 : 0,
                TotalTeams = 1,
                TotalEmployees = teamResult.TotalMembers,
                TotalAssignedTasks = teamResult.TotalAssignedTasks,
                CompletedTasksCount = teamResult.CompletedTasksCount,
                OnTimeTasksCount = teamResult.OnTimeTasksCount,
                InFullTasksCount = teamResult.InFullTasksCount,
                OtifTasksCount = teamResult.OtifTasksCount,
                ReworkTasksCount = teamResult.ReworkTasksCount,
                AccurateTasksCount = teamResult.AccurateTasksCount,
                TotalHandlingHours = teamResult.TotalHandlingHours,
                OverallScore = teamResult.OverallScore,
                AverageEmployeeScore = teamResult.AverageEmployeeScore,
                OverallRating = teamResult.OverallRating,
                Metrics = teamResult.Metrics,
                Teams = new List<TeamKpiSummaryDTO>
                {
                    new()
                    {
                        TeamId = teamResult.TeamId,
                        TeamName = teamResult.TeamName,
                        DepartmentId = teamResult.DepartmentId,
                        DepartmentName = teamResult.DepartmentName,
                        TeamLeaderId = teamResult.TeamLeaderId,
                        TeamLeaderName = teamResult.TeamLeaderName,
                        MemberCount = teamResult.TotalMembers,
                        TotalAssignedTasks = teamResult.TotalAssignedTasks,
                        CompletedTasksCount = teamResult.CompletedTasksCount,
                        OverallScore = teamResult.OverallScore,
                        OverallRating = teamResult.OverallRating
                    }
                },
                Employees = teamResult.Employees
            };
        }

        if (departmentId.HasValue)
        {
            var deptResult = await CalculateDepartmentKpiAsync(departmentId.Value, normalizedStart, normalizedEnd, roleFilter, configurationId, cancellationToken);
            return new KpiHierarchyScopeResultDTO
            {
                ScopeLevel = "Department",
                ScopeId = deptResult.DepartmentId,
                ScopeName = deptResult.DepartmentName,
                PeriodStart = normalizedStart,
                PeriodEnd = normalizedEnd,
                RoleFilter = deptResult.RoleFilter,
                ConfigurationId = deptResult.ConfigurationId,
                ConfigurationTitle = deptResult.ConfigurationTitle,
                ConfigurationVersion = deptResult.ConfigurationVersion,
                TotalDepartments = 1,
                TotalTeams = deptResult.TotalTeams,
                TotalEmployees = deptResult.TotalEmployees,
                TotalAssignedTasks = deptResult.TotalAssignedTasks,
                CompletedTasksCount = deptResult.CompletedTasksCount,
                OnTimeTasksCount = deptResult.OnTimeTasksCount,
                InFullTasksCount = deptResult.InFullTasksCount,
                OtifTasksCount = deptResult.OtifTasksCount,
                ReworkTasksCount = deptResult.ReworkTasksCount,
                AccurateTasksCount = deptResult.AccurateTasksCount,
                TotalHandlingHours = deptResult.TotalHandlingHours,
                OverallScore = deptResult.OverallScore,
                AverageEmployeeScore = deptResult.AverageEmployeeScore,
                OverallRating = deptResult.OverallRating,
                Metrics = deptResult.Metrics,
                Departments = new List<DepartmentKpiSummaryDTO>
                {
                    new()
                    {
                        DepartmentId = deptResult.DepartmentId,
                        DepartmentName = deptResult.DepartmentName,
                        TotalEmployees = deptResult.TotalEmployees,
                        TotalTeams = deptResult.TotalTeams,
                        TotalAssignedTasks = deptResult.TotalAssignedTasks,
                        CompletedTasksCount = deptResult.CompletedTasksCount,
                        OverallScore = deptResult.OverallScore,
                        OverallRating = deptResult.OverallRating
                    }
                },
                Teams = deptResult.Teams,
                Employees = deptResult.Employees
            };
        }

        // Company / All active departments level (batched O(1) queries)
        var departments = await _db.Departments
            .AsNoTracking()
            .Where(d => d.IsActive)
            .OrderBy(d => d.Name)
            .ToListAsync(cancellationToken);

        var deptIds = departments.Select(d => d.Id).ToList();
        var deptNameMap = departments.ToDictionary(d => d.Id, d => d.Name);

        var allTeams = deptIds.Count > 0
            ? await _db.Teams
                .AsNoTracking()
                .Include(t => t.TeamLeader)
                .Include(t => t.Members)
                .Where(t => t.DepartmentId.HasValue && deptIds.Contains(t.DepartmentId.Value) && t.IsActive)
                .ToListAsync(cancellationToken)
            : new List<Team>();

        var (loadedConfigs, defaultSeedConfig) = await LoadConfigurationsAsync(normalizedStart, normalizedEnd, configurationId, cancellationToken);
        roleFilter = ResolveEffectiveRoleFilter(roleFilter, configurationId, loadedConfigs);

        var allUsersQuery = _db.Users
            .AsNoTracking()
            .Where(u => u.DepartmentId.HasValue && deptIds.Contains(u.DepartmentId.Value));

        if (roleFilter.HasValue)
        {
            allUsersQuery = allUsersQuery.Where(u => u.Role == roleFilter.Value);
        }

        var allUsers = deptIds.Count > 0
            ? await allUsersQuery
                .OrderBy(u => u.FirstName)
                .ThenBy(u => u.LastName)
                .Select(u => new ProjectedKpiUser
                {
                    Id = u.Id,
                    FirstName = u.FirstName,
                    LastName = u.LastName,
                    EmployeeNumber = u.EmployeeNumber,
                    DepartmentId = u.DepartmentId,
                    DepartmentName = u.DepartmentId.HasValue && deptNameMap.ContainsKey(u.DepartmentId.Value)
                        ? deptNameMap[u.DepartmentId.Value]
                        : null,
                    JobPositionTitle = u.JobPosition != null ? u.JobPosition.Name : null,
                    Role = u.Role,
                    HireDate = u.HireDate ?? u.CreatedAt
                })
                .ToListAsync(cancellationToken)
            : new List<ProjectedKpiUser>();

        var evaluatedAll = await EvaluateEmployeesBatchAsync(
            allUsers,
            normalizedStart,
            normalizedEnd,
            configurationId,
            cancellationToken,
            loadedConfigs,
            defaultSeedConfig);

        var teamsByDept = allTeams
            .Where(t => t.DepartmentId.HasValue)
            .GroupBy(t => t.DepartmentId!.Value)
            .ToDictionary(g => g.Key, g => (IReadOnlyList<Team>)g.ToList());

        var evalsByDept = evaluatedAll
            .Where(e => e.DepartmentId.HasValue)
            .GroupBy(e => e.DepartmentId!.Value)
            .ToDictionary(g => g.Key, g => (IReadOnlyList<EmployeeKpiEvaluationResultDTO>)g.ToList());

        var deptSummaries = new List<DepartmentKpiSummaryDTO>();
        var allTeamSummaries = new List<TeamKpiSummaryDTO>();
        var allEmployeeEvaluations = new List<EmployeeKpiEvaluationResultDTO>();

        foreach (var dept in departments)
        {
            var deptTeams = teamsByDept.TryGetValue(dept.Id, out var dt) ? dt : Array.Empty<Team>();
            var deptEmployeeEvals = evalsByDept.TryGetValue(dept.Id, out var de) ? de : Array.Empty<EmployeeKpiEvaluationResultDTO>();
            var deptConfig = ResolveConfigurationForScopeInMemory(dept.Id, roleFilter, loadedConfigs, defaultSeedConfig, configurationId);

            var deptEval = AggregateDepartmentEvaluation(
                dept,
                deptTeams,
                deptEmployeeEvals,
                normalizedStart,
                normalizedEnd,
                roleFilter?.ToString(),
                deptConfig);

            deptSummaries.Add(new DepartmentKpiSummaryDTO
            {
                DepartmentId = dept.Id,
                DepartmentName = dept.Name,
                TotalEmployees = deptEval.TotalEmployees,
                TotalTeams = deptEval.TotalTeams,
                TotalAssignedTasks = deptEval.TotalAssignedTasks,
                CompletedTasksCount = deptEval.CompletedTasksCount,
                OverallScore = deptEval.OverallScore,
                OverallRating = deptEval.OverallRating
            });
            allTeamSummaries.AddRange(deptEval.Teams);
            allEmployeeEvaluations.AddRange(deptEval.Employees);
        }

        var config = ResolveConfigurationForScopeInMemory(null, roleFilter, loadedConfigs, defaultSeedConfig, configurationId);

        int totalAssigned = allEmployeeEvaluations.Sum(e => e.TotalAssignedTasks);
        int completedCount = allEmployeeEvaluations.Sum(e => e.CompletedTasksCount);
        int onTimeCount = allEmployeeEvaluations.Sum(e => e.OnTimeTasksCount);
        int inFullCount = allEmployeeEvaluations.Sum(e => e.InFullTasksCount);
        int otifCount = allEmployeeEvaluations.Sum(e => e.OtifTasksCount);
        int reworkCount = allEmployeeEvaluations.Sum(e => e.ReworkTasksCount);
        int accurateCount = allEmployeeEvaluations.Sum(e => e.AccurateTasksCount);
        double totalHandlingHours = Math.Round(allEmployeeEvaluations.Sum(e => e.TotalHandlingHours), 2);

        var (companyMetrics, companyScore, companyRating) = EvaluateMetrics(
            config,
            totalAssigned,
            completedCount,
            onTimeCount,
            inFullCount,
            otifCount,
            reworkCount,
            accurateCount,
            totalHandlingHours);

        var scoredAll = allEmployeeEvaluations.Where(e => e.ScoringStatus == ScoringStatuses.Scored).ToList();
        double avgEmpScore = scoredAll.Count > 0
            ? Math.Round(scoredAll.Average(e => e.OverallScore), 2)
            : 0.0;

        return new KpiHierarchyScopeResultDTO
        {
            ScopeLevel = "Company",
            ScopeId = null,
            ScopeName = "All Departments",
            PeriodStart = normalizedStart,
            PeriodEnd = normalizedEnd,
            RoleFilter = roleFilter?.ToString(),
            ConfigurationId = config.Id,
            ConfigurationTitle = config.Title,
            ConfigurationVersion = config.VersionNumber,
            TotalDepartments = departments.Count,
            TotalTeams = allTeamSummaries.Count,
            TotalEmployees = allEmployeeEvaluations.Count,
            TotalAssignedTasks = totalAssigned,
            CompletedTasksCount = completedCount,
            OnTimeTasksCount = onTimeCount,
            InFullTasksCount = inFullCount,
            OtifTasksCount = otifCount,
            ReworkTasksCount = reworkCount,
            AccurateTasksCount = accurateCount,
            TotalHandlingHours = totalHandlingHours,
            OverallScore = companyScore,
            AverageEmployeeScore = avgEmpScore,
            OverallRating = companyRating,
            Metrics = companyMetrics,
            Departments = deptSummaries,
            Teams = allTeamSummaries,
            Employees = allEmployeeEvaluations.OrderBy(e => e.EmployeeName).ToList()
        };
    }

    public DepartmentKpiEvaluationResultDTO AggregateDepartmentEvaluation(
        Department department,
        IReadOnlyList<Team> teams,
        IReadOnlyList<EmployeeKpiEvaluationResultDTO> employeeEvaluations,
        DateTime startDate,
        DateTime endDate,
        string? roleFilter = null,
        KpiConfiguration? configuration = null)
    {
        var config = configuration ?? CreateDefaultFallbackConfiguration();

        int totalAssigned = employeeEvaluations.Sum(e => e.TotalAssignedTasks);
        int completedCount = employeeEvaluations.Sum(e => e.CompletedTasksCount);
        int onTimeCount = employeeEvaluations.Sum(e => e.OnTimeTasksCount);
        int inFullCount = employeeEvaluations.Sum(e => e.InFullTasksCount);
        int otifCount = employeeEvaluations.Sum(e => e.OtifTasksCount);
        int reworkCount = employeeEvaluations.Sum(e => e.ReworkTasksCount);
        int accurateCount = employeeEvaluations.Sum(e => e.AccurateTasksCount);
        double totalHandlingHours = Math.Round(employeeEvaluations.Sum(e => e.TotalHandlingHours), 2);

        var (metrics, overallScore, overallRating) = EvaluateMetrics(
            config,
            totalAssigned,
            completedCount,
            onTimeCount,
            inFullCount,
            otifCount,
            reworkCount,
            accurateCount,
            totalHandlingHours);

        var scoredEvals = employeeEvaluations.Where(e => e.ScoringStatus == ScoringStatuses.Scored).ToList();
        double avgEmployeeScore = scoredEvals.Count > 0
            ? Math.Round(scoredEvals.Average(e => e.OverallScore), 2)
            : 0.0;

        // Build Team summaries for this department
        var teamSummaries = new List<TeamKpiSummaryDTO>();
        foreach (var team in teams)
        {
            var memberUserIds = team.Members?.Select(m => m.UserId).ToHashSet() ?? new HashSet<Guid>();
            var teamEmployeeEvals = employeeEvaluations.Where(e => memberUserIds.Contains(e.EmployeeId)).ToList();

            int teamAssigned = teamEmployeeEvals.Sum(e => e.TotalAssignedTasks);
            int teamCompleted = teamEmployeeEvals.Sum(e => e.CompletedTasksCount);
            int teamOnTime = teamEmployeeEvals.Sum(e => e.OnTimeTasksCount);
            int teamInFull = teamEmployeeEvals.Sum(e => e.InFullTasksCount);
            int teamOtif = teamEmployeeEvals.Sum(e => e.OtifTasksCount);
            int teamRework = teamEmployeeEvals.Sum(e => e.ReworkTasksCount);
            int teamAccurate = teamEmployeeEvals.Sum(e => e.AccurateTasksCount);
            double teamHandlingHours = teamEmployeeEvals.Sum(e => e.TotalHandlingHours);

            var (_, teamOverallScore, teamOverallRating) = EvaluateMetrics(
                config,
                teamAssigned,
                teamCompleted,
                teamOnTime,
                teamInFull,
                teamOtif,
                teamRework,
                teamAccurate,
                teamHandlingHours);

            int memberCount = team.Members != null
                ? (string.IsNullOrWhiteSpace(roleFilter)
                    ? team.Members.Count
                    : team.Members.Count(m => m.User != null && string.Equals(m.User.Role.ToString(), roleFilter, StringComparison.OrdinalIgnoreCase)))
                : 0;

            teamSummaries.Add(new TeamKpiSummaryDTO
            {
                TeamId = team.Id,
                TeamName = team.Name,
                DepartmentId = department.Id,
                DepartmentName = department.Name,
                TeamLeaderId = team.TeamLeaderId,
                TeamLeaderName = team.TeamLeader != null
                    ? $"{team.TeamLeader.FirstName} {team.TeamLeader.LastName}".Trim()
                    : null,
                MemberCount = memberCount,
                TotalAssignedTasks = teamAssigned,
                CompletedTasksCount = teamCompleted,
                OverallScore = teamOverallScore,
                OverallRating = teamOverallRating
            });
        }

        return new DepartmentKpiEvaluationResultDTO
        {
            DepartmentId = department.Id,
            DepartmentName = department.Name,
            PeriodStart = startDate,
            PeriodEnd = endDate,
            RoleFilter = roleFilter,
            ConfigurationId = config.Id,
            ConfigurationTitle = config.Title,
            ConfigurationVersion = config.VersionNumber,
            TotalEmployees = employeeEvaluations.Count,
            TotalTeams = teams.Count,
            TotalAssignedTasks = totalAssigned,
            CompletedTasksCount = completedCount,
            OnTimeTasksCount = onTimeCount,
            InFullTasksCount = inFullCount,
            OtifTasksCount = otifCount,
            ReworkTasksCount = reworkCount,
            AccurateTasksCount = accurateCount,
            TotalHandlingHours = totalHandlingHours,
            OverallScore = overallScore,
            AverageEmployeeScore = avgEmployeeScore,
            OverallRating = overallRating,
            Metrics = metrics,
            Teams = teamSummaries,
            Employees = employeeEvaluations.OrderBy(e => e.EmployeeName).ToList()
        };
    }

    public TeamKpiEvaluationResultDTO AggregateTeamEvaluation(
        Team team,
        IReadOnlyList<EmployeeKpiEvaluationResultDTO> memberEvaluations,
        DateTime startDate,
        DateTime endDate,
        string? roleFilter = null,
        KpiConfiguration? configuration = null)
    {
        var config = configuration ?? CreateDefaultFallbackConfiguration();

        int totalAssigned = memberEvaluations.Sum(e => e.TotalAssignedTasks);
        int completedCount = memberEvaluations.Sum(e => e.CompletedTasksCount);
        int onTimeCount = memberEvaluations.Sum(e => e.OnTimeTasksCount);
        int inFullCount = memberEvaluations.Sum(e => e.InFullTasksCount);
        int otifCount = memberEvaluations.Sum(e => e.OtifTasksCount);
        int reworkCount = memberEvaluations.Sum(e => e.ReworkTasksCount);
        int accurateCount = memberEvaluations.Sum(e => e.AccurateTasksCount);
        double totalHandlingHours = Math.Round(memberEvaluations.Sum(e => e.TotalHandlingHours), 2);

        var (metrics, overallScore, overallRating) = EvaluateMetrics(
            config,
            totalAssigned,
            completedCount,
            onTimeCount,
            inFullCount,
            otifCount,
            reworkCount,
            accurateCount,
            totalHandlingHours);

        var scoredEvals = memberEvaluations.Where(e => e.ScoringStatus == ScoringStatuses.Scored).ToList();
        double avgEmployeeScore = scoredEvals.Count > 0
            ? Math.Round(scoredEvals.Average(e => e.OverallScore), 2)
            : 0.0;

        return new TeamKpiEvaluationResultDTO
        {
            TeamId = team.Id,
            TeamName = team.Name,
            DepartmentId = team.DepartmentId,
            DepartmentName = team.Department?.Name,
            TeamLeaderId = team.TeamLeaderId,
            TeamLeaderName = team.TeamLeader != null
                ? $"{team.TeamLeader.FirstName} {team.TeamLeader.LastName}".Trim()
                : null,
            PeriodStart = startDate,
            PeriodEnd = endDate,
            RoleFilter = roleFilter,
            ConfigurationId = config.Id,
            ConfigurationTitle = config.Title,
            ConfigurationVersion = config.VersionNumber,
            TotalMembers = memberEvaluations.Count,
            TotalAssignedTasks = totalAssigned,
            CompletedTasksCount = completedCount,
            OnTimeTasksCount = onTimeCount,
            InFullTasksCount = inFullCount,
            OtifTasksCount = otifCount,
            ReworkTasksCount = reworkCount,
            AccurateTasksCount = accurateCount,
            TotalHandlingHours = totalHandlingHours,
            OverallScore = overallScore,
            AverageEmployeeScore = avgEmployeeScore,
            OverallRating = overallRating,
            Metrics = metrics,
            Employees = memberEvaluations.OrderBy(e => e.EmployeeName).ToList()
        };
    }

    public (List<KpiMetricValueDTO> Metrics, double OverallScore, string OverallRating) EvaluateMetrics(
        KpiConfiguration config,
        int totalAssigned,
        int completedCount,
        int onTimeCount,
        int inFullCount,
        int otifCount,
        int reworkCount,
        int accurateCount,
        double totalHandlingHours)
    {
        double completionRate = totalAssigned == 0 ? 0.0 : Math.Round((double)completedCount / totalAssigned * 100.0, 2);
        double otifRate = completedCount == 0 ? 0.0 : Math.Round((double)otifCount / completedCount * 100.0, 2);
        double accuracyRate = completedCount == 0 ? 0.0 : Math.Round((double)accurateCount / completedCount * 100.0, 2);
        double ahtHours = completedCount == 0 ? 0.0 : Math.Round(totalHandlingHours / completedCount, 2);

        var metrics = new List<KpiMetricValueDTO>();
        var itemsToEvaluate = (config.Items != null && config.Items.Count > 0)
            ? config.Items.OrderBy(i => i.Order).ToList()
            : CreateDefaultFallbackConfiguration().Items.ToList();

        IReadOnlyDictionary<string, double>? resolvedVariables = null;

        foreach (var item in itemsToEvaluate)
        {
            double actualValue;

            if (item.IsCustomFormula || !string.IsNullOrWhiteSpace(item.CustomFormula))
            {
                if (string.IsNullOrWhiteSpace(item.CustomFormula))
                {
                    _logger.LogWarning("KPI Item {MetricCode} has IsCustomFormula=true but empty CustomFormula expression.", item.MetricCode);
                    actualValue = 0.0;
                }
                else
                {
                    resolvedVariables ??= _variableRegistry.ResolveVariableValues(
                        totalAssigned,
                        completedCount,
                        onTimeCount,
                        inFullCount,
                        otifCount,
                        reworkCount,
                        accurateCount,
                        totalHandlingHours);

                    try
                    {
                        var raw = _formulaParser.Evaluate(item.CustomFormula, resolvedVariables);
                        actualValue = double.IsNaN(raw) || double.IsInfinity(raw) ? 0.0 : Math.Round(raw, 2);
                    }
                    catch (Exception ex)
                    {
                        _logger.LogError(ex, "Failed to evaluate custom formula '{Formula}' for metric '{MetricCode}'. Defaulting to 0.0.", item.CustomFormula, item.MetricCode);
                        actualValue = 0.0;
                    }
                }
            }
            else
            {
                actualValue = item.MetricCode.ToUpperInvariant() switch
                {
                    "OTIF" => otifRate,
                    "ORDER_ACCURACY" => accuracyRate,
                    "COMPLETION_RATE" or "TASK_COMPLETION_RATE" => completionRate,
                    "AHT" or "AVERAGE_HANDLING_TIME" => ahtHours,
                    _ => 0.0
                };
            }

            string rating = EvaluateThreshold(actualValue, item);
            double weightedScore = CalculateWeightedScore(actualValue, item, completedCount);

            metrics.Add(new KpiMetricValueDTO
            {
                MetricCode = item.MetricCode,
                Name = item.Name,
                ActualValue = actualValue,
                Unit = item.Unit,
                TargetValue = item.TargetValue,
                Weight = item.Weight,
                GreenThreshold = item.GreenThreshold,
                AmberThreshold = item.AmberThreshold,
                RedThreshold = item.RedThreshold,
                IsLowerBetter = item.IsLowerBetter,
                IsCustomFormula = item.IsCustomFormula || !string.IsNullOrWhiteSpace(item.CustomFormula),
                CustomFormula = item.CustomFormula,
                Rating = rating,
                WeightedScore = weightedScore
            });
        }

        double overallScore = Math.Round(metrics.Sum(m => m.WeightedScore), 2);
        string overallRating = DetermineOverallRating(metrics, overallScore, totalAssigned, config.OverallGreenThreshold, config.OverallAmberThreshold);

        return (metrics, overallScore, overallRating);
    }

    #endregion

    #region Configuration Resolution & Helpers

    /// <summary>
    /// Normalizes a reporting window to UTC, orders it, and treats a date-only end (00:00:00) as the whole
    /// calendar day (23:59:59.9999999) so same-day tasks and same-day KPI configurations are included.
    /// Matches ReportService.GetKpiTrackingAsync. Idempotent.
    /// </summary>
    public static (DateTime Start, DateTime End) NormalizeDateRange(DateTime startDate, DateTime endDate)
    {
        var start = DateTime.SpecifyKind(startDate, DateTimeKind.Utc);
        var end = DateTime.SpecifyKind(endDate, DateTimeKind.Utc);

        if (start > end)
        {
            (start, end) = (end, start);
        }

        if (end.TimeOfDay == TimeSpan.Zero)
        {
            end = end.Date.AddDays(1).AddTicks(-1);
        }

        return (start, end);
    }

    /// <summary>
    /// FR-058 strict role isolation: when a KPI configuration is explicitly selected without a role filter,
    /// a role-scoped configuration narrows the evaluated employees to its TargetRole.
    /// </summary>
    private static UserRole? ResolveEffectiveRoleFilter(
        UserRole? roleFilter,
        Guid? configurationId,
        List<KpiConfiguration> loadedConfigs)
    {
        if (roleFilter.HasValue || !configurationId.HasValue) return roleFilter;

        var specified = loadedConfigs.FirstOrDefault(c => c.Id == configurationId.Value);
        if (specified == null || string.IsNullOrWhiteSpace(specified.TargetRole)) return roleFilter;

        return Enum.TryParse<UserRole>(specified.TargetRole.Trim(), ignoreCase: true, out var parsed)
               && Enum.IsDefined(parsed)
            ? parsed
            : roleFilter;
    }

    private async System.Threading.Tasks.Task<KpiConfiguration> ResolveConfigurationAsync(
        User user,
        DateTime startDate,
        DateTime endDate,
        Guid? configurationId,
        CancellationToken cancellationToken)
    {
        var (activeConfigs, defaultSeed) = await LoadConfigurationsAsync(startDate, endDate, configurationId, cancellationToken);
        return ResolveConfigurationInMemory(user.DepartmentId, user.Role, activeConfigs, defaultSeed, configurationId);
    }

    private async System.Threading.Tasks.Task<(List<KpiConfiguration> ActiveConfigs, KpiConfiguration? DefaultSeed)> LoadConfigurationsAsync(
        DateTime startDate,
        DateTime endDate,
        Guid? configurationId,
        CancellationToken cancellationToken)
    {
        var snapshot = await GetActiveSnapshotAsync(cancellationToken);

        var activeConfigs = snapshot
            .Where(c => c.IsActive && c.EffectiveStartDate <= endDate && (c.EffectiveEndDate == null || c.EffectiveEndDate >= startDate))
            .OrderByDescending(c => c.EffectiveStartDate)
            .ThenByDescending(c => c.VersionNumber)
            .ToList();

        var defaultSeed = snapshot.FirstOrDefault(c => c.Id == KpiDefaultSeeder.DefaultConfigurationId);

        // An explicitly requested configuration (e.g. a historical version) joins the pool; role isolation
        // is still enforced at resolution time.
        if (configurationId.HasValue && activeConfigs.All(c => c.Id != configurationId.Value))
        {
            var specified = snapshot.FirstOrDefault(c => c.Id == configurationId.Value)
                ?? await _db.KpiConfigurations
                    .AsNoTracking()
                    .Include(c => c.Items)
                    .FirstOrDefaultAsync(c => c.Id == configurationId.Value, cancellationToken);

            if (specified != null) activeConfigs.Insert(0, specified);
        }

        return (activeConfigs, defaultSeed);
    }

    /// <summary>
    /// Active configurations (plus the default seed) with their items, cached for 60s and invalidated
    /// by KpiController on every create / new version / delete. Entities are read-only (AsNoTracking).
    /// </summary>
    private async System.Threading.Tasks.Task<List<KpiConfiguration>> GetActiveSnapshotAsync(CancellationToken cancellationToken)
    {
        if (_cache != null && _cache.TryGetValue(KpiConfigurationCache.ActiveConfigurationsKey, out List<KpiConfiguration>? cached) && cached != null)
        {
            return cached;
        }

        var loaded = await _db.KpiConfigurations
            .AsNoTracking()
            .AsSplitQuery()
            .Include(c => c.Items)
            .Where(c => c.IsActive || c.Id == KpiDefaultSeeder.DefaultConfigurationId)
            .ToListAsync(cancellationToken);

        _cache?.Set(KpiConfigurationCache.ActiveConfigurationsKey, loaded, KpiConfigurationCache.Ttl);
        return loaded;
    }

    private KpiConfiguration ResolveConfigurationInMemory(
        Guid? departmentId,
        UserRole role,
        List<KpiConfiguration> activeConfigs,
        KpiConfiguration? defaultSeed,
        Guid? configurationId = null)
    {
        var userRoleStr = role.ToString();

        if (configurationId.HasValue)
        {
            // Role isolation: an explicitly requested config never applies to a different role.
            var specified = activeConfigs.FirstOrDefault(c => c.Id == configurationId.Value);
            if (specified != null && AppliesToRole(specified, userRoleStr)) return specified;
        }

        var matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.Equals(c.TargetRole, userRoleStr, StringComparison.OrdinalIgnoreCase))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.IsNullOrEmpty(c.TargetRole))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.Equals(c.TargetRole, userRoleStr, StringComparison.OrdinalIgnoreCase))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.IsNullOrEmpty(c.TargetRole));

        return matched ?? defaultSeed ?? CreateDefaultFallbackConfiguration();
    }

    private static bool AppliesToRole(KpiConfiguration config, string role) =>
        string.IsNullOrEmpty(config.TargetRole) || string.Equals(config.TargetRole, role, StringComparison.OrdinalIgnoreCase);

    private KpiConfiguration ResolveConfigurationForScopeInMemory(
        Guid? departmentId,
        UserRole? roleFilter,
        List<KpiConfiguration> activeConfigs,
        KpiConfiguration? defaultSeed,
        Guid? configurationId = null)
    {
        var roleStr = roleFilter?.ToString();

        if (configurationId.HasValue)
        {
            var specified = activeConfigs.FirstOrDefault(c => c.Id == configurationId.Value);
            if (specified != null && (roleStr == null || AppliesToRole(specified, roleStr))) return specified;
        }

        var matched = (departmentId.HasValue && roleStr != null
                ? activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.Equals(c.TargetRole, roleStr, StringComparison.OrdinalIgnoreCase))
                : null)
            ?? (departmentId.HasValue
                ? activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.IsNullOrEmpty(c.TargetRole))
                : null)
            ?? (roleStr != null
                ? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.Equals(c.TargetRole, roleStr, StringComparison.OrdinalIgnoreCase))
                : null)
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.IsNullOrEmpty(c.TargetRole));

        return matched ?? defaultSeed ?? CreateDefaultFallbackConfiguration();
    }

    private async System.Threading.Tasks.Task<List<EmployeeKpiEvaluationResultDTO>> EvaluateEmployeesBatchAsync(
        IReadOnlyList<ProjectedKpiUser> users,
        DateTime normalizedStart,
        DateTime normalizedEnd,
        Guid? configurationId,
        CancellationToken cancellationToken,
        List<KpiConfiguration>? preloadedConfigs = null,
        KpiConfiguration? preloadedDefaultSeed = null)
    {
        if (users.Count == 0)
        {
            return new List<EmployeeKpiEvaluationResultDTO>();
        }

        var (activeConfigs, defaultSeed) = preloadedConfigs != null
            ? (preloadedConfigs, preloadedDefaultSeed)
            : await LoadConfigurationsAsync(normalizedStart, normalizedEnd, configurationId, cancellationToken);

        var userIdSet = users.Select(u => u.Id).ToHashSet();

        var projectedTasks = await _db.Tasks
            .AsNoTracking()
            .Where(t => t.Assignments.Any(a => userIdSet.Contains(a.AssignedUserId)))
            .Where(t => (t.CreatedAt >= normalizedStart && t.CreatedAt <= normalizedEnd)
                     || ((t.UpdatedAt ?? t.CreatedAt) >= normalizedStart && (t.UpdatedAt ?? t.CreatedAt) <= normalizedEnd)
                     || t.Assignments.Any(a => userIdSet.Contains(a.AssignedUserId) && a.AssignedAt >= normalizedStart && a.AssignedAt <= normalizedEnd))
            .Select(t => new ProjectedKpiTask
            {
                Id = t.Id,
                Status = t.Status,
                CreatedAt = t.CreatedAt,
                UpdatedAt = t.UpdatedAt,
                Deadline = t.Deadline,
                RevisedDeadline = t.RevisedDeadline,
                PushBackComment = t.PushBackComment,
                CancellationReason = t.CancellationReason,
                HasAttachments = t.Attachments.Any(),
                Assignments = t.Assignments
                    .Where(a => userIdSet.Contains(a.AssignedUserId))
                    .Select(a => new ProjectedKpiAssignment
                    {
                        AssignedUserId = a.AssignedUserId,
                        AssignedAt = a.AssignedAt
                    })
                    .ToList()
            })
            .ToListAsync(cancellationToken);

        var (reworkTaskIds, holdIntervals) = await LoadStatusHistoryAsync(projectedTasks, cancellationToken);

        var tasksByUser = new Dictionary<Guid, List<ProjectedKpiTask>>(users.Count);
        foreach (var task in projectedTasks)
        {
            foreach (var uid in task.Assignments.Select(a => a.AssignedUserId).Distinct())
            {
                if (!tasksByUser.TryGetValue(uid, out var list))
                {
                    list = new List<ProjectedKpiTask>();
                    tasksByUser[uid] = list;
                }
                list.Add(task);
            }
        }

        var results = new List<EmployeeKpiEvaluationResultDTO>(users.Count);
        foreach (var user in users)
        {
            var userTasks = tasksByUser.TryGetValue(user.Id, out var list)
                ? (IReadOnlyList<ProjectedKpiTask>)list
                : Array.Empty<ProjectedKpiTask>();
            var userConfig = ResolveConfigurationInMemory(user.DepartmentId, user.Role, activeConfigs, defaultSeed, configurationId);
            results.Add(CalculateFromProjectedTasks(user, userTasks, reworkTaskIds, normalizedStart, normalizedEnd, userConfig, holdIntervals));
        }

        return results;
    }

    private sealed class ProjectedKpiUser
    {
        public Guid Id { get; init; }
        public string FirstName { get; init; } = string.Empty;
        public string LastName { get; init; } = string.Empty;
        public string? EmployeeNumber { get; init; }
        public Guid? DepartmentId { get; init; }
        public string? DepartmentName { get; init; }
        public string? JobPositionTitle { get; init; }
        public UserRole Role { get; init; }
        public DateTime? HireDate { get; init; }
    }

    private sealed class ProjectedKpiTask
    {
        public Guid Id { get; init; }
        public Backend.Models.Enums.TaskStatus Status { get; init; }
        public DateTime CreatedAt { get; init; }
        public DateTime? UpdatedAt { get; init; }
        public DateTime Deadline { get; init; }
        public DateTime? RevisedDeadline { get; init; }
        public string? PushBackComment { get; init; }
        public string? CancellationReason { get; init; }
        public bool HasAttachments { get; init; }
        public List<ProjectedKpiAssignment> Assignments { get; init; } = new();
    }

    private sealed class ProjectedKpiAssignment
    {
        public Guid AssignedUserId { get; init; }
        public DateTime AssignedAt { get; init; }
    }

    private static string EvaluateThreshold(double actualValue, KpiItem item)
    {
        if (item.IsLowerBetter)
        {
            if (actualValue <= item.GreenThreshold)
                return "Green";
            if (actualValue <= item.AmberThreshold)
                return "Amber";
            return "Red";
        }

        if (actualValue >= item.GreenThreshold)
            return "Green";
        if (actualValue >= item.AmberThreshold)
            return "Amber";
        return "Red";
    }

    /// <summary>
    /// FR-060: percentage KPIs use their value directly; time-based (lower-is-better) KPIs use
    /// target / actual capped at 100% and score 0 when nothing was completed; other KPIs use actual / target.
    /// </summary>
    private static double CalculateWeightedScore(double actualValue, KpiItem item, int completedCount)
    {
        if (item.Weight <= 0) return 0.0;

        if (item.IsLowerBetter)
        {
            if (completedCount == 0 || item.TargetValue <= 0) return 0.0;
            if (actualValue <= item.TargetValue) return item.Weight;
            return Math.Round(Math.Min(1.0, item.TargetValue / actualValue) * item.Weight, 2);
        }

        if (string.Equals(item.Unit, "%", StringComparison.Ordinal))
        {
            return Math.Round(Math.Clamp(actualValue, 0.0, 100.0) / 100.0 * item.Weight, 2);
        }

        if (item.TargetValue <= 0) return 0.0;
        return Math.Round(Math.Min(1.0, Math.Max(0.0, actualValue / item.TargetValue)) * item.Weight, 2);
    }

    public static string DetermineOverallRating(
        List<KpiMetricValueDTO> metrics,
        double overallScore,
        int totalAssigned,
        double greenThreshold = 85.0,
        double amberThreshold = 70.0)
    {
        if (totalAssigned == 0) return "Amber";

        if (metrics.Any(m => m.Rating == "Red") || overallScore < amberThreshold)
            return "Red";

        if (metrics.Any(m => m.Rating == "Amber") || overallScore < greenThreshold)
            return "Amber";

        return "Green";
    }

    public static KpiConfiguration CreateDefaultFallbackConfiguration()
    {
        return new KpiConfiguration
        {
            Id = KpiDefaultSeeder.DefaultConfigurationId,
            Title = "Default Logistics Operations KPI",
            Description = "Standard prospective evaluation configuration containing the 4 canonical logistics KPIs.",
            IsActive = true,
            EffectiveStartDate = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc),
            OverallGreenThreshold = 85.0,
            OverallAmberThreshold = 70.0,
            OverallRedThreshold = 60.0,
            Items = new List<KpiItem>
            {
                new()
                {
                    Id = KpiDefaultSeeder.DefaultOtifItemId,
                    MetricCode = "OTIF",
                    Name = "On-Time In-Full Rate",
                    Weight = 25.0,
                    Unit = "%",
                    TargetValue = 95.0,
                    GreenThreshold = 90.0,
                    AmberThreshold = 75.0,
                    RedThreshold = 60.0,
                    IsLowerBetter = false,
                    Order = 1
                },
                new()
                {
                    Id = KpiDefaultSeeder.DefaultAccuracyItemId,
                    MetricCode = "ORDER_ACCURACY",
                    Name = "Order Accuracy Rate",
                    Weight = 25.0,
                    Unit = "%",
                    TargetValue = 98.0,
                    GreenThreshold = 95.0,
                    AmberThreshold = 85.0,
                    RedThreshold = 70.0,
                    IsLowerBetter = false,
                    Order = 2
                },
                new()
                {
                    Id = KpiDefaultSeeder.DefaultCompletionItemId,
                    MetricCode = "COMPLETION_RATE",
                    Name = "Task Completion Rate",
                    Weight = 25.0,
                    Unit = "%",
                    TargetValue = 95.0,
                    GreenThreshold = 90.0,
                    AmberThreshold = 80.0,
                    RedThreshold = 70.0,
                    IsLowerBetter = false,
                    Order = 3
                },
                new()
                {
                    Id = KpiDefaultSeeder.DefaultAhtItemId,
                    MetricCode = "AHT",
                    Name = "Average Handling Time",
                    Weight = 25.0,
                    Unit = "hours",
                    TargetValue = 4.0,
                    GreenThreshold = 4.0,
                    AmberThreshold = 8.0,
                    RedThreshold = 12.0,
                    IsLowerBetter = true,
                    Order = 4
                }
            }
        };
    }

    #endregion
}
