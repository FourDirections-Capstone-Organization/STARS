using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.DmsIntegration;
using Backend.Modules.RoleBasedAccessControl;

namespace Backend.Controllers;

[ApiController]
public class DmsIntegrationController : ControllerBase
{
    private readonly IDmsIntegrationService _dmsService;
    private readonly AppDbContext _db;
    private readonly DmsIntegrationSettings _settings;
    private readonly ILogger<DmsIntegrationController> _logger;
    private readonly IDmsWebhookQueue? _queue;

    public DmsIntegrationController(
        IDmsIntegrationService dmsService,
        AppDbContext db,
        IOptions<DmsIntegrationSettings> settings,
        ILogger<DmsIntegrationController> logger,
        IDmsWebhookQueue? queue = null)
    {
        _dmsService = dmsService;
        _db = db;
        _settings = settings.Value;
        _logger = logger;
        _queue = queue;
    }

    private Guid? GetUserId()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        return Guid.TryParse(idStr, out var id) ? id : null;
    }

    private IActionResult? ValidateApiKey()
    {
        if (string.IsNullOrWhiteSpace(_settings.InboundApiKey))
            return StatusCode(503, ApiResponseDTO<object>.Failure("DMS integration is not configured on this server."));

        var key = Request.Headers[DmsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        return DmsIntegrationService.ValidateApiKey(key, _settings.InboundApiKey)
            ? null
            : Unauthorized(ApiResponseDTO<object>.Failure("Invalid or missing API key."));
    }

    // ─── STARS User Endpoints (JWT Guarded) ───────────────────────────────────

    /// <summary>
    /// Attach or update recipient and delivery address details for a task.
    /// </summary>
    [HttpPut("api/dms-integration/tasks/{taskId:guid}/delivery-details")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> UpsertDeliveryDetail(Guid taskId, [FromBody] UpsertTaskDeliveryDetailDTO dto)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _dmsService.UpsertDeliveryDetailAsync(taskId, dto, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Retrieve delivery recipient details and DMS tracking sync state for a task.
    /// </summary>
    [HttpGet("api/dms-integration/tasks/{taskId:guid}/delivery-details")]
    [Authorize]
    public async Task<IActionResult> GetDeliveryDetail(Guid taskId)
    {
        var result = await _dmsService.GetDeliveryDetailAsync(taskId);
        return result.IsSuccess ? Ok(result) : NotFound(result);
    }

    /// <summary>
    /// Retrieve all delivery orders across tasks for the Delivery Summary tab.
    /// </summary>
    [HttpGet("api/dms-integration/deliveries")]
    [Authorize]
    public async Task<IActionResult> GetAllDeliveries()
    {
        var result = await _dmsService.GetAllDeliveriesAsync();
        return Ok(result);
    }

    /// <summary>
    /// Retrieve unassigned/pending delivery orders from DMS that require pre-delivery validation in STARS.
    /// </summary>
    [HttpGet("api/dms-integration/pending-orders")]
    [Authorize]
    public async Task<IActionResult> GetPendingOrders()
    {
        var result = await _dmsService.GetPendingOrdersAsync();
        return Ok(result);
    }

    /// <summary>
    /// Manually trigger or retry sending a task's delivery order to DMS.
    /// </summary>
    [HttpPost("api/dms-integration/tasks/{taskId:guid}/resend")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> ResendToDms(Guid taskId)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _dmsService.CreateDeliveryOrderForTaskAsync(taskId, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 2: Synchronize delivery status and milestone tracking directly from DMS.
    /// Safe to call repeatedly without causing redundant order re-creation.
    /// </summary>
    [HttpPost("api/dms-integration/tasks/{taskId:guid}/sync")]
    [Authorize]
    public async Task<IActionResult> SyncFromDms(Guid taskId)
    {
        var userId = GetUserId();
        var result = await _dmsService.SyncDeliveryStatusForTaskAsync(taskId, userId);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Retrieve Proof of Delivery (POD) details and preview metadata for a task with RBAC enforcement.
    /// </summary>
    [HttpGet("api/dms-integration/tasks/{taskId:guid}/pod")]
    [Authorize]
    public async Task<IActionResult> GetTaskPod(Guid taskId)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var userRoleStr = User.FindFirst(ClaimTypes.Role)?.Value;
        if (!Enum.TryParse<UserRole>(userRoleStr, true, out var userRole))
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid role"));

        var result = await _dmsService.GetTaskPodAsync(taskId, userId.Value, userRole);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("Access denied"))
                return StatusCode(403, result);
            return NotFound(result);
        }

        return Ok(result);
    }

    /// <summary>
    /// Download or preview Proof of Delivery (POD) file with RBAC enforcement.
    /// </summary>
    [HttpGet("api/dms-integration/tasks/{taskId:guid}/pod/download")]
    [Authorize]
    public async Task<IActionResult> DownloadTaskPod(Guid taskId, [FromQuery] bool inline = false)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var userRoleStr = User.FindFirst(ClaimTypes.Role)?.Value;
        if (!Enum.TryParse<UserRole>(userRoleStr, true, out var userRole))
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid role"));

        var fileResult = await _dmsService.DownloadTaskPodAsync(taskId, userId.Value, userRole);
        if (fileResult == null || fileResult.Value.FileBytes == null)
            return NotFound(ApiResponseDTO<object>.Failure("Proof of Delivery file not found or access denied"));

        // RFC 9110/9111: private keeps the POD in this user's browser only; the ETag lets repeat
        // previews revalidate with a 304 instead of downloading the image again.
        var etag = fileResult.Value.ETag;
        Response.Headers.ETag = etag;
        Response.Headers.CacheControl = "private, max-age=300";

        // If-None-Match uses the weak comparison, so a W/ prefix still matches.
        var ifNoneMatch = Request.Headers.IfNoneMatch.ToString();
        if (!string.IsNullOrEmpty(ifNoneMatch) &&
            ifNoneMatch.Split(',').Select(t => t.Trim()).Any(t => t == "*" || t == etag || t == "W/" + etag))
        {
            return StatusCode(StatusCodes.Status304NotModified);
        }

        if (inline)
        {
            return File(fileResult.Value.FileBytes, fileResult.Value.ContentType);
        }

        return File(fileResult.Value.FileBytes, fileResult.Value.ContentType, fileResult.Value.FileName);
    }

    // ─── Machine-to-Machine Endpoints (API Key Guarded) ──────────────────────

    /// <summary>
    /// Integration 2: DMS pushes real-time delivery status updates / POD completion to STARS.
    /// </summary>
    [HttpPost("api/integration/dms/status")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveStatusUpdate([FromBody] DmsStatusWebhookDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.ProcessStatusUpdateAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 3: DMS pushes scheduled batch delivery completion records for performance analytics.
    /// </summary>
    [HttpPost("api/integration/dms/performance-batch")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceivePerformanceBatch([FromBody] DmsPerformanceBatchDTO batch)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.ProcessPerformanceBatchAsync(batch);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: DMS pushes failed delivery / pickup events to STARS.
    /// Automatically creates a follow-up task or logs an attempt update remark on existing follow-up task.
    /// If attemptCount >= 3, sets result to Return to Sender and sends to DMS.
    /// </summary>
    [HttpPost("api/integration/dms/failure-followup")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveFailureFollowUp([FromBody] DmsFailureFollowUpDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.ProcessFailureFollowUpAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: Receives recipient redelivery requests and appends to follow-up task.
    /// </summary>
    [HttpPost("api/integration/dms/redelivery-request")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveRedeliveryRequest([FromBody] StarsRedeliveryRequestDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.ProcessRecipientRedeliveryRequestAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: Coordinator submits redelivery decision (Approved / Rejected / Return to Sender).
    /// Enforces date validation: Redelivery date cannot be the same day as approval.
    /// Transmits result to DMS machine-to-machine.
    /// </summary>
    [HttpPost("api/integration/dms/redelivery-decision")]
    [AllowAnonymous]
    public async Task<IActionResult> SubmitRedeliveryDecision([FromBody] StarsRedeliveryDecisionDTO dto)
    {
        var apiKey = Request.Headers[DmsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = DmsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        string? approverName = null;
        if (!hasApiKey)
        {
            var isAuth = User.Identity?.IsAuthenticated == true;
            var roleClaim = User.FindFirst(ClaimTypes.Role)?.Value 
                         ?? User.FindFirst("role")?.Value 
                         ?? User.Claims.FirstOrDefault(c => c.Type.EndsWith("/role", StringComparison.OrdinalIgnoreCase))?.Value;

            bool isAuthorizedRole = string.Equals(roleClaim, "Coordinator", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(roleClaim, "Manager", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(roleClaim, "SystemAdmin", StringComparison.OrdinalIgnoreCase)
                                 || string.Equals(roleClaim, "Admin", StringComparison.OrdinalIgnoreCase);

            if (!isAuth || !isAuthorizedRole)
            {
                return Unauthorized(new { message = "Unauthorized: A valid X-Api-Key or Coordinator/Manager session is required." });
            }
            approverName = User.Identity?.Name ?? roleClaim;
        }

        var result = await _dmsService.ProcessCoordinatorDecisionAsync(dto, approverName);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: Evaluates open follow-up tasks past the 2-day window with no approved request and triggers Return to Sender.
    /// </summary>
    [HttpPost("api/integration/dms/check-expired-windows")]
    [AllowAnonymous]
    public async Task<IActionResult> CheckExpiredWindows()
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.CheckExpiredRedeliveryWindowsAsync();
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 5: DMS pushes delivery order cancellation to STARS.
    /// Preserves task FSM status (Completed), logs cancellation remark, and notifies Coordinator & Manager.
    /// </summary>
    [HttpPost("api/integration/dms/cancellation")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveOrderCancellation([FromBody] DmsOrderCancellationDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.ProcessOrderCancellationAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Merged performance summary reporting on-time vs late delivery rates.
    /// Accessible via API Key (machine-to-machine) or Manager/Coordinator/Admin/SystemAdmin JWT.
    /// </summary>
    [HttpGet("api/integration/dms/performance-summary")]
    [AllowAnonymous]
    public async Task<IActionResult> GetPerformanceSummary([FromQuery] string? driverId)
    {
        // 1. Check for valid M2M API key
        var apiKey = Request.Headers[DmsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = DmsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        if (!hasApiKey)
        {
            // 2. Resilient check for authenticated user session
            var isAuth = User.Identity?.IsAuthenticated == true;
            var roleClaim = User.FindFirst(ClaimTypes.Role)?.Value 
                         ?? User.FindFirst("role")?.Value 
                         ?? User.Claims.FirstOrDefault(c => c.Type.EndsWith("/role", StringComparison.OrdinalIgnoreCase))?.Value;

            bool isAuthorizedRole = !string.IsNullOrWhiteSpace(roleClaim) && (
                string.Equals(roleClaim, "Manager", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(roleClaim, "Coordinator", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(roleClaim, "Admin", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(roleClaim, "SystemAdmin", StringComparison.OrdinalIgnoreCase)
            );

            bool hasRoleMembership = User.IsInRole("Manager") || 
                                     User.IsInRole("Coordinator") || 
                                     User.IsInRole("Admin") || 
                                     User.IsInRole("SystemAdmin");

            if (!isAuth || (!isAuthorizedRole && !hasRoleMembership))
            {
                return Unauthorized(ApiResponseDTO<object>.Failure(
                    "Authentication required (valid API key or Coordinator/Manager session)."));
            }
        }

        var result = await _dmsService.GetPerformanceSummaryAsync(driverId);
        return Ok(result);
    }

    /// <summary>
    /// Machine-to-machine trigger: Initiates Integration 1 (STARS Task -> DMS Delivery Order).
    /// Dispatches a task to DMS and receives the generated Waybill. Guarded by API key.
    /// </summary>
    [HttpPost("api/integration/dms/dispatch")]
    [AllowAnonymous]
    public async Task<IActionResult> TriggerDispatch([FromBody] TriggerDispatchDTO? dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        try
        {
            Guid targetTaskId;
            if (dto?.TaskId.HasValue == true && dto.TaskId.Value != Guid.Empty)
            {
                targetTaskId = dto.TaskId.Value;
            }
            else
            {
                var existingTask = await _db.Tasks.FirstOrDefaultAsync();
                if (existingTask == null)
                {
                    return BadRequest(ApiResponseDTO<object>.Failure("No tasks available in database to dispatch. Please specify a valid TaskId."));
                }
                targetTaskId = existingTask.Id;
            }

            var result = await _dmsService.CreateDeliveryOrderForTaskAsync(targetTaskId, forceApproved: true);
            return result.IsSuccess ? Ok(result) : BadRequest(result);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "TriggerDispatch failed for taskId");
            return StatusCode(500, ApiResponseDTO<object>.Failure("An unexpected error occurred while processing dispatch."));
        }
    }

    /// <summary>
    /// Retrieve delivery recipient details and DMS tracking sync state for a task via API key.
    /// </summary>
    [HttpGet("api/integration/dms/tasks/{taskId:guid}/delivery-details")]
    [AllowAnonymous]
    public async Task<IActionResult> GetDeliveryDetailM2M(Guid taskId)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _dmsService.GetDeliveryDetailAsync(taskId);
        return result.IsSuccess ? Ok(result) : NotFound(result);
    }
}
