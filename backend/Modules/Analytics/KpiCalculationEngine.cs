using Microsoft.EntityFrameworkCore;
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

    public KpiCalculationEngine(
        AppDbContext db,
        ILogger<KpiCalculationEngine> logger,
        ISafeFormulaParser? formulaParser = null,
        IKpiVariableRegistry? variableRegistry = null)
    {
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
        var normalizedStart = DateTime.SpecifyKind(startDate, DateTimeKind.Utc);
        var normalizedEnd = DateTime.SpecifyKind(endDate, DateTimeKind.Utc);

        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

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

        // Fetch rework audit logs for completed tasks
        var completedTaskIds = projectedTasks
            .Where(t => t.Status == Backend.Models.Enums.TaskStatus.Completed)
            .Select(t => t.Id)
            .ToList();

        var reworkTaskIds = new HashSet<Guid>();
        if (completedTaskIds.Count > 0)
        {
            var reworkLogs = await _db.AuditLogs
                .AsNoTracking()
                .Where(a => a.TargetEntity == "Task"
                    && a.TargetEntityId.HasValue
                    && completedTaskIds.Contains(a.TargetEntityId.Value)
                    && a.ActionType == AuditActionType.StatusChange
                    && ((a.OldValue == "DonePendingReview" && a.NewValue == "InProgress")
                        || (a.Description != null && a.Description.Contains("rework"))))
                .Select(a => a.TargetEntityId!.Value)
                .Distinct()
                .ToListAsync(cancellationToken);

            foreach (var id in reworkLogs)
            {
                reworkTaskIds.Add(id);
            }
        }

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
                Role = user.Role
            },
            projectedTasks,
            reworkTaskIds,
            normalizedStart,
            normalizedEnd,
            configuration);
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
            Role = employee.Role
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
        IReadOnlyList<ProjectedKpiTask> tasks,
        IReadOnlySet<Guid> reworkTaskIds,
        DateTime startDate,
        DateTime endDate,
        KpiConfiguration? configuration = null)
    {
        var config = configuration ?? CreateDefaultFallbackConfiguration();

        int totalAssigned = tasks.Count;
        var completedTasks = tasks.Where(t => t.Status == Backend.Models.Enums.TaskStatus.Completed).ToList();
        int completedCount = completedTasks.Count;

        int onTimeCount = 0;
        int inFullCount = 0;
        int otifCount = 0;
        int reworkCount = 0;
        double totalHandlingHours = 0.0;

        foreach (var task in completedTasks)
        {
            var completionTime = task.UpdatedAt ?? task.CreatedAt;
            var effectiveDeadline = task.RevisedDeadline ?? task.Deadline;
            bool isOnTime = completionTime <= effectiveDeadline;
            if (isOnTime) onTimeCount++;

            bool isInFull = task.HasAttachments;
            if (isInFull) inFullCount++;

            if (isOnTime && isInFull) otifCount++;

            bool hasRework = reworkTaskIds.Contains(task.Id) || !string.IsNullOrWhiteSpace(task.PushBackComment);
            if (hasRework) reworkCount++;

            var assignment = task.Assignments.FirstOrDefault(a => a.AssignedUserId == employee.Id);
            var startTime = assignment?.AssignedAt ?? task.CreatedAt;
            var endTime = task.UpdatedAt ?? task.CreatedAt;
            if (endTime < startTime) endTime = startTime;

            totalHandlingHours += (endTime - startTime).TotalHours;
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
        var normalizedStart = DateTime.SpecifyKind(startDate, DateTimeKind.Utc);
        var normalizedEnd = DateTime.SpecifyKind(endDate, DateTimeKind.Utc);

        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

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
                Role = u.Role
            })
            .ToListAsync(cancellationToken);

        var employeeEvaluations = await EvaluateEmployeesBatchAsync(
            userList,
            normalizedStart,
            normalizedEnd,
            configurationId,
            cancellationToken);

        var config = await ResolveConfigurationForScopeAsync(departmentId, roleFilter, normalizedStart, normalizedEnd, configurationId, cancellationToken);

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
        var normalizedStart = DateTime.SpecifyKind(startDate, DateTimeKind.Utc);
        var normalizedEnd = DateTime.SpecifyKind(endDate, DateTimeKind.Utc);

        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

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
                    Role = u.Role
                })
                .ToListAsync(cancellationToken);
        }

        var memberEvaluations = await EvaluateEmployeesBatchAsync(
            userList,
            normalizedStart,
            normalizedEnd,
            configurationId,
            cancellationToken);

        var config = await ResolveConfigurationForScopeAsync(team.DepartmentId, roleFilter, normalizedStart, normalizedEnd, configurationId, cancellationToken);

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
        var normalizedStart = DateTime.SpecifyKind(startDate, DateTimeKind.Utc);
        var normalizedEnd = DateTime.SpecifyKind(endDate, DateTimeKind.Utc);

        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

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
                RoleFilter = roleFilter?.ToString(),
                ConfigurationId = teamResult.ConfigurationId,
                ConfigurationTitle = teamResult.ConfigurationTitle,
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
                RoleFilter = roleFilter?.ToString(),
                ConfigurationId = deptResult.ConfigurationId,
                ConfigurationTitle = deptResult.ConfigurationTitle,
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
                    Role = u.Role
                })
                .ToListAsync(cancellationToken)
            : new List<ProjectedKpiUser>();

        var (loadedConfigs, defaultSeedConfig) = await LoadConfigurationsAsync(normalizedStart, normalizedEnd, configurationId, cancellationToken);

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
            var deptConfig = ResolveConfigurationForScopeInMemory(dept.Id, roleFilter, loadedConfigs, defaultSeedConfig);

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

        var config = ResolveConfigurationForScopeInMemory(null, roleFilter, loadedConfigs, defaultSeedConfig);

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

        double avgEmpScore = allEmployeeEvaluations.Count > 0
            ? Math.Round(allEmployeeEvaluations.Average(e => e.OverallScore), 2)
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

        double avgEmployeeScore = employeeEvaluations.Count > 0
            ? Math.Round(employeeEvaluations.Average(e => e.OverallScore), 2)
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

        double avgEmployeeScore = memberEvaluations.Count > 0
            ? Math.Round(memberEvaluations.Average(e => e.OverallScore), 2)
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
            double weightedScore = CalculateWeightedScore(actualValue, item);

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
        if (configurationId.HasValue)
        {
            var specified = await _db.KpiConfigurations
                .AsNoTracking()
                .Include(c => c.Items)
                .FirstOrDefaultAsync(c => c.Id == configurationId.Value, cancellationToken);

            if (specified != null)
            {
                return (new List<KpiConfiguration> { specified }, specified);
            }
        }

        var activeConfigs = await _db.KpiConfigurations
            .AsNoTracking()
            .Include(c => c.Items)
            .Where(c => c.IsActive && c.EffectiveStartDate <= endDate && (c.EffectiveEndDate == null || c.EffectiveEndDate >= startDate))
            .OrderByDescending(c => c.EffectiveStartDate)
            .ToListAsync(cancellationToken);

        var defaultSeed = activeConfigs.FirstOrDefault(c => c.Id == KpiDefaultSeeder.DefaultConfigurationId)
            ?? await _db.KpiConfigurations
                .AsNoTracking()
                .Include(c => c.Items)
                .FirstOrDefaultAsync(c => c.Id == KpiDefaultSeeder.DefaultConfigurationId, cancellationToken);

        return (activeConfigs, defaultSeed);
    }

    private KpiConfiguration ResolveConfigurationInMemory(
        Guid? departmentId,
        UserRole role,
        List<KpiConfiguration> activeConfigs,
        KpiConfiguration? defaultSeed,
        Guid? configurationId = null)
    {
        if (configurationId.HasValue)
        {
            var specified = activeConfigs.FirstOrDefault(c => c.Id == configurationId.Value);
            if (specified != null) return specified;
        }

        var userRoleStr = role.ToString();

        var matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.Equals(c.TargetRole, userRoleStr, StringComparison.OrdinalIgnoreCase))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId && string.IsNullOrEmpty(c.TargetRole))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.Equals(c.TargetRole, userRoleStr, StringComparison.OrdinalIgnoreCase))
            ?? activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.IsNullOrEmpty(c.TargetRole));

        return matched ?? defaultSeed ?? CreateDefaultFallbackConfiguration();
    }

    private KpiConfiguration ResolveConfigurationForScopeInMemory(
        Guid? departmentId,
        UserRole? roleFilter,
        List<KpiConfiguration> activeConfigs,
        KpiConfiguration? defaultSeed,
        Guid? configurationId = null)
    {
        if (configurationId.HasValue)
        {
            var specified = activeConfigs.FirstOrDefault(c => c.Id == configurationId.Value);
            if (specified != null) return specified;
        }

        var roleStr = roleFilter?.ToString();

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

        var completedTaskIds = projectedTasks
            .Where(t => t.Status == Backend.Models.Enums.TaskStatus.Completed)
            .Select(t => t.Id)
            .Distinct()
            .ToList();

        var reworkTaskIds = new HashSet<Guid>();
        if (completedTaskIds.Count > 0)
        {
            var reworkLogs = await _db.AuditLogs
                .AsNoTracking()
                .Where(a => a.TargetEntity == "Task"
                    && a.TargetEntityId.HasValue
                    && completedTaskIds.Contains(a.TargetEntityId.Value)
                    && a.ActionType == AuditActionType.StatusChange
                    && ((a.OldValue == "DonePendingReview" && a.NewValue == "InProgress")
                        || (a.Description != null && a.Description.Contains("rework"))))
                .Select(a => a.TargetEntityId!.Value)
                .Distinct()
                .ToListAsync(cancellationToken);

            foreach (var id in reworkLogs)
            {
                reworkTaskIds.Add(id);
            }
        }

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
            results.Add(CalculateFromProjectedTasks(user, userTasks, reworkTaskIds, normalizedStart, normalizedEnd, userConfig));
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
        public bool HasAttachments { get; init; }
        public List<ProjectedKpiAssignment> Assignments { get; init; } = new();
    }

    private sealed class ProjectedKpiAssignment
    {
        public Guid AssignedUserId { get; init; }
        public DateTime AssignedAt { get; init; }
    }

    private async System.Threading.Tasks.Task<KpiConfiguration> ResolveConfigurationForScopeAsync(
        Guid? departmentId,
        UserRole? roleFilter,
        DateTime startDate,
        DateTime endDate,
        Guid? configurationId,
        CancellationToken cancellationToken)
    {
        if (configurationId.HasValue)
        {
            var specified = await _db.KpiConfigurations
                .Include(c => c.Items)
                .FirstOrDefaultAsync(c => c.Id == configurationId.Value, cancellationToken);

            if (specified != null) return specified;
        }

        var targetRoleStr = roleFilter?.ToString();

        var activeConfigs = await _db.KpiConfigurations
            .Include(c => c.Items)
            .Where(c => c.IsActive && c.EffectiveStartDate <= endDate && (c.EffectiveEndDate == null || c.EffectiveEndDate >= startDate))
            .OrderByDescending(c => c.EffectiveStartDate)
            .ToListAsync(cancellationToken);

        KpiConfiguration? matched = null;
        if (departmentId.HasValue && !string.IsNullOrWhiteSpace(targetRoleStr))
        {
            matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId.Value && string.Equals(c.TargetRole, targetRoleStr, StringComparison.OrdinalIgnoreCase));
        }

        if (matched == null && departmentId.HasValue)
        {
            matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == departmentId.Value && string.IsNullOrEmpty(c.TargetRole));
        }

        if (matched == null && !string.IsNullOrWhiteSpace(targetRoleStr))
        {
            matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.Equals(c.TargetRole, targetRoleStr, StringComparison.OrdinalIgnoreCase));
        }

        if (matched == null)
        {
            matched = activeConfigs.FirstOrDefault(c => c.DepartmentId == null && string.IsNullOrEmpty(c.TargetRole));
        }

        if (matched != null) return matched;

        var defaultSeed = await _db.KpiConfigurations
            .Include(c => c.Items)
            .FirstOrDefaultAsync(c => c.Id == KpiDefaultSeeder.DefaultConfigurationId, cancellationToken);

        return defaultSeed ?? CreateDefaultFallbackConfiguration();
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

    private static double CalculateWeightedScore(double actualValue, KpiItem item)
    {
        if (item.TargetValue <= 0 || item.Weight <= 0) return 0.0;

        if (item.IsLowerBetter)
        {
            if (actualValue <= 0) return item.Weight;
            if (actualValue <= item.TargetValue) return item.Weight;
            double ratio = Math.Max(0.0, item.TargetValue / actualValue);
            return Math.Round(Math.Min(1.0, ratio) * item.Weight, 2);
        }
        else
        {
            double ratio = Math.Max(0.0, actualValue / item.TargetValue);
            return Math.Round(Math.Min(1.0, ratio) * item.Weight, 2);
        }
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
