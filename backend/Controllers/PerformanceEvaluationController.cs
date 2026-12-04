using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.PerformanceEvaluation;
using Backend.Modules.RoleBasedAccessControl;

namespace Backend.Controllers;

/// <summary>
/// Controller for managing performance evaluation templates, reviews, scoring, and workflow transitions.
/// Enforces CoordinatorAndAbove policy on administrative actions and CanAccessEmployeeData guards on employee records.
/// </summary>
[ApiController]
[Route("api/performance")]
[Authorize]
public class PerformanceEvaluationController : ControllerBase
{
    private readonly IEvaluationTemplateService _templateService;
    private readonly IReviewWorkflowService _workflowService;
    private readonly IPerformanceReviewScoringService _scoringService;
    private readonly AppDbContext _context;
    private readonly ILogger<PerformanceEvaluationController> _logger;
    private readonly IAiRecommendationGenerationService? _aiService;
    private readonly IPerformanceReviewCsvExportService? _csvExportService;

    public PerformanceEvaluationController(
        IEvaluationTemplateService templateService,
        IReviewWorkflowService workflowService,
        IPerformanceReviewScoringService scoringService,
        AppDbContext context,
        ILogger<PerformanceEvaluationController> logger,
        IAiRecommendationGenerationService? aiService = null,
        IPerformanceReviewCsvExportService? csvExportService = null)
    {
        _templateService = templateService;
        _workflowService = workflowService;
        _scoringService = scoringService;
        _context = context;
        _logger = logger;
        _aiService = aiService;
        _csvExportService = csvExportService;
    }

    #region Evaluation Template Endpoints

    /// <summary>
    /// Lists all evaluation templates with optional filtering by active status, department, and target role.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpGet("templates")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> GetAllTemplates(
        [FromQuery] bool? activeOnly,
        [FromQuery] Guid? departmentId,
        [FromQuery] string? targetRole,
        CancellationToken cancellationToken = default)
    {
        try
        {
            var templates = await _templateService.GetAllTemplatesAsync(
                activeOnly, departmentId, targetRole, cancellationToken);

            return Ok(ApiResponseDTO<IReadOnlyList<EvaluationTemplate>>.Success(templates));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving evaluation templates.");
            return StatusCode(StatusCodes.Status500InternalServerError,
                ApiResponseDTO<IReadOnlyList<EvaluationTemplate>>.Failure(
                    "An unexpected error occurred while retrieving evaluation templates."));
        }
    }

    /// <summary>
    /// Retrieves a specific evaluation template by ID.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpGet("templates/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> GetTemplateById(Guid id, CancellationToken cancellationToken = default)
    {
        var template = await _templateService.GetTemplateByIdAsync(id, cancellationToken);
        if (template == null)
        {
            return NotFound(ApiResponseDTO<EvaluationTemplate>.Failure(
                $"Evaluation template with ID '{id}' was not found."));
        }

        return Ok(ApiResponseDTO<EvaluationTemplate>.Success(template));
    }

    /// <summary>
    /// Creates and persists a new evaluation template after domain validation.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpPost("templates")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> CreateTemplate(
        [FromBody] EvaluationTemplate template,
        CancellationToken cancellationToken = default)
    {
        if (template == null)
        {
            return BadRequest(ApiResponseDTO<EvaluationTemplate>.Failure("Template configuration is required."));
        }

        var userId = GetCurrentUserId() ?? Guid.Empty;
        var result = await _templateService.CreateTemplateAsync(template, userId, cancellationToken);

        if (!result.IsSuccess)
        {
            var message = !string.IsNullOrWhiteSpace(result.Message)
                ? result.Message
                : string.Join("; ", result.Errors);

            return StatusCode(result.StatusCode, ApiResponseDTO<EvaluationTemplate>.Failure(message));
        }

        return CreatedAtAction(
            nameof(GetTemplateById),
            new { id = result.Data!.Id },
            ApiResponseDTO<EvaluationTemplate>.Success(result.Data, "Evaluation template created successfully."));
    }

    /// <summary>
    /// Updates an existing evaluation template. Blocked if the template is in use by non-Draft reviews.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpPut("templates/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> UpdateTemplate(
        Guid id,
        [FromBody] EvaluationTemplate template,
        CancellationToken cancellationToken = default)
    {
        if (template == null)
        {
            return BadRequest(ApiResponseDTO<EvaluationTemplate>.Failure("Updated template configuration is required."));
        }

        var userId = GetCurrentUserId() ?? Guid.Empty;
        var result = await _templateService.UpdateTemplateAsync(id, template, userId, cancellationToken);

        if (!result.IsSuccess)
        {
            var message = !string.IsNullOrWhiteSpace(result.Message)
                ? result.Message
                : string.Join("; ", result.Errors);

            return StatusCode(result.StatusCode, ApiResponseDTO<EvaluationTemplate>.Failure(message));
        }

        return Ok(ApiResponseDTO<EvaluationTemplate>.Success(result.Data, "Evaluation template updated successfully."));
    }

    /// <summary>
    /// Deletes or deactivates an evaluation template. Blocked if the template is in use by non-Draft reviews.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpDelete("templates/{id:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> DeleteTemplate(Guid id, CancellationToken cancellationToken = default)
    {
        var result = await _templateService.DeleteTemplateAsync(id, cancellationToken);

        if (!result.IsSuccess)
        {
            var message = !string.IsNullOrWhiteSpace(result.Message)
                ? result.Message
                : string.Join("; ", result.Errors);

            return StatusCode(result.StatusCode, ApiResponseDTO<bool>.Failure(message));
        }

        return Ok(ApiResponseDTO<bool>.Success(true, "Evaluation template deleted successfully."));
    }

    #endregion

    #region Performance Review Endpoints

    /// <summary>
    /// Creates a new performance review in Draft status.
    /// Restricted to Managers and Administrators.
    /// </summary>
    [HttpPost("reviews")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> CreateReview(
        [FromBody] CreatePerformanceReviewDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure("Review creation payload is required."));
        }

        if (string.IsNullOrWhiteSpace(request.Title))
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure("Review title is required."));
        }

        if (request.TemplateId == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure("Template ID is required."));
        }

        var templateTitle = await _context.EvaluationTemplates
            .AsNoTracking()
            .Where(t => t.Id == request.TemplateId)
            .Select(t => t.Title)
            .FirstOrDefaultAsync(cancellationToken);
        if (templateTitle == null)
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure(
                $"Evaluation template with ID '{request.TemplateId}' was not found."));
        }

        if (request.PeriodEnd < request.PeriodStart)
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure(
                "Period end date cannot be earlier than period start date."));
        }

        if (request.Scope == ReviewScope.Individual && (!request.EmployeeId.HasValue || request.EmployeeId.Value == Guid.Empty))
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure(
                "Employee ID is required for Individual scope reviews."));
        }

        if (request.Scope == ReviewScope.Department && (!request.DepartmentId.HasValue || request.DepartmentId.Value == Guid.Empty))
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure(
                "Department ID is required for Department scope reviews."));
        }

        if (request.Scope == ReviewScope.Team && (!request.TeamId.HasValue || request.TeamId.Value == Guid.Empty))
        {
            return BadRequest(ApiResponseDTO<PerformanceReviewSummaryDTO>.Failure(
                "Team ID is required for Team scope reviews."));
        }

        var currentUserId = GetCurrentUserId();

        var review = new PerformanceReview
        {
            Id = Guid.NewGuid(),
            TemplateId = request.TemplateId,
            Title = request.Title.Trim(),
            Description = request.Description?.Trim(),
            Scope = request.Scope,
            Status = ReviewWorkflowStatus.Draft,
            PeriodStart = request.PeriodStart.Kind == DateTimeKind.Utc ? request.PeriodStart : DateTime.SpecifyKind(request.PeriodStart, DateTimeKind.Utc),
            PeriodEnd = request.PeriodEnd.Kind == DateTimeKind.Utc ? request.PeriodEnd : DateTime.SpecifyKind(request.PeriodEnd, DateTimeKind.Utc),
            DepartmentId = request.DepartmentId,
            TeamId = request.TeamId,
            EmployeeId = request.EmployeeId,
            ReviewerId = request.ReviewerId ?? currentUserId,
            CreatedById = currentUserId,
            CreatedAt = DateTime.UtcNow,
            UpdatedAt = DateTime.UtcNow
        };

        _context.PerformanceReviews.Add(review);
        await _context.SaveChangesAsync(cancellationToken);

        var summary = MapToSummaryDTO(review, templateTitle);

        return CreatedAtAction(
            nameof(GetReviewById),
            new { id = review.Id },
            ApiResponseDTO<PerformanceReviewSummaryDTO>.Success(summary, "Performance review created successfully."));
    }

    /// <summary>
    /// Lists performance reviews matching status, scope, date, department, team, and employee filters.
    /// Non-managers are strictly restricted to reviews where they are evaluated.
    /// </summary>
    [HttpGet("reviews")]
    public async Task<IActionResult> GetReviews(
        [FromQuery] PerformanceReviewFilterDTO filter,
        CancellationToken cancellationToken = default)
    {
        try
        {
            filter ??= new PerformanceReviewFilterDTO();

            if (filter.EmployeeId.HasValue && !CanAccessEmployeeData(filter.EmployeeId.Value))
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<List<PerformanceReviewSummaryDTO>>.Failure(
                        "Forbidden: You do not have permission to view another employee's performance reviews."));
            }

            var query = _context.PerformanceReviews
                .AsNoTracking()
                .AsQueryable();

            if (!IsCoordinatorOrAbove())
            {
                var currentUserId = GetCurrentUserId();
                if (!currentUserId.HasValue)
                {
                    return Unauthorized(ApiResponseDTO<List<PerformanceReviewSummaryDTO>>.Failure(
                        "User is not authenticated."));
                }

                query = query.Where(r =>
                    r.EmployeeId == currentUserId.Value ||
                    r.Ratings.Any(rt => rt.EmployeeId == currentUserId.Value));
            }

            if (filter.Status.HasValue)
            {
                query = query.Where(r => r.Status == filter.Status.Value);
            }

            if (filter.Scope.HasValue)
            {
                query = query.Where(r => r.Scope == filter.Scope.Value);
            }

            if (filter.StartDate.HasValue)
            {
                var startUtc = filter.StartDate.Value.Kind == DateTimeKind.Utc
                    ? filter.StartDate.Value
                    : DateTime.SpecifyKind(filter.StartDate.Value, DateTimeKind.Utc);
                query = query.Where(r => r.PeriodEnd >= startUtc);
            }

            if (filter.EndDate.HasValue)
            {
                var endUtc = filter.EndDate.Value.Kind == DateTimeKind.Utc
                    ? filter.EndDate.Value
                    : DateTime.SpecifyKind(filter.EndDate.Value, DateTimeKind.Utc);
                query = query.Where(r => r.PeriodStart <= endUtc);
            }

            if (filter.DepartmentId.HasValue)
            {
                query = query.Where(r => r.DepartmentId == filter.DepartmentId.Value);
            }

            if (filter.TeamId.HasValue)
            {
                query = query.Where(r => r.TeamId == filter.TeamId.Value);
            }

            if (filter.EmployeeId.HasValue)
            {
                query = query.Where(r => r.EmployeeId == filter.EmployeeId.Value);
            }

            var summaries = await query
                .OrderByDescending(r => r.PeriodEnd)
                .ThenByDescending(r => r.CreatedAt)
                .Select(r => new PerformanceReviewSummaryDTO
                {
                    Id = r.Id,
                    TemplateId = r.TemplateId,
                    TemplateTitle = r.Template != null ? r.Template.Title : string.Empty,
                    Title = r.Title,
                    Description = r.Description,
                    Scope = r.Scope,
                    Status = r.Status,
                    PeriodStart = r.PeriodStart,
                    PeriodEnd = r.PeriodEnd,
                    DepartmentId = r.DepartmentId,
                    DepartmentName = r.Department != null ? r.Department.Name : null,
                    TeamId = r.TeamId,
                    TeamName = r.Team != null ? r.Team.Name : null,
                    EmployeeId = r.EmployeeId,
                    EmployeeName = r.Employee != null
                        ? (r.Employee.FirstName + " " + r.Employee.LastName).Trim()
                        : null,
                    ReviewerId = r.ReviewerId,
                    ReviewerName = r.Reviewer != null
                        ? (r.Reviewer.FirstName + " " + r.Reviewer.LastName).Trim()
                        : null,
                    IsFinalized = r.Status == ReviewWorkflowStatus.Finalized,
                    FinalizedAt = r.FinalizedAt,
                    CreatedAt = r.CreatedAt,
                    UpdatedAt = r.UpdatedAt
                })
                .ToListAsync(cancellationToken);

            return Ok(ApiResponseDTO<List<PerformanceReviewSummaryDTO>>.Success(summaries));
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Unexpected error retrieving performance reviews.");
            return StatusCode(StatusCodes.Status500InternalServerError,
                ApiResponseDTO<List<PerformanceReviewSummaryDTO>>.Failure(
                    "An unexpected error occurred while retrieving performance reviews."));
        }
    }

    /// <summary>
    /// Retrieves full evaluation results for a review, including section and criterion scores.
    /// Non-managers can only access their own evaluations and peer scores are redacted.
    /// </summary>
    [HttpGet("reviews/{id:guid}")]
    public async Task<IActionResult> GetReviewById(Guid id, CancellationToken cancellationToken = default)
    {
        var isCoordinatorOrAbove = IsCoordinatorOrAbove();
        var currentUserId = isCoordinatorOrAbove ? null : GetCurrentUserId();
        if (!isCoordinatorOrAbove && !currentUserId.HasValue)
        {
            return Unauthorized(ApiResponseDTO<ReviewResultDTO>.Failure("User is not authenticated."));
        }

        var review = await _context.PerformanceReviews
            .AsNoTracking()
            .Where(r => r.Id == id)
            .Select(r => new
            {
                r.Id,
                r.Scope,
                r.EmployeeId,
                HasRatingForCurrentUser = !isCoordinatorOrAbove &&
                    r.Ratings.Any(rt => rt.EmployeeId == currentUserId!.Value)
            })
            .FirstOrDefaultAsync(cancellationToken);

        if (review == null)
        {
            return NotFound(ApiResponseDTO<ReviewResultDTO>.Failure(
                $"Performance review with ID '{id}' was not found."));
        }

        if (!isCoordinatorOrAbove)
        {
            if (review.Scope == ReviewScope.Individual)
            {
                if (review.EmployeeId != currentUserId!.Value)
                {
                    return StatusCode(
                        StatusCodes.Status403Forbidden,
                        ApiResponseDTO<ReviewResultDTO>.Failure(
                            "Forbidden: You do not have permission to view another employee's performance review."));
                }
            }
            else
            {
                var isIncluded = review.HasRatingForCurrentUser ||
                                 review.EmployeeId == currentUserId!.Value;

                if (!isIncluded)
                {
                    return StatusCode(
                        StatusCodes.Status403Forbidden,
                        ApiResponseDTO<ReviewResultDTO>.Failure(
                            "Forbidden: You do not have permission to view this performance review."));
                }
            }
        }

        var result = await _scoringService.CalculateReviewScoreAsync(id, cancellationToken);

        if (!isCoordinatorOrAbove)
        {
            result.Employees = result.Employees
                .Where(e => e.EmployeeId == currentUserId!.Value)
                .ToList();

            if (result.Employees.Count == 0)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<ReviewResultDTO>.Failure(
                        "Forbidden: You do not have permission to view this performance review."));
            }
        }

        return Ok(ApiResponseDTO<ReviewResultDTO>.Success(result));
    }

    /// <summary>
    /// Retrieves calculated score data for a review.
    /// If employeeId is specified or caller is a non-manager, returns EmployeeReviewScoreDTO;
    /// otherwise returns the overall ReviewResultDTO.
    /// </summary>
    [HttpGet("reviews/{id:guid}/score")]
    public async Task<IActionResult> GetReviewScore(
        Guid id,
        [FromQuery] Guid? employeeId,
        CancellationToken cancellationToken = default)
    {
        var review = await _context.PerformanceReviews
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.Id == id, cancellationToken);

        if (review == null)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Performance review with ID '{id}' was not found."));
        }

        if (employeeId.HasValue)
        {
            if (!CanAccessEmployeeData(employeeId.Value))
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<object>.Failure(
                        "Forbidden: You do not have permission to view another employee's performance score."));
            }
        }
        else if (!IsCoordinatorOrAbove())
        {
            var currentUserId = GetCurrentUserId();
            if (!currentUserId.HasValue)
            {
                return Unauthorized(ApiResponseDTO<object>.Failure("User is not authenticated."));
            }
            employeeId = currentUserId;
        }

        var result = await _scoringService.CalculateReviewScoreAsync(id, cancellationToken);

        if (employeeId.HasValue)
        {
            var empScore = result.Employees.FirstOrDefault(e => e.EmployeeId == employeeId.Value);
            if (empScore == null)
            {
                return NotFound(ApiResponseDTO<EmployeeReviewScoreDTO>.Failure(
                    $"Employee '{employeeId.Value}' was not found in performance review '{id}'."));
            }

            return Ok(ApiResponseDTO<EmployeeReviewScoreDTO>.Success(empScore));
        }

        return Ok(ApiResponseDTO<ReviewResultDTO>.Success(result));
    }

    /// <summary>
    /// Submits or updates ratings for criteria in a review.
    /// Enforces SelfAssessment stage for self-scores and ManagerReview stage for manager-scores.
    /// Blocked when review is in Draft or Finalized status.
    /// </summary>
    [HttpPut("reviews/{id:guid}/ratings")]
    public async Task<IActionResult> UpdateRatings(
        Guid id,
        [FromBody] SubmitReviewRatingsDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Rating submission payload is required."));
        }

        var review = await _context.PerformanceReviews
            .FirstOrDefaultAsync(r => r.Id == id, cancellationToken);

        if (review == null)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Performance review with ID '{id}' was not found."));
        }

        if (review.Status == ReviewWorkflowStatus.Finalized)
        {
            return StatusCode(
                StatusCodes.Status422UnprocessableEntity,
                ApiResponseDTO<object>.Failure("Cannot modify ratings for a finalized performance review."));
        }

        if (review.Status == ReviewWorkflowStatus.Draft)
        {
            return StatusCode(
                StatusCodes.Status422UnprocessableEntity,
                ApiResponseDTO<object>.Failure(
                    "Ratings cannot be submitted while the review is in Draft status. Transition to SelfAssessment or ManagerReview first."));
        }

        if (review.Status != ReviewWorkflowStatus.SelfAssessment && review.Status != ReviewWorkflowStatus.ManagerReview)
        {
            return StatusCode(
                StatusCodes.Status422UnprocessableEntity,
                ApiResponseDTO<object>.Failure(
                    $"Ratings cannot be submitted while review is in '{review.Status}' stage. Ratings are only editable in SelfAssessment or ManagerReview."));
        }

        var targetEmployeeId = request.EmployeeId ?? review.EmployeeId;
        if (!targetEmployeeId.HasValue || targetEmployeeId.Value == Guid.Empty)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Employee ID is required for ratings submission."));
        }

        // Access and stage role enforcement
        if (review.Status == ReviewWorkflowStatus.SelfAssessment)
        {
            if (!CanAccessEmployeeData(targetEmployeeId.Value))
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<object>.Failure(
                        "Forbidden: You do not have permission to submit self-assessment ratings for another employee."));
            }

            if (!IsCoordinatorOrAbove())
            {
                var normalizedCheck = request.GetNormalizedRatings();
                if (normalizedCheck.Any(r => r.ManagerScore.HasValue || !string.IsNullOrEmpty(r.ManagerComment)))
                {
                    return BadRequest(ApiResponseDTO<object>.Failure(
                        "Employees cannot submit manager scores or comments during self-assessment."));
                }
            }
        }
        else if (review.Status == ReviewWorkflowStatus.ManagerReview)
        {
            if (!IsCoordinatorOrAbove())
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<object>.Failure(
                        "Forbidden: Only managers can submit ratings during the ManagerReview stage."));
            }
        }

        var normalizedRatings = request.GetNormalizedRatings();
        if (normalizedRatings.Count == 0)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("At least one criterion rating must be provided."));
        }

        // Validate score boundaries (1.0 to 5.0 scale)
        foreach (var item in normalizedRatings)
        {
            if (item.SelfScore.HasValue && (item.SelfScore.Value < 1.0 || item.SelfScore.Value > 5.0))
            {
                return BadRequest(ApiResponseDTO<object>.Failure(
                    $"Self-score {item.SelfScore.Value} is out of bounds. Ratings must be between 1.0 and 5.0."));
            }

            if (item.ManagerScore.HasValue && (item.ManagerScore.Value < 1.0 || item.ManagerScore.Value > 5.0))
            {
                return BadRequest(ApiResponseDTO<object>.Failure(
                    $"Manager-score {item.ManagerScore.Value} is out of bounds. Ratings must be between 1.0 and 5.0."));
            }
        }

        // Pre-fetch existing ratings in 1 query to avoid N+1 round-trips
        var existingRatings = await _context.CriterionRatings
            .Where(r => r.ReviewId == id && r.EmployeeId == targetEmployeeId.Value)
            .ToDictionaryAsync(r => r.CriterionId, cancellationToken);

        // Upsert ratings
        foreach (var item in normalizedRatings)
        {
            if (!existingRatings.TryGetValue(item.CriterionId, out var existing))
            {
                existing = new CriterionRating
                {
                    Id = Guid.NewGuid(),
                    ReviewId = id,
                    EmployeeId = targetEmployeeId.Value,
                    CriterionId = item.CriterionId,
                    CreatedAt = DateTime.UtcNow
                };
                _context.CriterionRatings.Add(existing);
                existingRatings[item.CriterionId] = existing;
            }

            if (review.Status == ReviewWorkflowStatus.SelfAssessment)
            {
                if (item.SelfScore.HasValue) existing.SelfScore = item.SelfScore.Value;
                if (item.SelfComment != null) existing.SelfComment = item.SelfComment;
            }
            else if (review.Status == ReviewWorkflowStatus.ManagerReview)
            {
                if (item.ManagerScore.HasValue) existing.ManagerScore = item.ManagerScore.Value;
                if (item.ManagerComment != null) existing.ManagerComment = item.ManagerComment;
            }

            existing.UpdatedAt = DateTime.UtcNow;
        }

        await _context.SaveChangesAsync(cancellationToken);

        return Ok(ApiResponseDTO<object>.Success(null, "Ratings saved successfully."));
    }

    /// <summary>
    /// Transitions a performance review to a target workflow status.
    /// Non-managers can only submit their own self-assessment (SelfAssessment -> ManagerReview)
    /// or acknowledge their review (Acknowledgment -> Finalized).
    /// </summary>
    [HttpPost("reviews/{id:guid}/transition")]
    public async Task<IActionResult> TransitionReviewStatus(
        Guid id,
        [FromBody] ReviewStatusTransitionDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<WorkflowTransitionResult>.Failure("Transition request payload is required."));
        }

        var review = await _context.PerformanceReviews
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.Id == id, cancellationToken);

        if (review == null)
        {
            return NotFound(ApiResponseDTO<WorkflowTransitionResult>.Failure(
                $"Performance review with ID '{id}' was not found."));
        }

        if (!IsCoordinatorOrAbove())
        {
            if (review.EmployeeId.HasValue && !CanAccessEmployeeData(review.EmployeeId.Value))
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<WorkflowTransitionResult>.Failure(
                        "Forbidden: You do not have permission to transition another employee's performance review."));
            }

            // Non-managers may only submit self-assessment or acknowledge review
            var isPermittedNonManagerTransition =
                (review.Status == ReviewWorkflowStatus.SelfAssessment && request.TargetStatus == ReviewWorkflowStatus.ManagerReview) ||
                (review.Status == ReviewWorkflowStatus.Acknowledgment && request.TargetStatus == ReviewWorkflowStatus.Finalized);

            if (!isPermittedNonManagerTransition)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<WorkflowTransitionResult>.Failure(
                        "Forbidden: Only managers can perform this workflow transition."));
            }
        }

        var currentUserId = GetCurrentUserId() ?? Guid.Empty;
        var result = await _workflowService.TransitionStatusAsync(
            id, request.TargetStatus, currentUserId, cancellationToken);

        if (!result.IsSuccess)
        {
            return StatusCode(
                result.StatusCode,
                ApiResponseDTO<WorkflowTransitionResult>.Failure(
                    result.ErrorMessage ?? "Review workflow transition failed."));
        }

        return Ok(ApiResponseDTO<WorkflowTransitionResult>.Success(
            result, $"Review transitioned to '{result.NewStatus}' successfully."));
    }

    #endregion

    #region AI Recommendation Endpoints

    /// <summary>
    /// Generates or regenerates an AI-powered performance recommendation for a specific employee within a review.
    /// Restricted to Managers and Administrators. Returns 422 if the evaluation template has AI recommendations disabled.
    /// </summary>
    [HttpPost("reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> GenerateAiRecommendation(
        Guid reviewId,
        Guid employeeId,
        CancellationToken cancellationToken = default)
    {
        if (_aiService == null)
        {
            return StatusCode(
                StatusCodes.Status503ServiceUnavailable,
                ApiResponseDTO<object>.Failure("AI recommendation service is not configured."));
        }

        var managerId = GetCurrentUserId() ?? Guid.Empty;
        var result = await _aiService.GenerateRecommendationAsync(
            reviewId, employeeId, managerId, cancellationToken);

        if (!result.IsSuccess)
        {
            return StatusCode(
                result.StatusCode,
                ApiResponseDTO<object>.Failure(result.ErrorMessage ?? "Failed to generate AI recommendation."));
        }

        var dto = result.Recommendation!.ToDTO();
        return Ok(ApiResponseDTO<AiRecommendationDTO>.Success(
            dto, "AI recommendation generated successfully."));
    }

    /// <summary>
    /// Updates an existing AI recommendation (e.g. approve, reject, edit summary/items, manual override).
    /// Restricted to Managers and Administrators. Does NOT mutate review scores or review workflow status.
    /// </summary>
    [HttpPut("reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> UpdateAiRecommendation(
        Guid reviewId,
        Guid employeeId,
        [FromBody] UpdateAiRecommendationDTO request,
        CancellationToken cancellationToken = default)
    {
        if (_aiService == null)
        {
            return StatusCode(
                StatusCodes.Status503ServiceUnavailable,
                ApiResponseDTO<object>.Failure("AI recommendation service is not configured."));
        }

        if (request == null)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Update payload is required."));
        }

        var reviewerId = GetCurrentUserId() ?? Guid.Empty;
        var result = await _aiService.UpdateRecommendationAsync(
            reviewId, employeeId, request, reviewerId, cancellationToken);

        if (!result.IsSuccess)
        {
            return StatusCode(
                result.StatusCode,
                ApiResponseDTO<object>.Failure(result.ErrorMessage ?? "Failed to update AI recommendation."));
        }

        var dto = result.Recommendation!.ToDTO();
        return Ok(ApiResponseDTO<AiRecommendationDTO>.Success(
            dto, "AI recommendation updated successfully."));
    }

    /// <summary>
    /// Retrieves the AI recommendation for a specific employee within a review.
    /// Managers can view recommendations in any status; employees can only view their own Approved recommendations.
    /// </summary>
    [HttpGet("reviews/{reviewId:guid}/ai-recommend/{employeeId:guid}")]
    public async Task<IActionResult> GetAiRecommendation(
        Guid reviewId,
        Guid employeeId,
        CancellationToken cancellationToken = default)
    {
        if (_aiService == null)
        {
            return StatusCode(
                StatusCodes.Status503ServiceUnavailable,
                ApiResponseDTO<object>.Failure("AI recommendation service is not configured."));
        }

        if (!CanAccessEmployeeData(employeeId))
        {
            return Forbid();
        }

        var recommendation = await _aiService.GetRecommendationAsync(
            reviewId, employeeId, cancellationToken);

        if (recommendation == null)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"AI recommendation not found for review '{reviewId}' and employee '{employeeId}'."));
        }

        // Non-manager employees can only view recommendations that have been Approved
        if (!IsCoordinatorOrAbove() && recommendation.Status != AiRecommendationStatus.Approved)
        {
            return StatusCode(
                StatusCodes.Status403Forbidden,
                ApiResponseDTO<object>.Failure("AI recommendation is not yet approved by reviewer."));
        }

        var dto = recommendation.ToDTO();
        return Ok(ApiResponseDTO<AiRecommendationDTO>.Success(dto));
    }

    #endregion

    #region Development Plan Endpoints

    /// <summary>
    /// Retrieves development plan items for a specific employee within a performance review.
    /// Access is restricted to Managers or the target employee themselves.
    /// </summary>
    [HttpGet("reviews/{reviewId:guid}/development-plan/{employeeId:guid}")]
    public async Task<IActionResult> GetReviewDevelopmentPlan(
        Guid reviewId,
        Guid employeeId,
        CancellationToken cancellationToken = default)
    {
        if (!CanAccessEmployeeData(employeeId))
        {
            return StatusCode(
                StatusCodes.Status403Forbidden,
                ApiResponseDTO<object>.Failure("Forbidden: You do not have permission to view another employee's development plan."));
        }

        var reviewExists = await _context.PerformanceReviews
            .AsNoTracking()
            .AnyAsync(r => r.Id == reviewId, cancellationToken);

        if (!reviewExists)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Performance review with ID '{reviewId}' was not found."));
        }

        var items = await _context.DevelopmentPlanItems
            .AsNoTracking()
            .Include(i => i.Employee)
            .Include(i => i.Review)
            .Include(i => i.CompletedBy)
            .Include(i => i.CreatedBy)
            .Where(i => i.ReviewId == reviewId && i.EmployeeId == employeeId)
            .OrderBy(i => i.CreatedAt)
            .ToListAsync(cancellationToken);

        var dtos = items.Select(i => i.ToDTO()).ToList();
        return Ok(ApiResponseDTO<List<DevelopmentPlanItemDTO>>.Success(dtos));
    }

    /// <summary>
    /// Creates one or more development plan items for an employee within a performance review.
    /// Restricted to Managers and Administrators. Blocked if an AI recommendation is still in Pending status.
    /// </summary>
    [HttpPost("reviews/{reviewId:guid}/development-plan/{employeeId:guid}")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> CreateDevelopmentPlan(
        Guid reviewId,
        Guid employeeId,
        [FromBody] CreateDevelopmentPlanRequestDTO request,
        CancellationToken cancellationToken = default)
    {
        if (!IsCoordinatorOrAbove())
        {
            return StatusCode(
                StatusCodes.Status403Forbidden,
                ApiResponseDTO<object>.Failure("Forbidden: Only managers and administrators can create development plan items."));
        }

        if (request == null)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Plan item configuration is required."));
        }

        var itemsToCreate = request.GetNormalizedItems();
        if (itemsToCreate.Count == 0)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("At least one development plan item with a valid description is required."));
        }

        var reviewExists = await _context.PerformanceReviews
            .AsNoTracking()
            .AnyAsync(r => r.Id == reviewId, cancellationToken);

        if (!reviewExists)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Performance review with ID '{reviewId}' was not found."));
        }

        var employeeExists = await _context.Users
            .AsNoTracking()
            .AnyAsync(u => u.Id == employeeId, cancellationToken);

        if (!employeeExists)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Employee with ID '{employeeId}' was not found."));
        }

        // Rule: plan creation blocked when AI recommendation is Pending
        var aiRecommendation = await _context.AiRecommendations
            .AsNoTracking()
            .FirstOrDefaultAsync(r => r.ReviewId == reviewId && r.EmployeeId == employeeId, cancellationToken);

        if (aiRecommendation != null && aiRecommendation.Status == AiRecommendationStatus.Pending)
        {
            return StatusCode(
                StatusCodes.Status422UnprocessableEntity,
                ApiResponseDTO<object>.Failure("Cannot create development plan items while AI recommendation is pending review. Please approve, reject, or manually override the recommendation first."));
        }

        var currentUserId = GetCurrentUserId();
        var createdEntities = new List<DevelopmentPlanItem>();

        foreach (var itemDto in itemsToCreate)
        {
            var entity = new DevelopmentPlanItem
            {
                Id = Guid.NewGuid(),
                ReviewId = reviewId,
                EmployeeId = employeeId,
                Description = itemDto.Description.Trim(),
                SuccessMeasure = itemDto.SuccessMeasure?.Trim(),
                Timeframe = itemDto.Timeframe?.Trim(),
                TargetCompletionDate = itemDto.TargetCompletionDate,
                ManagerNotes = itemDto.ManagerNotes?.Trim(),
                CreatedById = currentUserId,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow,
                IsCompleted = false
            };

            createdEntities.Add(entity);
            _context.DevelopmentPlanItems.Add(entity);
        }

        await _context.SaveChangesAsync(cancellationToken);

        var createdIds = createdEntities.Select(e => e.Id).ToList();
        var savedItems = await _context.DevelopmentPlanItems
            .AsNoTracking()
            .Include(i => i.Employee)
            .Include(i => i.Review)
            .Include(i => i.CompletedBy)
            .Include(i => i.CreatedBy)
            .Where(i => createdIds.Contains(i.Id))
            .OrderBy(i => i.CreatedAt)
            .ToListAsync(cancellationToken);

        var resultDtos = savedItems.Select(i => i.ToDTO()).ToList();
        return StatusCode(
            StatusCodes.Status201Created,
            ApiResponseDTO<List<DevelopmentPlanItemDTO>>.Success(
                resultDtos,
                $"{resultDtos.Count} development plan item(s) created successfully."));
    }

    /// <summary>
    /// Updates an existing development plan item.
    /// Employees can complete their own items and update employee notes.
    /// Managers can update all fields including description, timeframe, and manager notes.
    /// Non-managers updating items belonging to others are blocked with 403 Forbidden.
    /// </summary>
    [HttpPut("development-plan/{itemId:guid}")]
    public async Task<IActionResult> UpdateDevelopmentPlanItem(
        Guid itemId,
        [FromBody] UpdateDevelopmentPlanItemDTO request,
        CancellationToken cancellationToken = default)
    {
        if (request == null)
        {
            return BadRequest(ApiResponseDTO<object>.Failure("Update payload is required."));
        }

        var item = await _context.DevelopmentPlanItems
            .Include(i => i.Employee)
            .Include(i => i.Review)
            .Include(i => i.CompletedBy)
            .Include(i => i.CreatedBy)
            .FirstOrDefaultAsync(i => i.Id == itemId, cancellationToken);

        if (item == null)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Development plan item with ID '{itemId}' was not found."));
        }

        var isManager = IsCoordinatorOrAbove();
        var currentUserId = GetCurrentUserId();

        if (!isManager)
        {
            // Non-manager: must be authenticated and must be the owner of this plan item
            if (!currentUserId.HasValue || item.EmployeeId != currentUserId.Value)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<object>.Failure("Forbidden: You do not have permission to update another employee's development plan item."));
            }

            // Employee is completing or commenting on their own item
            if (request.IsCompleted.HasValue)
            {
                if (request.IsCompleted.Value && !item.IsCompleted)
                {
                    item.IsCompleted = true;
                    item.CompletedAt = DateTime.UtcNow;
                    item.CompletedById = currentUserId;
                }
                else if (!request.IsCompleted.Value && item.IsCompleted)
                {
                    item.IsCompleted = false;
                    item.CompletedAt = null;
                    item.CompletedById = null;
                }
            }

            if (request.EmployeeNotes != null)
            {
                item.EmployeeNotes = request.EmployeeNotes.Trim();
            }
        }
        else
        {
            // Manager/Admin: can update all fields
            if (!string.IsNullOrWhiteSpace(request.Description))
            {
                item.Description = request.Description.Trim();
            }

            if (request.SuccessMeasure != null)
            {
                item.SuccessMeasure = request.SuccessMeasure.Trim();
            }

            if (request.Timeframe != null)
            {
                item.Timeframe = request.Timeframe.Trim();
            }

            if (request.TargetCompletionDate.HasValue)
            {
                item.TargetCompletionDate = request.TargetCompletionDate;
            }

            if (request.ManagerNotes != null)
            {
                item.ManagerNotes = request.ManagerNotes.Trim();
            }

            if (request.EmployeeNotes != null)
            {
                item.EmployeeNotes = request.EmployeeNotes.Trim();
            }

            if (request.IsCompleted.HasValue)
            {
                if (request.IsCompleted.Value && !item.IsCompleted)
                {
                    item.IsCompleted = true;
                    item.CompletedAt = DateTime.UtcNow;
                    item.CompletedById = currentUserId;
                }
                else if (!request.IsCompleted.Value && item.IsCompleted)
                {
                    item.IsCompleted = false;
                    item.CompletedAt = null;
                    item.CompletedById = null;
                }
            }
        }

        item.UpdatedAt = DateTime.UtcNow;
        await _context.SaveChangesAsync(cancellationToken);

        return Ok(ApiResponseDTO<DevelopmentPlanItemDTO>.Success(
            item.ToDTO(),
            "Development plan item updated successfully."));
    }

    /// <summary>
    /// Retrieves all development plan items for a specific employee across all reviews.
    /// Can be filtered by completion status and review ID.
    /// Restricted to Managers or the employee themselves.
    /// </summary>
    [HttpGet("employees/{employeeId:guid}/development-plan")]
    public async Task<IActionResult> GetEmployeeDevelopmentPlans(
        Guid employeeId,
        [FromQuery] bool? isCompleted,
        [FromQuery] Guid? reviewId,
        CancellationToken cancellationToken = default)
    {
        if (!CanAccessEmployeeData(employeeId))
        {
            return StatusCode(
                StatusCodes.Status403Forbidden,
                ApiResponseDTO<object>.Failure("Forbidden: You do not have permission to view another employee's development plan."));
        }

        var query = _context.DevelopmentPlanItems
            .AsNoTracking()
            .Include(i => i.Employee)
            .Include(i => i.Review)
            .Include(i => i.CompletedBy)
            .Include(i => i.CreatedBy)
            .Where(i => i.EmployeeId == employeeId)
            .AsQueryable();

        if (isCompleted.HasValue)
        {
            query = query.Where(i => i.IsCompleted == isCompleted.Value);
        }

        if (reviewId.HasValue)
        {
            query = query.Where(i => i.ReviewId == reviewId.Value);
        }

        var items = await query
            .OrderByDescending(i => i.CreatedAt)
            .ToListAsync(cancellationToken);

        var dtos = items.Select(i => i.ToDTO()).ToList();
        return Ok(ApiResponseDTO<List<DevelopmentPlanItemDTO>>.Success(dtos));
    }

    #endregion

    #region CSV Export Endpoints

    /// <summary>
    /// Exports performance review evaluation results to RFC 4180 compliant CSV format.
    /// Employs formula injection guards (=+-@) and excludes AI recommendation text.
    /// Scoped to the caller's permissions (employees only see their own records).
    /// </summary>
    [HttpGet("reviews/{id:guid}/export/csv")]
    public async Task<IActionResult> ExportReviewCsv(
        Guid id,
        CancellationToken cancellationToken = default)
    {
        var isCoordinatorOrAbove = IsCoordinatorOrAbove();
        var currentUserId = isCoordinatorOrAbove ? null : GetCurrentUserId();
        if (!isCoordinatorOrAbove && !currentUserId.HasValue)
        {
            return Unauthorized(ApiResponseDTO<object>.Failure("User is not authenticated."));
        }

        var review = await _context.PerformanceReviews
            .AsNoTracking()
            .Where(r => r.Id == id)
            .Select(r => new
            {
                r.Id,
                r.Title,
                r.Scope,
                r.EmployeeId,
                HasRatingForCurrentUser = !isCoordinatorOrAbove &&
                    r.Ratings.Any(rt => rt.EmployeeId == currentUserId!.Value)
            })
            .FirstOrDefaultAsync(cancellationToken);

        if (review == null)
        {
            return NotFound(ApiResponseDTO<object>.Failure(
                $"Performance review with ID '{id}' was not found."));
        }

        if (!isCoordinatorOrAbove)
        {
            if (review.Scope == ReviewScope.Individual)
            {
                if (review.EmployeeId != currentUserId!.Value)
                {
                    return StatusCode(
                        StatusCodes.Status403Forbidden,
                        ApiResponseDTO<object>.Failure(
                            "Forbidden: You do not have permission to export another employee's performance review."));
                }
            }
            else
            {
                var isIncluded = review.HasRatingForCurrentUser ||
                                 review.EmployeeId == currentUserId!.Value;

                if (!isIncluded)
                {
                    return StatusCode(
                        StatusCodes.Status403Forbidden,
                        ApiResponseDTO<object>.Failure(
                            "Forbidden: You do not have permission to export this performance review."));
                }
            }
        }

        var result = await _scoringService.CalculateReviewScoreAsync(id, cancellationToken);

        if (!isCoordinatorOrAbove)
        {
            result.Employees = result.Employees
                .Where(e => e.EmployeeId == currentUserId!.Value)
                .ToList();

            if (result.Employees.Count == 0)
            {
                return StatusCode(
                    StatusCodes.Status403Forbidden,
                    ApiResponseDTO<object>.Failure(
                        "Forbidden: You do not have permission to export this performance review."));
            }
        }

        var exporter = _csvExportService ?? new PerformanceReviewCsvExportService(_scoringService);
        var csvBytes = exporter.ExportReviewToCsv(result);

        var safeTitle = string.Join("_", (review.Title ?? "performance_review").Split(Path.GetInvalidFileNameChars()));
        var fileName = $"{safeTitle}_{id}.csv";

        return File(csvBytes, "text/csv; charset=utf-8", fileName);
    }

    #endregion

    #region Helper Methods

    private Guid? GetCurrentUserId()
    {
        if (ControllerContext?.HttpContext == null)
            return null;

        var idStr = User?.FindFirst(ClaimTypes.NameIdentifier)?.Value
                    ?? User?.FindFirst("sub")?.Value
                    ?? User?.FindFirst("nameid")?.Value
                    ?? User?.FindFirst("id")?.Value;
        return Guid.TryParse(idStr, out var id) ? id : null;
    }

    private bool IsCoordinatorOrAbove()
    {
        if (ControllerContext?.HttpContext == null)
            return true;

        if (User == null)
            return false;

        var roleClaim = User.FindFirst(ClaimTypes.Role)?.Value ?? User.FindFirst("role")?.Value;
        if (!string.IsNullOrEmpty(roleClaim) &&
            (roleClaim.Equals("Manager", StringComparison.OrdinalIgnoreCase) ||
             roleClaim.Equals("Coordinator", StringComparison.OrdinalIgnoreCase) ||
             roleClaim.Equals("Admin", StringComparison.OrdinalIgnoreCase) ||
             roleClaim.Equals("SystemAdmin", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }

        return User.IsInRole(UserRole.Manager.ToString()) ||
               User.IsInRole(UserRole.Coordinator.ToString()) ||
               User.IsInRole("Admin") ||
               User.IsInRole("SystemAdmin");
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

    private static PerformanceReviewSummaryDTO MapToSummaryDTO(PerformanceReview review, string templateTitle)
    {
        return new PerformanceReviewSummaryDTO
        {
            Id = review.Id,
            TemplateId = review.TemplateId,
            TemplateTitle = templateTitle,
            Title = review.Title,
            Description = review.Description,
            Scope = review.Scope,
            Status = review.Status,
            PeriodStart = review.PeriodStart,
            PeriodEnd = review.PeriodEnd,
            DepartmentId = review.DepartmentId,
            DepartmentName = review.Department?.Name,
            TeamId = review.TeamId,
            TeamName = review.Team?.Name,
            EmployeeId = review.EmployeeId,
            EmployeeName = review.Employee != null
                ? $"{review.Employee.FirstName} {review.Employee.LastName}".Trim()
                : null,
            ReviewerId = review.ReviewerId,
            ReviewerName = review.Reviewer != null
                ? $"{review.Reviewer.FirstName} {review.Reviewer.LastName}".Trim()
                : null,
            IsFinalized = review.Status == ReviewWorkflowStatus.Finalized,
            FinalizedAt = review.FinalizedAt,
            CreatedAt = review.CreatedAt,
            UpdatedAt = review.UpdatedAt
        };
    }

    #endregion
}
