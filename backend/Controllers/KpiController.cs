using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Modules.Analytics;
using Backend.Models.Enums;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.TaskManagement;

namespace Backend.Controllers;

[ApiController]
[Route("api/kpi")]
[Authorize]
public class KpiController : ControllerBase
{
    private readonly IKpiCalculationEngine _kpiCalculationEngine;
    private readonly AppDbContext _db;
    private readonly ILogger<KpiController> _logger;
    private readonly ISafeFormulaParser _safeFormulaParser;
    private readonly IKpiVariableRegistry _variableRegistry;
    private readonly IKpiExportService _kpiExportService;
    private readonly IAuditLogService _auditLogService;
    private readonly IMemoryCache? _memoryCache;

    private const string AuditTargetEntity = "KpiConfiguration";
    private const string AuditModule = "KpiConfiguration";

    public KpiController(
        IKpiCalculationEngine kpiCalculationEngine,
        AppDbContext db,
        ILogger<KpiController> logger,
        ISafeFormulaParser? safeFormulaParser = null,
        IKpiVariableRegistry? variableRegistry = null,
        IKpiExportService? kpiExportService = null,
        IAuditLogService? auditLogService = null,
        IMemoryCache? memoryCache = null)
    {
        _kpiCalculationEngine = kpiCalculationEngine;
        _db = db;
        _logger = logger;
        _safeFormulaParser = safeFormulaParser ?? new SafeFormulaParser();
        _variableRegistry = variableRegistry ?? new KpiVariableRegistry();
        _kpiExportService = kpiExportService ?? new KpiExportService();
        _auditLogService = auditLogService ?? new AuditLogService(db, NullLogger<AuditLogService>.Instance);
        _memoryCache = memoryCache;
    }

    #region Evaluation Endpoints

    /// <summary>
    /// Evaluates KPI metrics for a specified employee over a timeframe using query parameters.
    /// </summary>
    [HttpGet("evaluate")]
    public async Task<IActionResult> EvaluateEmployeeKpi(
        [FromQuery] KpiEvaluationRequestDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null || !request.EmployeeId.HasValue || request.EmployeeId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure("Employee ID is required."));
        }

        if (!CanAccessEmployeeData(request.EmployeeId.Value))
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(
                "Forbidden: You do not have permission to view another employee's KPI evaluation."));
        }

        var endDate = request.EndDate ?? DateTime.UtcNow;
        var startDate = request.StartDate ?? endDate.AddDays(-30);

        try
        {
            var result = await _kpiCalculationEngine.CalculateEmployeeKpiAsync(
                request.EmployeeId.Value,
                startDate,
                endDate,
                request.ConfigurationId,
                cancellationToken);

            return Ok(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Success(
                result,
                "Employee KPI evaluation calculated successfully."));
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Employee not found for KPI evaluation: {EmployeeId}", request.EmployeeId);
            return NotFound(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (ArgumentException ex)
        {
            _logger.LogWarning(ex, "Invalid argument for KPI evaluation: {Message}", ex.Message);
            return BadRequest(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error evaluating KPI for employee {EmployeeId}", request.EmployeeId);
            return StatusCode(500, ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(
                "An unexpected error occurred while calculating KPI evaluation."));
        }
    }

    /// <summary>
    /// Evaluates KPI metrics for a specified employee over a timeframe using route parameter.
    /// </summary>
    [HttpGet("evaluate/{employeeId:guid}")]
    [HttpGet("employee/{employeeId:guid}")]
    public async Task<IActionResult> EvaluateEmployeeKpiByRoute(
        [FromRoute] Guid employeeId,
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var request = new KpiEvaluationRequestDTO
        {
            EmployeeId = employeeId,
            StartDate = startDate,
            EndDate = endDate,
            ConfigurationId = configurationId
        };

        return await EvaluateEmployeeKpi(request, cancellationToken);
    }

    /// <summary>
    /// Retrieves the KPI scorecard for the authenticated employee over a timeframe.
    /// </summary>
    [HttpGet("my-scorecard")]
    [HttpGet("scorecard")]
    public async Task<IActionResult> GetMyScorecard(
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        var currentUserId = GetCurrentUserId();
        if (!currentUserId.HasValue)
        {
            return Unauthorized(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure("User is not authenticated."));
        }

        var endDateResolved = endDate ?? DateTime.UtcNow;
        var startDateResolved = startDate ?? endDateResolved.AddDays(-30);
        if (startDateResolved > endDateResolved)
        {
            (startDateResolved, endDateResolved) = (endDateResolved, startDateResolved);
        }

        try
        {
            var result = await _kpiCalculationEngine.CalculateEmployeeKpiAsync(
                currentUserId.Value,
                startDateResolved,
                endDateResolved,
                configurationId,
                cancellationToken);

            return Ok(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Success(
                result,
                "Employee scorecard retrieved successfully."));
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Employee not found for scorecard: {EmployeeId}", currentUserId);
            return NotFound(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving scorecard for employee {EmployeeId}", currentUserId);
            return StatusCode(500, ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(
                "An unexpected error occurred while retrieving employee scorecard."));
        }
    }

    /// <summary>
    /// Retrieves the KPI scorecard for a specific employee (requires Manager role or self-access).
    /// </summary>
    [HttpGet("scorecard/{employeeId:guid}")]
    public async Task<IActionResult> GetEmployeeScorecard(
        [FromRoute] Guid employeeId,
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        if (employeeId == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure("Employee ID is required."));
        }

        if (!CanAccessEmployeeData(employeeId))
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponseDTO<EmployeeKpiEvaluationResultDTO>.Failure(
                "Forbidden: You do not have permission to view another employee's KPI scorecard."));
        }

        return await EvaluateEmployeeKpiByRoute(employeeId, startDate, endDate, configurationId, cancellationToken);
    }

    /// <summary>
    /// Exports an employee's scorecard to PDF or Excel.
    /// Employees below Coordinator may only export their own scorecard.
    /// </summary>
    [HttpGet("export/scorecard")]
    [HttpGet("scorecard/export")]
    public async Task<IActionResult> ExportEmployeeScorecard(
        [FromQuery] Guid? employeeId = null,
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] Guid? configurationId = null,
        [FromQuery] string? format = "pdf",
        CancellationToken cancellationToken = default)
    {
        var targetEmployeeId = employeeId ?? GetCurrentUserId();
        if (!targetEmployeeId.HasValue || targetEmployeeId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Employee ID is required or user must be authenticated."));
        }

        if (!CanAccessEmployeeData(targetEmployeeId.Value))
        {
            return StatusCode(StatusCodes.Status403Forbidden, ApiResponseDTO<object>.Failure(
                "Forbidden: You do not have permission to export another employee's KPI scorecard."));
        }

        var endDateResolved = endDate ?? DateTime.UtcNow;
        var startDateResolved = startDate ?? endDateResolved.AddDays(-30);
        if (startDateResolved > endDateResolved)
        {
            (startDateResolved, endDateResolved) = (endDateResolved, startDateResolved);
        }

        try
        {
            var scorecard = await _kpiCalculationEngine.CalculateEmployeeKpiAsync(
                targetEmployeeId.Value,
                startDateResolved,
                endDateResolved,
                configurationId,
                cancellationToken);

            var exportFormat = (format ?? "pdf").Trim().ToLowerInvariant();
            var sanitizedName = SanitizeFileName(scorecard.EmployeeName);
            var dateSuffix = DateTime.UtcNow.ToString("yyyyMMdd");

            if (exportFormat is not ("pdf" or "excel" or "xlsx"))
            {
                return BadRequest(ApiResponseDTO<object>.Failure("Invalid export format. Supported formats are 'pdf' and 'excel'."));
            }

            var fileBytes = exportFormat == "pdf"
                ? _kpiExportService.ExportEmployeeScorecardPdf(scorecard)
                : _kpiExportService.ExportEmployeeScorecardExcel(scorecard);

            await _auditLogService.LogAsync(
                GetCurrentUserId(),
                AuditActionType.Export,
                "KpiScorecard",
                scorecard.EmployeeId,
                GetIpAddress(),
                $"Exported KPI scorecard ({exportFormat}) for {scorecard.EmployeeName} ({startDateResolved:yyyy-MM-dd} to {endDateResolved:yyyy-MM-dd}, config v{scorecard.ConfigurationVersion?.ToString() ?? "n/a"})",
                AuditModule);

            return exportFormat == "pdf"
                ? File(fileBytes, "application/pdf", $"Scorecard_{sanitizedName}_{dateSuffix}.pdf")
                : File(fileBytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"Scorecard_{sanitizedName}_{dateSuffix}.xlsx");
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Employee not found for scorecard export: {EmployeeId}", targetEmployeeId);
            return NotFound(ApiResponseDTO<object>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error exporting scorecard for employee {EmployeeId}", targetEmployeeId);
            return StatusCode(500, ApiResponseDTO<object>.Failure(
                "An unexpected error occurred while generating scorecard export."));
        }
    }

    /// <summary>
    /// Exports hierarchical scope KPI results to PDF or Excel (Coordinator and Manager).
    /// </summary>
    [HttpGet("export/scope")]
    [HttpGet("scope/export")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> ExportHierarchyScope(
        [FromQuery] KpiScopeFilterDTO? filter = null,
        [FromQuery] string? format = "pdf",
        CancellationToken cancellationToken = default)
    {
        filter ??= new KpiScopeFilterDTO();

        var (roleValid, parsedRole, roleError) = TryParseRole(filter.Role);
        if (!roleValid)
        {
            return BadRequest(ApiResponseDTO<object>.Failure(roleError!));
        }

        var endDate = filter.EndDate ?? DateTime.UtcNow;
        var startDate = filter.StartDate ?? endDate.AddDays(-30);
        if (startDate > endDate)
        {
            (startDate, endDate) = (endDate, startDate);
        }

        try
        {
            KpiHierarchyScopeResultDTO scopeResult;

            if (filter.EmployeeId.HasValue)
            {
                var empResult = await _kpiCalculationEngine.CalculateEmployeeKpiAsync(
                    filter.EmployeeId.Value,
                    startDate,
                    endDate,
                    filter.ConfigurationId,
                    cancellationToken);

                scopeResult = new KpiHierarchyScopeResultDTO
                {
                    ScopeLevel = "Employee",
                    ScopeId = empResult.EmployeeId,
                    ScopeName = empResult.EmployeeName,
                    ParentScopeId = empResult.DepartmentId,
                    ParentScopeName = empResult.DepartmentName,
                    PeriodStart = empResult.PeriodStart,
                    PeriodEnd = empResult.PeriodEnd,
                    RoleFilter = parsedRole?.ToString() ?? empResult.Role,
                    ConfigurationId = empResult.ConfigurationId,
                    ConfigurationTitle = empResult.ConfigurationTitle,
                    ConfigurationVersion = empResult.ConfigurationVersion,
                    TotalDepartments = empResult.DepartmentId.HasValue ? 1 : 0,
                    TotalTeams = 0,
                    TotalEmployees = 1,
                    TotalAssignedTasks = empResult.TotalAssignedTasks,
                    CompletedTasksCount = empResult.CompletedTasksCount,
                    OnTimeTasksCount = empResult.OnTimeTasksCount,
                    InFullTasksCount = empResult.InFullTasksCount,
                    OtifTasksCount = empResult.OtifTasksCount,
                    ReworkTasksCount = empResult.ReworkTasksCount,
                    AccurateTasksCount = empResult.AccurateTasksCount,
                    TotalHandlingHours = empResult.TotalHandlingHours,
                    OverallScore = empResult.OverallScore,
                    AverageEmployeeScore = empResult.OverallScore,
                    OverallRating = empResult.OverallRating,
                    Metrics = empResult.Metrics,
                    Employees = new List<EmployeeKpiEvaluationResultDTO> { empResult }
                };
            }
            else
            {
                scopeResult = await _kpiCalculationEngine.CalculateHierarchicalScopeAsync(
                    filter.DepartmentId,
                    filter.TeamId,
                    startDate,
                    endDate,
                    parsedRole,
                    filter.ConfigurationId,
                    cancellationToken);
            }

            var exportFormat = (format ?? "pdf").Trim().ToLowerInvariant();
            var dateSuffix = DateTime.UtcNow.ToString("yyyyMMdd");
            var safeScope = SanitizeFileName($"{scopeResult.ScopeLevel}_{scopeResult.ScopeName}");

            if (exportFormat is not ("pdf" or "excel" or "xlsx"))
            {
                return BadRequest(ApiResponseDTO<object>.Failure("Invalid export format. Supported formats are 'pdf' and 'excel'."));
            }

            var fileBytes = exportFormat == "pdf"
                ? _kpiExportService.ExportHierarchyScopePdf(scopeResult)
                : _kpiExportService.ExportHierarchyScopeExcel(scopeResult);

            await _auditLogService.LogAsync(
                GetCurrentUserId(),
                AuditActionType.Export,
                "KpiScope",
                scopeResult.ScopeId,
                GetIpAddress(),
                $"Exported KPI {scopeResult.ScopeLevel} scope '{scopeResult.ScopeName}' ({exportFormat}) for {startDate:yyyy-MM-dd} to {endDate:yyyy-MM-dd}",
                AuditModule);

            return exportFormat == "pdf"
                ? File(fileBytes, "application/pdf", $"KpiScope_{safeScope}_{dateSuffix}.pdf")
                : File(fileBytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", $"KpiScope_{safeScope}_{dateSuffix}.xlsx");
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Entity not found for scope export.");
            return NotFound(ApiResponseDTO<object>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error generating scope export.");
            return StatusCode(500, ApiResponseDTO<object>.Failure(
                "An unexpected error occurred while generating scope export."));
        }
    }

    /// <summary>
    /// Evaluates KPI metrics hierarchically across Company, Department, Team, or Employee scope with optional role and timeframe filters.
    /// </summary>
    [HttpGet("scope")]
    [HttpGet("hierarchy")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> EvaluateHierarchicalScope(
        [FromQuery] KpiScopeFilterDTO? filter = null,
        CancellationToken cancellationToken = default)
    {
        filter ??= new KpiScopeFilterDTO();

        if (filter.DepartmentId.HasValue && filter.DepartmentId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure("Department ID cannot be an empty GUID."));
        }

        if (filter.TeamId.HasValue && filter.TeamId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure("Team ID cannot be an empty GUID."));
        }

        if (filter.EmployeeId.HasValue && filter.EmployeeId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure("Employee ID cannot be an empty GUID."));
        }

        var (roleValid, parsedRole, roleError) = TryParseRole(filter.Role);
        if (!roleValid)
        {
            return BadRequest(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure(roleError!));
        }

        var endDate = filter.EndDate ?? DateTime.UtcNow;
        var startDate = filter.StartDate ?? endDate.AddDays(-30);
        if (startDate > endDate)
        {
            (startDate, endDate) = (endDate, startDate);
        }

        try
        {
            if (filter.EmployeeId.HasValue)
            {
                var empResult = await _kpiCalculationEngine.CalculateEmployeeKpiAsync(
                    filter.EmployeeId.Value,
                    startDate,
                    endDate,
                    filter.ConfigurationId,
                    cancellationToken);

                var scopeResult = new KpiHierarchyScopeResultDTO
                {
                    ScopeLevel = "Employee",
                    ScopeId = empResult.EmployeeId,
                    ScopeName = empResult.EmployeeName,
                    ParentScopeId = empResult.DepartmentId,
                    ParentScopeName = empResult.DepartmentName,
                    PeriodStart = empResult.PeriodStart,
                    PeriodEnd = empResult.PeriodEnd,
                    RoleFilter = parsedRole?.ToString() ?? empResult.Role,
                    ConfigurationId = empResult.ConfigurationId,
                    ConfigurationTitle = empResult.ConfigurationTitle,
                    ConfigurationVersion = empResult.ConfigurationVersion,
                    TotalDepartments = empResult.DepartmentId.HasValue ? 1 : 0,
                    TotalTeams = 0,
                    TotalEmployees = 1,
                    TotalAssignedTasks = empResult.TotalAssignedTasks,
                    CompletedTasksCount = empResult.CompletedTasksCount,
                    OnTimeTasksCount = empResult.OnTimeTasksCount,
                    InFullTasksCount = empResult.InFullTasksCount,
                    OtifTasksCount = empResult.OtifTasksCount,
                    ReworkTasksCount = empResult.ReworkTasksCount,
                    AccurateTasksCount = empResult.AccurateTasksCount,
                    TotalHandlingHours = empResult.TotalHandlingHours,
                    OverallScore = empResult.OverallScore,
                    AverageEmployeeScore = empResult.OverallScore,
                    OverallRating = empResult.OverallRating,
                    Metrics = empResult.Metrics,
                    Employees = new List<EmployeeKpiEvaluationResultDTO> { empResult }
                };

                return Ok(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Success(
                    scopeResult,
                    "Hierarchical KPI evaluation calculated successfully."));
            }

            var result = await _kpiCalculationEngine.CalculateHierarchicalScopeAsync(
                filter.DepartmentId,
                filter.TeamId,
                startDate,
                endDate,
                parsedRole,
                filter.ConfigurationId,
                cancellationToken);

            return Ok(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Success(
                result,
                "Hierarchical KPI evaluation calculated successfully."));
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Scope target not found for KPI evaluation: {Message}", ex.Message);
            return NotFound(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure(ex.Message));
        }
        catch (ArgumentException ex)
        {
            _logger.LogWarning(ex, "Invalid argument for KPI scope evaluation: {Message}", ex.Message);
            return BadRequest(ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error evaluating KPI scope hierarchy.");
            return StatusCode(500, ApiResponseDTO<KpiHierarchyScopeResultDTO>.Failure(
                "An unexpected error occurred while calculating hierarchical KPI evaluation."));
        }
    }

    /// <summary>
    /// Evaluates KPI metrics aggregated for a specific department with optional role, timeframe, and configuration filters.
    /// </summary>
    [HttpGet("department/{departmentId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> EvaluateDepartmentKpi(
        [FromRoute] Guid departmentId,
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] string? role = null,
        [FromQuery] Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        if (departmentId == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Failure("Department ID is required."));
        }

        var (roleValid, parsedRole, roleError) = TryParseRole(role);
        if (!roleValid)
        {
            return BadRequest(ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Failure(roleError!));
        }

        var normalizedEnd = endDate ?? DateTime.UtcNow;
        var normalizedStart = startDate ?? normalizedEnd.AddDays(-30);
        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

        try
        {
            var result = await _kpiCalculationEngine.CalculateDepartmentKpiAsync(
                departmentId,
                normalizedStart,
                normalizedEnd,
                parsedRole,
                configurationId,
                cancellationToken);

            return Ok(ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Success(
                result,
                "Department KPI evaluation calculated successfully."));
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Department not found for KPI evaluation: {DepartmentId}", departmentId);
            return NotFound(ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (ArgumentException ex)
        {
            _logger.LogWarning(ex, "Invalid argument for department KPI evaluation: {Message}", ex.Message);
            return BadRequest(ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error evaluating KPI for department {DepartmentId}", departmentId);
            return StatusCode(500, ApiResponseDTO<DepartmentKpiEvaluationResultDTO>.Failure(
                "An unexpected error occurred while calculating department KPI evaluation."));
        }
    }

    /// <summary>
    /// Evaluates KPI metrics aggregated for a specific team with optional role, timeframe, and configuration filters.
    /// </summary>
    [HttpGet("team/{teamId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> EvaluateTeamKpi(
        [FromRoute] Guid teamId,
        [FromQuery] DateTime? startDate = null,
        [FromQuery] DateTime? endDate = null,
        [FromQuery] string? role = null,
        [FromQuery] Guid? configurationId = null,
        CancellationToken cancellationToken = default)
    {
        if (teamId == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<TeamKpiEvaluationResultDTO>.Failure("Team ID is required."));
        }

        var (roleValid, parsedRole, roleError) = TryParseRole(role);
        if (!roleValid)
        {
            return BadRequest(ApiResponseDTO<TeamKpiEvaluationResultDTO>.Failure(roleError!));
        }

        var normalizedEnd = endDate ?? DateTime.UtcNow;
        var normalizedStart = startDate ?? normalizedEnd.AddDays(-30);
        if (normalizedStart > normalizedEnd)
        {
            (normalizedStart, normalizedEnd) = (normalizedEnd, normalizedStart);
        }

        try
        {
            var result = await _kpiCalculationEngine.CalculateTeamKpiAsync(
                teamId,
                normalizedStart,
                normalizedEnd,
                parsedRole,
                configurationId,
                cancellationToken);

            return Ok(ApiResponseDTO<TeamKpiEvaluationResultDTO>.Success(
                result,
                "Team KPI evaluation calculated successfully."));
        }
        catch (KeyNotFoundException ex)
        {
            _logger.LogWarning(ex, "Team not found for KPI evaluation: {TeamId}", teamId);
            return NotFound(ApiResponseDTO<TeamKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (ArgumentException ex)
        {
            _logger.LogWarning(ex, "Invalid argument for team KPI evaluation: {Message}", ex.Message);
            return BadRequest(ApiResponseDTO<TeamKpiEvaluationResultDTO>.Failure(ex.Message));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error evaluating KPI for team {TeamId}", teamId);
            return StatusCode(500, ApiResponseDTO<TeamKpiEvaluationResultDTO>.Failure(
                "An unexpected error occurred while calculating team KPI evaluation."));
        }
    }

    #endregion

    #region Reports Template Catalog

    /// <summary>
    /// Read-only KPI template catalog for the Reports template selector (Coordinator and above).
    /// Returns active, latest-version configurations (superseded parent versions excluded) plus the default
    /// seed, served from IMemoryCache (60s TTL, invalidated on every Manager write). Configuration CRUD stays
    /// ManagerOnly under GET /api/kpi/configurations (FR-063).
    /// </summary>
    [HttpGet("templates")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> GetReportTemplates(CancellationToken cancellationToken = default)
    {
        try
        {
            if (_memoryCache != null
                && _memoryCache.TryGetValue(KpiConfigurationCache.ReportTemplatesKey, out List<KpiReportTemplateOptionDTO>? cached)
                && cached != null)
            {
                return Ok(ApiResponseDTO<List<KpiReportTemplateOptionDTO>>.Success(
                    cached,
                    "KPI report templates retrieved successfully."));
            }

            var supersededIds = _db.KpiConfigurations
                .Where(c => c.IsActive && c.ParentConfigurationId != null)
                .Select(c => c.ParentConfigurationId!.Value);

            var templates = await _db.KpiConfigurations
                .AsNoTracking()
                .AsSplitQuery()
                .Where(c => c.IsActive || c.Id == KpiDefaultSeeder.DefaultConfigurationId)
                .Where(c => !supersededIds.Contains(c.Id))
                .OrderBy(c => c.Title)
                .ThenByDescending(c => c.VersionNumber)
                .Select(c => new KpiReportTemplateOptionDTO
                {
                    Id = c.Id,
                    Title = c.Title,
                    TargetRole = c.TargetRole,
                    DepartmentId = c.DepartmentId,
                    DepartmentName = c.Department != null ? c.Department.Name : null,
                    VersionNumber = c.VersionNumber,
                    EffectiveStartDate = c.EffectiveStartDate,
                    EffectiveEndDate = c.EffectiveEndDate,
                    IsActive = c.IsActive,
                    Metrics = c.Items
                        .OrderBy(i => i.Order)
                        .Select(i => new KpiReportTemplateMetricDTO
                        {
                            MetricCode = i.MetricCode,
                            Name = i.Name,
                            Unit = i.Unit,
                            Weight = i.Weight,
                            IsCustomFormula = i.IsCustomFormula || (i.CustomFormula != null && i.CustomFormula != ""),
                            CustomFormula = i.CustomFormula
                        })
                        .ToList()
                })
                .ToListAsync(cancellationToken);

            _memoryCache?.Set(KpiConfigurationCache.ReportTemplatesKey, templates, KpiConfigurationCache.Ttl);

            return Ok(ApiResponseDTO<List<KpiReportTemplateOptionDTO>>.Success(
                templates,
                "KPI report templates retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving KPI report templates.");
            return StatusCode(500, ApiResponseDTO<List<KpiReportTemplateOptionDTO>>.Failure(
                "An unexpected error occurred while retrieving KPI report templates."));
        }
    }

    #endregion

    #region Manager Configuration CRUD Endpoints

    /// <summary>
    /// Retrieves all KPI configurations with optional filtering by department, target role, or active status.
    /// </summary>
    [HttpGet("configurations")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> GetAllConfigurations(
        [FromQuery] Guid? departmentId = null,
        [FromQuery] string? targetRole = null,
        [FromQuery] bool? isActive = null,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var query = _db.KpiConfigurations.AsNoTracking();

            if (departmentId.HasValue)
            {
                query = query.Where(c => c.DepartmentId == departmentId.Value);
            }

            if (!string.IsNullOrWhiteSpace(targetRole))
            {
                var roleLower = targetRole.Trim().ToLower();
                query = query.Where(c => c.TargetRole != null && c.TargetRole.ToLower() == roleLower);
            }

            if (isActive.HasValue)
            {
                query = query.Where(c => c.IsActive == isActive.Value);
            }

            var result = await query
                .OrderByDescending(c => c.EffectiveStartDate)
                .ThenBy(c => c.Title)
                .AsSplitQuery()
                .Select(ResponseProjection)
                .ToListAsync(cancellationToken);

            return Ok(ApiResponseDTO<List<KpiConfigurationResponseDTO>>.Success(
                result,
                "KPI configurations retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving KPI configurations.");
            return StatusCode(500, ApiResponseDTO<List<KpiConfigurationResponseDTO>>.Failure(
                "An unexpected error occurred while retrieving KPI configurations."));
        }
    }

    /// <summary>
    /// Retrieves the immutable version history of a role's KPI configuration (newest first).
    /// </summary>
    [HttpGet("configurations/history")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> GetRoleVersionHistory(
        [FromQuery] string? targetRole = null,
        [FromQuery] Guid? departmentId = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(targetRole) ||
            !Enum.TryParse<UserRole>(targetRole.Trim(), ignoreCase: true, out var parsedRole))
        {
            return BadRequest(ApiResponseDTO<List<KpiConfigurationResponseDTO>>.Failure(
                $"A valid target role is required. Valid roles: {string.Join(", ", Enum.GetNames<UserRole>())}"));
        }

        try
        {
            var roleLower = parsedRole.ToString().ToLower();
            var query = _db.KpiConfigurations
                .AsNoTracking()
                .Where(c => c.TargetRole != null && c.TargetRole.ToLower() == roleLower);

            if (departmentId.HasValue)
            {
                query = query.Where(c => c.DepartmentId == departmentId.Value);
            }

            var history = await query
                .OrderByDescending(c => c.VersionNumber)
                .ThenByDescending(c => c.EffectiveStartDate)
                .ThenByDescending(c => c.CreatedAt)
                .AsSplitQuery()
                .Select(ResponseProjection)
                .ToListAsync(cancellationToken);

            return Ok(ApiResponseDTO<List<KpiConfigurationResponseDTO>>.Success(
                history,
                "KPI configuration version history retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving KPI configuration history for role {Role}.", targetRole);
            return StatusCode(500, ApiResponseDTO<List<KpiConfigurationResponseDTO>>.Failure(
                "An unexpected error occurred while retrieving KPI configuration history."));
        }
    }

    /// <summary>
    /// Retrieves a specific KPI configuration by its unique identifier.
    /// </summary>
    [HttpGet("configurations/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> GetConfigurationById(
        [FromRoute] Guid id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var config = await _db.KpiConfigurations
                .AsNoTracking()
                .Where(c => c.Id == id)
                .AsSplitQuery()
                .Select(ResponseProjection)
                .FirstOrDefaultAsync(cancellationToken);

            if (config == null)
            {
                return NotFound(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    $"KPI configuration with ID '{id}' was not found."));
            }

            return Ok(ApiResponseDTO<KpiConfigurationResponseDTO>.Success(
                config,
                "KPI configuration retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving KPI configuration {ConfigurationId}.", id);
            return StatusCode(500, ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                "An unexpected error occurred while retrieving the KPI configuration."));
        }
    }

    /// <summary>
    /// Retrieves applicable target roles for a specific department.
    /// </summary>
    [HttpGet("departments/{departmentId:guid}/roles")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> GetDepartmentRoles(
        [FromRoute] Guid departmentId,
        CancellationToken cancellationToken = default)
    {
        if (departmentId == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<List<KpiDepartmentRoleOptionDTO>>.Failure("Department ID is required."));
        }

        try
        {
            var department = await _db.Departments
                .Include(d => d.Users)
                .Include(d => d.JobPositions)
                .AsNoTracking()
                .FirstOrDefaultAsync(d => d.Id == departmentId && d.IsActive, cancellationToken);

            if (department == null)
            {
                return NotFound(ApiResponseDTO<List<KpiDepartmentRoleOptionDTO>>.Failure(
                    $"Department with ID '{departmentId}' was not found."));
            }

            var roles = KpiDepartmentRoleHelper.GetApplicableRoles(department)
                .Select(role => new KpiDepartmentRoleOptionDTO
                {
                    Role = role,
                    DisplayName = KpiDepartmentRoleHelper.GetDisplayName(role)
                })
                .ToList();

            return Ok(ApiResponseDTO<List<KpiDepartmentRoleOptionDTO>>.Success(
                roles,
                "Applicable department roles retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving applicable roles for department {DepartmentId}.", departmentId);
            return StatusCode(500, ApiResponseDTO<List<KpiDepartmentRoleOptionDTO>>.Failure(
                "An unexpected error occurred while retrieving department roles."));
        }
    }

    /// <summary>
    /// Creates a prospective role-based KPI configuration. If the role (and optional department scope)
    /// already has an active configuration, the new one is saved as the next immutable version and the
    /// previous version is closed the moment before the new effective start date (FR-058, FR-062).
    /// </summary>
    [HttpPost("configurations")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> CreateConfiguration(
        [FromBody] KpiConfigurationRequestDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure("Configuration request body is required."));
        }

        var (isValid, errors) = KpiConfigurationValidator.ValidateConfiguration(request, requireProspectiveFutureStart: true);
        if (!isValid)
        {
            return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                "Validation failed: " + string.Join("; ", errors)));
        }

        try
        {
            var (role, departmentId) = NormalizeScope(request);
            var (departmentOk, departmentName) = await ResolveDepartmentAsync(departmentId, cancellationToken);
            if (!departmentOk)
            {
                return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    $"Department with ID '{departmentId}' does not exist."));
            }

            var saved = await SaveNewVersionAsync(request, role, departmentId, explicitParent: null, cancellationToken);
            var responseDto = await BuildSavedResponseAsync(saved.Config, departmentName, cancellationToken);

            return CreatedAtAction(
                nameof(GetConfigurationById),
                new { id = saved.Config.Id },
                ApiResponseDTO<KpiConfigurationResponseDTO>.Success(
                    responseDto,
                    saved.Config.VersionNumber > 1
                        ? $"KPI configuration saved as version {saved.Config.VersionNumber} for role {role}."
                        : "KPI configuration created successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error creating KPI configuration.");
            return StatusCode(500, ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                "An unexpected error occurred while creating the KPI configuration."));
        }
    }

    /// <summary>
    /// Saves changes to a KPI configuration as a new immutable version (FR-062). The existing version and
    /// its items are never modified except for closing its effective window, so past evaluations remain unchanged.
    /// </summary>
    [HttpPut("configurations/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> UpdateConfiguration(
        [FromRoute] Guid id,
        [FromBody] KpiConfigurationRequestDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure("Configuration request body is required."));
        }

        var (isValid, errors) = KpiConfigurationValidator.ValidateConfiguration(request, requireProspectiveFutureStart: true);
        if (!isValid)
        {
            return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                "Validation failed: " + string.Join("; ", errors)));
        }

        try
        {
            var existing = await _db.KpiConfigurations
                .Include(c => c.Items)
                .FirstOrDefaultAsync(c => c.Id == id, cancellationToken);

            if (existing == null)
            {
                return NotFound(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    $"KPI configuration with ID '{id}' was not found."));
            }

            if (string.IsNullOrWhiteSpace(existing.TargetRole))
            {
                return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    "The default company-wide KPI configuration is a fixed fallback and cannot be versioned. Create a role-specific configuration instead."));
            }

            var (role, departmentId) = NormalizeScope(request);
            if (!string.Equals(existing.TargetRole, role, StringComparison.OrdinalIgnoreCase) ||
                existing.DepartmentId != departmentId)
            {
                return BadRequest(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    "A new version must keep the same target role and department scope as the version it replaces. Create a new configuration for a different role or department."));
            }

            var hasNewerVersion = await _db.KpiConfigurations
                .AnyAsync(c => c.ParentConfigurationId == id, cancellationToken);
            if (hasNewerVersion)
            {
                return Conflict(ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                    "A newer version of this KPI configuration already exists. Edit the latest version instead."));
            }

            var (_, departmentName) = await ResolveDepartmentAsync(departmentId, cancellationToken);

            var saved = await SaveNewVersionAsync(request, existing.TargetRole, departmentId, existing, cancellationToken);
            var responseDto = await BuildSavedResponseAsync(saved.Config, departmentName, cancellationToken);

            return Ok(ApiResponseDTO<KpiConfigurationResponseDTO>.Success(
                responseDto,
                $"KPI configuration saved as version {saved.Config.VersionNumber}, effective {saved.Config.EffectiveStartDate:yyyy-MM-dd}."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error versioning KPI configuration {ConfigurationId}.", id);
            return StatusCode(500, ApiResponseDTO<KpiConfigurationResponseDTO>.Failure(
                "An unexpected error occurred while updating the KPI configuration."));
        }
    }

    /// <summary>
    /// Deletes a KPI configuration by its unique identifier.
    /// The default system configuration cannot be deleted.
    /// </summary>
    [HttpDelete("configurations/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public async Task<IActionResult> DeleteConfiguration(
        [FromRoute] Guid id,
        CancellationToken cancellationToken = default)
    {
        try
        {
            if (id == KpiDefaultSeeder.DefaultConfigurationId)
            {
                return BadRequest(ApiResponseDTO<object>.Failure(
                    "Cannot delete the default system KPI configuration."));
            }

            var config = await _db.KpiConfigurations
                .Include(c => c.Items)
                .FirstOrDefaultAsync(c => c.Id == id, cancellationToken);

            if (config == null)
            {
                return NotFound(ApiResponseDTO<object>.Failure(
                    $"KPI configuration with ID '{id}' was not found."));
            }

            var oldSnapshot = SerializeSnapshot(MapToResponseDTO(config));

            // Deleting the latest version re-opens the version it superseded so the role keeps a KPI set.
            await RestoreSupersededParentAsync(config, cancellationToken);

            _db.KpiConfigurations.Remove(config);
            _auditLogService.StageLog(
                GetCurrentUserId(),
                AuditActionType.Delete,
                AuditTargetEntity,
                config.Id,
                GetIpAddress(),
                $"Deleted KPI configuration '{config.Title}' (role {config.TargetRole ?? "All"}, v{config.VersionNumber})",
                AuditModule,
                oldValue: oldSnapshot);

            await _db.SaveChangesAsync(cancellationToken);
            KpiConfigurationCache.Invalidate(_memoryCache);

            return Ok(ApiResponseDTO<object>.Success(
                null,
                "KPI configuration deleted successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error deleting KPI configuration {ConfigurationId}.", id);
            return StatusCode(500, ApiResponseDTO<object>.Failure(
                "An unexpected error occurred while deleting the KPI configuration."));
        }
    }

    /// <summary>
    /// Writes a new configuration version for a role/department scope in a single SaveChanges together with
    /// its audit entry: computes the next version number, closes (or retires) the currently active version,
    /// and leaves every earlier version's items and parameters untouched.
    /// </summary>
    private async Task<(KpiConfiguration Config, KpiConfiguration? Superseded)> SaveNewVersionAsync(
        KpiConfigurationRequestDTO request,
        string role,
        Guid? departmentId,
        KpiConfiguration? explicitParent,
        CancellationToken cancellationToken)
    {
        var roleLower = role.ToLower();
        var lineage = await _db.KpiConfigurations
            .Include(c => c.Items)
            .Where(c => c.TargetRole != null && c.TargetRole.ToLower() == roleLower && c.DepartmentId == departmentId)
            .OrderByDescending(c => c.VersionNumber)
            .ThenByDescending(c => c.EffectiveStartDate)
            .ToListAsync(cancellationToken);

        var now = DateTime.UtcNow;
        var newStart = DateTime.SpecifyKind(request.EffectiveStartDate, DateTimeKind.Utc);
        var activeHead = lineage.FirstOrDefault(c => c.IsActive);
        var parent = explicitParent ?? activeHead ?? lineage.FirstOrDefault();
        var versionNumber = lineage.Count == 0 ? 1 : lineage.Max(c => c.VersionNumber) + 1;

        var configId = Guid.NewGuid();
        var newConfig = new KpiConfiguration
        {
            Id = configId,
            Title = request.Title.Trim(),
            Description = request.Description?.Trim(),
            TargetRole = role,
            DepartmentId = departmentId,
            EffectiveStartDate = newStart,
            EffectiveEndDate = request.EffectiveEndDate.HasValue
                ? DateTime.SpecifyKind(request.EffectiveEndDate.Value, DateTimeKind.Utc)
                : null,
            IsActive = request.IsActive,
            OverallGreenThreshold = request.OverallGreenThreshold,
            OverallAmberThreshold = request.OverallAmberThreshold,
            OverallRedThreshold = request.OverallRedThreshold,
            VersionNumber = versionNumber,
            ParentConfigurationId = parent?.Id,
            OnTimeGraceWindowMinutes = request.OnTimeGraceWindowMinutes,
            ExcludeOnHoldTime = request.ExcludeOnHoldTime,
            ExcludeCancelledTasks = request.ExcludeCancelledTasks,
            ExcludeCustomerCausedFailures = request.ExcludeCustomerCausedFailures,
            ReportingPeriodType = KpiConfigurationValidator.Canonicalize(request.ReportingPeriodType, KpiConfigurationValidator.ReportingPeriodTypes) ?? "Monthly",
            CalendarType = KpiConfigurationValidator.Canonicalize(request.CalendarType, KpiConfigurationValidator.CalendarTypes) ?? "Calendar",
            FiscalYearStartMonth = request.FiscalYearStartMonth,
            MinimumTaskCount = request.MinimumTaskCount,
            NewHireGraceDays = request.NewHireGraceDays,
            CreatedById = GetCurrentUserId(),
            CreatedAt = now,
            UpdatedAt = now,
            Items = request.Items.Select((item, idx) => new KpiItem
            {
                // Always fresh item IDs: items belong to exactly one immutable version.
                Id = Guid.NewGuid(),
                KpiConfigurationId = configId,
                Name = item.Name.Trim(),
                MetricCode = item.MetricCode.Trim().ToUpperInvariant(),
                Description = item.Description?.Trim(),
                Weight = item.Weight,
                Unit = string.IsNullOrWhiteSpace(item.Unit) ? "%" : item.Unit.Trim(),
                TargetValue = item.TargetValue,
                GreenThreshold = item.GreenThreshold,
                AmberThreshold = item.AmberThreshold,
                RedThreshold = item.RedThreshold,
                IsLowerBetter = item.IsLowerBetter,
                IsCustomFormula = item.IsCustomFormula,
                CustomFormula = item.IsCustomFormula ? item.CustomFormula?.Trim() : null,
                Order = item.Order > 0 ? item.Order : idx + 1,
                CreatedAt = now,
                UpdatedAt = now
            }).ToList()
        };

        KpiConfiguration? superseded = null;
        string? oldSnapshot = null;
        if (newConfig.IsActive && activeHead != null)
        {
            superseded = activeHead;
            oldSnapshot = SerializeSnapshot(MapToResponseDTO(activeHead));

            if (activeHead.EffectiveStartDate < newStart)
            {
                // Close the previous window the moment before the new version takes effect.
                var closeAt = newStart.AddSeconds(-1);
                if (!activeHead.EffectiveEndDate.HasValue || activeHead.EffectiveEndDate.Value > closeAt)
                {
                    activeHead.EffectiveEndDate = closeAt;
                }
            }
            else
            {
                // The previous version was scheduled but never takes effect before the new one: retire it.
                activeHead.IsActive = false;
            }

            activeHead.UpdatedAt = now;
        }
        else if (explicitParent != null)
        {
            oldSnapshot = SerializeSnapshot(MapToResponseDTO(explicitParent));
        }

        _db.KpiConfigurations.Add(newConfig);

        var isNewVersion = parent != null;
        _auditLogService.StageLog(
            newConfig.CreatedById,
            isNewVersion ? AuditActionType.Update : AuditActionType.Create,
            AuditTargetEntity,
            newConfig.Id,
            GetIpAddress(),
            isNewVersion
                ? $"Saved KPI configuration v{newConfig.VersionNumber} for role {role} (supersedes v{parent!.VersionNumber}), effective {newStart:yyyy-MM-dd}"
                : $"Created KPI configuration v1 for role {role}, effective {newStart:yyyy-MM-dd}",
            AuditModule,
            oldValue: oldSnapshot,
            newValue: SerializeSnapshot(MapToResponseDTO(newConfig)));

        await _db.SaveChangesAsync(cancellationToken);
        KpiConfigurationCache.Invalidate(_memoryCache);

        return (newConfig, superseded);
    }

    /// <summary>
    /// When the latest version of a lineage is deleted, undo the change that version made to its parent:
    /// re-open the parent's closed window, or re-activate a parent that was retired before it took effect.
    /// </summary>
    private async System.Threading.Tasks.Task RestoreSupersededParentAsync(KpiConfiguration deleted, CancellationToken cancellationToken)
    {
        if (!deleted.ParentConfigurationId.HasValue || !deleted.IsActive)
            return;

        var hasChild = await _db.KpiConfigurations.AnyAsync(c => c.ParentConfigurationId == deleted.Id, cancellationToken);
        if (hasChild)
            return;

        var parent = await _db.KpiConfigurations.FirstOrDefaultAsync(c => c.Id == deleted.ParentConfigurationId.Value, cancellationToken);
        if (parent == null)
            return;

        if (parent.IsActive && parent.EffectiveEndDate == deleted.EffectiveStartDate.AddSeconds(-1))
        {
            parent.EffectiveEndDate = null;
            parent.UpdatedAt = DateTime.UtcNow;
        }
        else if (!parent.IsActive && parent.EffectiveStartDate >= deleted.EffectiveStartDate)
        {
            parent.IsActive = true;
            parent.UpdatedAt = DateTime.UtcNow;
        }
    }

    private static (string Role, Guid? DepartmentId) NormalizeScope(KpiConfigurationRequestDTO request)
    {
        var role = Enum.Parse<UserRole>(request.TargetRole!.Trim(), ignoreCase: true).ToString();
        var departmentId = request.DepartmentId.HasValue && request.DepartmentId.Value != Guid.Empty
            ? request.DepartmentId
            : null;
        return (role, departmentId);
    }

    /// <summary>
    /// Lightweight department check: a single scalar projection instead of loading the department graph.
    /// </summary>
    private async Task<(bool Exists, string? Name)> ResolveDepartmentAsync(Guid? departmentId, CancellationToken cancellationToken)
    {
        if (!departmentId.HasValue)
            return (true, null);

        var name = await _db.Departments
            .AsNoTracking()
            .Where(d => d.Id == departmentId.Value && d.IsActive)
            .Select(d => d.Name)
            .FirstOrDefaultAsync(cancellationToken);

        return (name != null, name);
    }

    private async Task<KpiConfigurationResponseDTO> BuildSavedResponseAsync(
        KpiConfiguration config,
        string? departmentName,
        CancellationToken cancellationToken)
    {
        var dto = MapToResponseDTO(config);
        dto.DepartmentName = departmentName;

        if (config.CreatedById.HasValue)
        {
            dto.CreatedByName = await _db.Users
                .AsNoTracking()
                .Where(u => u.Id == config.CreatedById.Value)
                .Select(u => (u.FirstName + " " + u.LastName).Trim())
                .FirstOrDefaultAsync(cancellationToken);
        }

        return dto;
    }

    private static string SerializeSnapshot(KpiConfigurationResponseDTO dto) => JsonSerializer.Serialize(dto);

    #endregion

    #region Custom Formula Endpoints

    /// <summary>
    /// Retrieves all whitelisted KPI variables available for custom arithmetic formulas.
    /// </summary>
    [HttpGet("variables")]
    [HttpGet("formula/variables")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public IActionResult GetFormulaVariables()
    {
        try
        {
            var variables = _variableRegistry.GetAllVariables();
            return Ok(ApiResponseDTO<IReadOnlyList<KpiVariableDefinition>>.Success(
                variables,
                "Formula variables retrieved successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving formula variables.");
            return StatusCode(500, ApiResponseDTO<IReadOnlyList<KpiVariableDefinition>>.Failure(
                "An unexpected error occurred while retrieving formula variables."));
        }
    }

    /// <summary>
    /// Dry-runs and validates a custom arithmetic formula using whitelisted variables and mock values.
    /// </summary>
    [HttpPost("formula/test")]
    [HttpPost("test-formula")]
    [Authorize(Policy = AuthorizationPolicies.ManagerOnly)]
    public IActionResult TestFormula([FromBody] FormulaTestRequestDTO request)
    {
        if (request == null || string.IsNullOrWhiteSpace(request.Formula))
        {
            return BadRequest(ApiResponseDTO<FormulaTestResponseDTO>.Failure("Formula is required."));
        }

        try
        {
            var allowedVariables = _variableRegistry.GetAllowedVariableNames();
            var validationResult = _safeFormulaParser.Validate(request.Formula, allowedVariables);

            if (!validationResult.IsValid)
            {
                var invalidResult = new FormulaTestResponseDTO
                {
                    IsValid = false,
                    ErrorMessage = validationResult.ErrorMessage,
                    VariablesUsed = validationResult.Variables ?? Array.Empty<string>()
                };

                return Ok(ApiResponseDTO<FormulaTestResponseDTO>.Success(
                    invalidResult,
                    "Formula validation failed."));
            }

            // Build dictionary of variables for calculation using default sample values merged with provided sample values
            var defaultSamples = _variableRegistry.GetDefaultSampleValues();
            var resolvedVariables = new Dictionary<string, double>(defaultSamples, StringComparer.OrdinalIgnoreCase);

            if (request.SampleValues != null)
            {
                foreach (var (key, val) in request.SampleValues)
                {
                    resolvedVariables[key] = val;
                }
            }

            var usedVariables = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            foreach (var v in validationResult.Variables)
            {
                usedVariables[v] = resolvedVariables.TryGetValue(v, out var val) ? val : 0.0;
            }

            double calculatedValue = _safeFormulaParser.Evaluate(
                request.Formula,
                resolvedVariables,
                divisionByZeroDefault: 0.0);

            var responseDto = new FormulaTestResponseDTO
            {
                IsValid = true,
                Result = Math.Round(calculatedValue, 4),
                VariablesUsed = validationResult.Variables,
                ResolvedVariables = usedVariables
            };

            return Ok(ApiResponseDTO<FormulaTestResponseDTO>.Success(
                responseDto,
                "Formula evaluated successfully."));
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Error testing custom formula: {Formula}", request.Formula);
            var errorResponse = new FormulaTestResponseDTO
            {
                IsValid = false,
                ErrorMessage = ex.Message
            };

            return Ok(ApiResponseDTO<FormulaTestResponseDTO>.Success(
                errorResponse,
                "Formula evaluation error."));
        }
    }

    #endregion

    #region Helper Methods

    private static (bool IsValid, UserRole? Role, string? ErrorMessage) TryParseRole(string? roleString)
    {
        if (string.IsNullOrWhiteSpace(roleString))
        {
            return (true, null, null);
        }

        if (Enum.TryParse<UserRole>(roleString.Trim(), ignoreCase: true, out var roleVal))
        {
            return (true, roleVal, null);
        }

        return (false, null, $"Invalid role filter '{roleString}'. Valid roles: {string.Join(", ", Enum.GetNames<UserRole>())}");
    }

    private Guid? GetCurrentUserId()
    {
        if (ControllerContext?.HttpContext == null)
            return null;

        var idStr = User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        return Guid.TryParse(idStr, out var id) ? id : null;
    }

    private bool IsCoordinatorOrAbove()
    {
        if (ControllerContext?.HttpContext == null)
            return true;

        return User?.IsInRole(UserRole.Manager.ToString()) == true ||
               User?.IsInRole(UserRole.Coordinator.ToString()) == true ||
               User?.IsInRole("Admin") == true ||
               User?.IsInRole("SystemAdmin") == true;
    }

    private bool CanAccessEmployeeData(Guid employeeId)
    {
        if (ControllerContext?.HttpContext == null)
            return true;

        if (IsCoordinatorOrAbove())
            return true;

        var currentUserId = GetCurrentUserId();
        return currentUserId.HasValue && currentUserId.Value == employeeId;
    }

    private string? GetIpAddress()
    {
        var httpContext = ControllerContext?.HttpContext;
        if (httpContext == null)
            return null;

        var forwardedFor = httpContext.Request.Headers["X-Forwarded-For"].FirstOrDefault();
        if (!string.IsNullOrEmpty(forwardedFor))
            return forwardedFor.Split(',').First().Trim();

        return httpContext.Connection.RemoteIpAddress?.ToString();
    }

    private static string SanitizeFileName(string? name)
    {
        if (string.IsNullOrWhiteSpace(name))
            return "Employee";

        var invalidChars = Path.GetInvalidFileNameChars();
        var clean = new string(name.Select(ch => invalidChars.Contains(ch) ? '_' : ch).ToArray());
        return clean.Replace(' ', '_');
    }

    /// <summary>
    /// SQL-side projection: only the columns the response needs are read, so full User
    /// (password hash / tokens) and Department entities are never materialized.
    /// </summary>
    private static readonly System.Linq.Expressions.Expression<Func<KpiConfiguration, KpiConfigurationResponseDTO>> ResponseProjection =
        c => new KpiConfigurationResponseDTO
        {
            Id = c.Id,
            Title = c.Title,
            Description = c.Description,
            TargetRole = c.TargetRole,
            DepartmentId = c.DepartmentId,
            DepartmentName = c.Department != null ? c.Department.Name : null,
            EffectiveStartDate = c.EffectiveStartDate,
            EffectiveEndDate = c.EffectiveEndDate,
            IsActive = c.IsActive,
            OverallGreenThreshold = c.OverallGreenThreshold,
            OverallAmberThreshold = c.OverallAmberThreshold,
            OverallRedThreshold = c.OverallRedThreshold,
            VersionNumber = c.VersionNumber,
            ParentConfigurationId = c.ParentConfigurationId,
            OnTimeGraceWindowMinutes = c.OnTimeGraceWindowMinutes,
            ExcludeOnHoldTime = c.ExcludeOnHoldTime,
            ExcludeCancelledTasks = c.ExcludeCancelledTasks,
            ExcludeCustomerCausedFailures = c.ExcludeCustomerCausedFailures,
            ReportingPeriodType = c.ReportingPeriodType,
            CalendarType = c.CalendarType,
            FiscalYearStartMonth = c.FiscalYearStartMonth,
            MinimumTaskCount = c.MinimumTaskCount,
            NewHireGraceDays = c.NewHireGraceDays,
            CreatedById = c.CreatedById,
            CreatedByName = c.CreatedBy != null ? (c.CreatedBy.FirstName + " " + c.CreatedBy.LastName).Trim() : null,
            CreatedAt = c.CreatedAt,
            UpdatedAt = c.UpdatedAt,
            Items = c.Items
                .OrderBy(i => i.Order)
                .Select(i => new KpiItemResponseDTO
                {
                    Id = i.Id,
                    KpiConfigurationId = i.KpiConfigurationId,
                    Name = i.Name,
                    MetricCode = i.MetricCode,
                    Description = i.Description,
                    Weight = i.Weight,
                    Unit = i.Unit,
                    TargetValue = i.TargetValue,
                    GreenThreshold = i.GreenThreshold,
                    AmberThreshold = i.AmberThreshold,
                    RedThreshold = i.RedThreshold,
                    IsLowerBetter = i.IsLowerBetter,
                    IsCustomFormula = i.IsCustomFormula,
                    CustomFormula = i.CustomFormula,
                    Order = i.Order,
                    CreatedAt = i.CreatedAt,
                    UpdatedAt = i.UpdatedAt
                })
                .ToList()
        };

    private static KpiConfigurationResponseDTO MapToResponseDTO(KpiConfiguration config)
    {
        return new KpiConfigurationResponseDTO
        {
            Id = config.Id,
            Title = config.Title,
            Description = config.Description,
            TargetRole = config.TargetRole,
            DepartmentId = config.DepartmentId,
            DepartmentName = config.Department?.Name,
            EffectiveStartDate = config.EffectiveStartDate,
            EffectiveEndDate = config.EffectiveEndDate,
            IsActive = config.IsActive,
            OverallGreenThreshold = config.OverallGreenThreshold,
            OverallAmberThreshold = config.OverallAmberThreshold,
            OverallRedThreshold = config.OverallRedThreshold,
            VersionNumber = config.VersionNumber,
            ParentConfigurationId = config.ParentConfigurationId,
            OnTimeGraceWindowMinutes = config.OnTimeGraceWindowMinutes,
            ExcludeOnHoldTime = config.ExcludeOnHoldTime,
            ExcludeCancelledTasks = config.ExcludeCancelledTasks,
            ExcludeCustomerCausedFailures = config.ExcludeCustomerCausedFailures,
            ReportingPeriodType = config.ReportingPeriodType,
            CalendarType = config.CalendarType,
            FiscalYearStartMonth = config.FiscalYearStartMonth,
            MinimumTaskCount = config.MinimumTaskCount,
            NewHireGraceDays = config.NewHireGraceDays,
            CreatedById = config.CreatedById,
            CreatedByName = config.CreatedBy != null
                ? $"{config.CreatedBy.FirstName} {config.CreatedBy.LastName}".Trim()
                : null,
            CreatedAt = config.CreatedAt,
            UpdatedAt = config.UpdatedAt,
            Items = (config.Items ?? new List<KpiItem>())
                .OrderBy(i => i.Order)
                .Select(i => new KpiItemResponseDTO
                {
                    Id = i.Id,
                    KpiConfigurationId = i.KpiConfigurationId,
                    Name = i.Name,
                    MetricCode = i.MetricCode,
                    Description = i.Description,
                    Weight = i.Weight,
                    Unit = i.Unit,
                    TargetValue = i.TargetValue,
                    GreenThreshold = i.GreenThreshold,
                    AmberThreshold = i.AmberThreshold,
                    RedThreshold = i.RedThreshold,
                    IsLowerBetter = i.IsLowerBetter,
                    IsCustomFormula = i.IsCustomFormula,
                    CustomFormula = i.CustomFormula,
                    Order = i.Order,
                    CreatedAt = i.CreatedAt,
                    UpdatedAt = i.UpdatedAt
                })
                .ToList()
        };
    }

    #endregion
}
