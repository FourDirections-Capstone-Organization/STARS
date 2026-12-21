using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Microsoft.EntityFrameworkCore;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.FomsIntegration;
using Backend.Modules.RoleBasedAccessControl;
using Backend.Modules.TaskManagement;

namespace Backend.Controllers;

[ApiController]
public class FomsIntegrationController : ControllerBase
{
    private readonly IFomsIntegrationService _fomsService;
    private readonly AppDbContext _db;
    private readonly FomsIntegrationSettings _settings;
    private readonly IAttachmentService _attachmentService;

    // Defects #97 / #101: proof documents accepted by upload-proof.
    private static readonly HashSet<string> ProofFileExtensions =
        new(StringComparer.OrdinalIgnoreCase) { ".pdf", ".png", ".jpg", ".jpeg", ".webp" };
    private const long ProofMaxBytes = 10L * 1024 * 1024;

    public FomsIntegrationController(
        IFomsIntegrationService fomsService,
        AppDbContext db,
        IOptions<FomsIntegrationSettings> settings,
        IAttachmentService attachmentService)
    {
        _fomsService = fomsService;
        _db = db;
        _settings = settings.Value;
        _attachmentService = attachmentService;
    }

    private Guid? GetUserId()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        return Guid.TryParse(idStr, out var id) ? id : null;
    }

    private IActionResult? ValidateApiKey()
    {
        if (string.IsNullOrWhiteSpace(_settings.InboundApiKey))
            return StatusCode(503, ApiResponseDTO<object>.Failure("FOMS integration is not configured on this server."));

        var key = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        return FomsIntegrationService.ValidateApiKey(key, _settings.InboundApiKey)
            ? null
            : Unauthorized(ApiResponseDTO<object>.Failure("Invalid or missing API key."));
    }

    // ─── STARS Internal User Endpoints (JWT Guarded) ──────────────────────────

    /// <summary>
    /// Retrieve invoice endorsement details for a specific STARS task.
    /// </summary>
    [HttpGet("api/foms-integration/tasks/{taskId:guid}/endorsement-details")]
    [Authorize]
    public async Task<IActionResult> GetEndorsementDetail(Guid taskId)
    {
        var result = await _fomsService.GetEndorsementDetailAsync(taskId);
        return result.IsSuccess ? Ok(result) : NotFound(result);
    }

    /// <summary>
    /// Assignee submits actual received date and signed receiving copy URL for an endorsement task.
    /// </summary>
    [HttpPut("api/foms-integration/tasks/{taskId:guid}/sign-endorsement")]
    [Authorize]
    public async Task<IActionResult> SubmitSignedEndorsement(Guid taskId, [FromBody] SubmitSignedEndorsementDTO dto)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _fomsService.SubmitSignedEndorsementAsync(taskId, dto, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Defects #97 / #101: lets the assignee (not only Coordinators) upload the signed receiving copy or the
    /// corrected receipt as a real file. Returns a signed URL that the sign-endorsement / submit-correction
    /// calls store and forward to FOMS.
    /// </summary>
    [HttpPost("api/foms-integration/tasks/{taskId:guid}/upload-proof")]
    [Authorize]
    public async Task<IActionResult> UploadProof(Guid taskId, IFormFile? file)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        if (file == null || file.Length == 0)
            return BadRequest(ApiResponseDTO<object>.Failure("No file provided."));

        var extension = Path.GetExtension(file.FileName ?? string.Empty);
        if (string.IsNullOrEmpty(extension) || !ProofFileExtensions.Contains(extension))
            return BadRequest(ApiResponseDTO<object>.Failure("Unsupported file format. Allowed: PDF, PNG, JPG, JPEG, WEBP."));
        if (file.Length > ProofMaxBytes)
            return BadRequest(ApiResponseDTO<object>.Failure("File exceeds the maximum allowed size (10MB)."));

        var caller = await _db.Users.AsNoTracking()
            .Where(u => u.Id == userId.Value)
            .Select(u => new { u.Role, u.IsActive, u.IsDeactivated })
            .FirstOrDefaultAsync();
        if (caller == null || !caller.IsActive || caller.IsDeactivated)
            return StatusCode(403, ApiResponseDTO<object>.Failure("Your account is not active."));

        var task = await _db.Tasks.AsNoTracking()
            .Where(t => t.Id == taskId)
            .Select(t => new
            {
                t.CreatedById,
                IsAssignee = t.Assignments.Any(a => a.AssignedUserId == userId.Value)
            })
            .FirstOrDefaultAsync();
        if (task == null)
            return NotFound(ApiResponseDTO<object>.Failure("Task not found."));

        var isPrivileged = caller.Role == UserRole.Manager || caller.Role == UserRole.Coordinator;
        if (!isPrivileged && task.CreatedById != userId.Value && !task.IsAssignee)
            return StatusCode(403, ApiResponseDTO<object>.Failure("You do not have access to upload proof for this task."));

        var result = await _attachmentService.UploadAsync(
            taskId, file, "FOMS proof document", userId.Value, HttpContext.Connection.RemoteIpAddress?.ToString());
        if (!result.IsSuccess || result.Data == null)
            return BadRequest(ApiResponseDTO<object>.Failure(result.Message ?? "Upload failed."));

        var signedUrl = _fomsService.BuildSignedAttachmentUrl(result.Data.Id, result.Data.FileName);
        return Ok(ApiResponseDTO<object>.Success(
            new { attachmentId = result.Data.Id, fileName = result.Data.FileName, signedUrl },
            "Proof uploaded successfully."));
    }

    /// <summary>
    /// Manually retry sending the invoice endorsement completion callback to FOMS.
    /// </summary>
    [HttpPost("api/foms-integration/tasks/{taskId:guid}/resend")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> ResendCompletion(Guid taskId)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _fomsService.SendInvoiceEndorsementCompletionAsync(taskId, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Explicitly links a newly created operational STARS task to an invoice endorsement detail.
    /// </summary>
    [HttpPost("api/foms-integration/tasks/link-endorsement")]
    [Authorize]
    public async Task<IActionResult> LinkTaskToEndorsement([FromBody] LinkEndorsementTaskDTO dto)
    {
        if (dto.TaskId == Guid.Empty || string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            return BadRequest(ApiResponseDTO<object>.Failure("TaskId and InvoiceNumber are required."));

        var cleanInv = dto.InvoiceNumber.Trim();
        var task = await _db.Tasks.FindAsync(dto.TaskId);
        if (task == null)
            return NotFound(ApiResponseDTO<object>.Failure("Task not found."));

        var detail = await _db.TaskFomsInvoiceDetails
            .FirstOrDefaultAsync(d => d.InvoiceNumber == cleanInv);

        if (detail == null)
        {
            detail = new TaskFomsInvoiceDetail
            {
                TaskId = dto.TaskId,
                InvoiceNumber = cleanInv,
                ClientName = dto.ClientName ?? task.Title.Replace("[FOMS Endorsement]", "").Trim(),
                InvoiceAmount = dto.InvoiceAmount ?? 89500m,
                DueDate = task.Deadline,
                EndorsementStatus = "PendingEndorsement",
                FomsSyncStatus = "Synced",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            };
            _db.TaskFomsInvoiceDetails.Add(detail);
        }
        else
        {
            var oldTaskId = detail.TaskId;
            detail.TaskId = dto.TaskId;
            detail.EndorsementStatus = "PendingEndorsement";
            detail.UpdatedAt = DateTime.UtcNow;

            // Remove the webhook's unassigned staging placeholder once the real task takes over,
            // so it does not linger in Tasks (mirrors LinkTaskToLiquidation, Defect #94).
            if (oldTaskId != Guid.Empty && oldTaskId != dto.TaskId)
            {
                var oldTask = await _db.Tasks.FindAsync(oldTaskId);
                if (oldTask != null && oldTask.Status == Models.Enums.TaskStatus.NotStarted)
                {
                    var hasComments = await _db.TaskComments.AnyAsync(c => c.TaskId == oldTaskId);
                    var hasAssignments = await _db.TaskAssignments.AnyAsync(a => a.TaskId == oldTaskId);
                    if (!hasComments && !hasAssignments)
                        _db.Tasks.Remove(oldTask);
                }
            }
        }

        await _db.SaveChangesAsync();
        return Ok(ApiResponseDTO<object>.Success(new { detail.TaskId, detail.InvoiceNumber }, "Task linked to endorsement successfully."));
    }

    /// <summary>
    /// Integration 1 / Defect #95: authenticated proxy that streams the real FOMS invoice PDF to the STARS UI
    /// (FOMS requires an X-Api-Key the browser must never hold).
    /// </summary>
    [HttpGet("api/foms-integration/endorsements/{invoiceNumber}/document.pdf")]
    [Authorize]
    public async Task<IActionResult> GetEndorsementInvoicePdf(string invoiceNumber)
    {
        var pdfBytes = await _fomsService.GetEndorsementInvoicePdfAsync(invoiceNumber);
        if (pdfBytes == null)
            return NotFound(ApiResponseDTO<object>.Failure("Invoice PDF is not available from FOMS."));

        var safeName = Path.GetFileName(invoiceNumber.Trim()).Replace("\"", string.Empty);
        Response.Headers.ContentDisposition = $"inline; filename=\"{safeName}.pdf\"";
        Response.Headers.CacheControl = "private, max-age=300";
        return File(pdfBytes, "application/pdf");
    }

    /// <summary>
    /// Retrieve all invoice endorsement records linked to tasks.
    /// </summary>
    [HttpGet("api/foms-integration/endorsements")]
    [Authorize]
    public async Task<IActionResult> GetAllEndorsements([FromQuery] bool includeTestData = false)
    {
        var hasValidApiKey = FomsIntegrationService.ValidateApiKey(Request.Headers["X-Api-Key"].FirstOrDefault(), _settings.InboundApiKey);
        var showTest = includeTestData || hasValidApiKey;

        var rawResult = await _db.TaskFomsInvoiceDetails
            .AsNoTracking()
            .Where(d => showTest ||
                        (!d.ClientName.Contains("[INTEGRATION-TEST]") &&
                         !d.InvoiceNumber.StartsWith("PROBE-")))
            .OrderByDescending(d => d.CreatedAt)
            .Select(d => new
            {
                id = $"live-endorse-{d.TaskId}",
                taskId = d.TaskId,
                taskNumber = d.Task != null ? d.Task.TaskNumber : "TK-LIVE",
                invoiceNumber = d.InvoiceNumber,
                clientName = d.ClientName,
                clientAddress = d.ClientAddress,
                clientContactPerson = d.ClientContactPerson,
                clientContactNumber = d.ClientContactNumber,
                clientEmail = d.ClientEmail,
                invoiceAmount = d.InvoiceAmount,
                billingDate = d.BillingDate,
                dueDate = d.DueDate,
                invoiceDocumentUrl = d.InvoiceDocumentUrl,
                signedReceivingCopyUrl = d.SignedReceivingCopyUrl,
                actualReceivedDate = d.ActualReceivedDate,
                deliveryRemarks = d.DeliveryRemarks,
                endorsementStatus = d.EndorsementStatus,
                fomsSyncStatus = d.FomsSyncStatus,
                lastSyncedAt = d.LastSyncedAt,
                calculatedPaymentDueDate = d.ActualReceivedDate.HasValue ? (DateTime?)d.ActualReceivedDate.Value.AddDays(30) : null,
                assignedCoordinatorName = d.Task != null
                    ? d.Task.Assignments
                        .Select(a => a.AssignedUser != null
                            ? (a.AssignedUser.FirstName + " " + a.AssignedUser.LastName).Trim()
                            : null)
                        .FirstOrDefault() ?? "Optimal Coordinator"
                    : "Optimal Coordinator",
                taskStatus = d.Task != null ? d.Task.Status.ToString() : "NotStarted",
                // Defect #97: authoritative Pending vs Active split. The FOMS webhook creates its staging task and
                // this detail with the same timestamp; a task a STARS user created (and linked) differs from it.
                isStarsTaskCreated = d.Task != null && d.Task.CreatedAt != d.CreatedAt
            })
            .ToListAsync();

        var result = showTest
            ? rawResult
            : rawResult.Where(d => !FomsIntegrationService.IsTestMockFomsRecord(null, d.clientName, d.invoiceNumber)).ToList();

        // Also include any tasks with Endorsement in title that don't yet have a TaskFomsInvoiceDetail
        var existingTaskIds = result.Select(i => i.taskId).ToHashSet();
        // Defect #97: an invoice already backed by a detail row is authoritative; a leftover placeholder task for
        // the same invoice (kept by link-endorsement because it had an assignment) must not show up twice.
        var existingInvoiceNumbers = result
            .Select(i => (i.invoiceNumber ?? string.Empty).Trim())
            .Where(n => n.Length > 0)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var extraEndorseTasks = await _db.Tasks
            .AsNoTracking()
            .Where(t => !existingTaskIds.Contains(t.Id) &&
                        !t.Title.Contains("[Collection Follow-up]") &&
                        !t.Title.Contains("[Liquidation Correction]") &&
                        (t.Title.Contains("Endorsement") || t.Title.Contains("[FOMS")) &&
                        (showTest || !t.Title.Contains("[INTEGRATION-TEST]")))
            .OrderByDescending(t => t.CreatedAt)
            .Select(t => new
            {
                t.Id,
                t.TaskNumber,
                t.Title,
                t.Description,
                t.Status,
                t.CreatedAt,
                t.UpdatedAt,
                t.Deadline,
                AssignedCoordinatorName = t.Assignments
                    .Select(a => a.AssignedUser != null
                        ? (a.AssignedUser.FirstName + " " + a.AssignedUser.LastName).Trim()
                        : null)
                    .FirstOrDefault() ?? "Optimal Coordinator"
            })
            .ToListAsync();

        foreach (var t in extraEndorseTasks)
        {
            var desc = t.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Invoice|invoice):\s*([A-Za-z0-9-]+)");
            var invoiceNo = invoiceMatch.Success ? invoiceMatch.Groups[1].Value.Trim() : (System.Text.RegularExpressions.Regex.Match(t.Title, @"(?:Invoice|INV-)\s*([A-Za-z0-9-]+)").Groups[1].Value.Trim());
            if (string.IsNullOrEmpty(invoiceNo)) invoiceNo = $"INV-{t.TaskNumber}";
            if (!existingInvoiceNumbers.Add(invoiceNo)) continue;

            var amountMatch = System.Text.RegularExpressions.Regex.Match(desc, @"Amount:\s*[₱$]?\s*([0-9,]+(?:\.[0-9]+)?)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            decimal parsedAmount = 0m;
            if (amountMatch.Success)
            {
                decimal.TryParse(amountMatch.Groups[1].Value.Replace(",", ""), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out parsedAmount);
            }

            var contactMatch = System.Text.RegularExpressions.Regex.Match(desc, @"Contact:\s*([^\r\n]+)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var parsedContact = contactMatch.Success ? contactMatch.Groups[1].Value.Trim() : null;

            var titleParts = t.Title.Split(new[] { " - " }, StringSplitOptions.RemoveEmptyEntries);
            var clientName = titleParts.Length > 1 ? titleParts[^1].Trim() : "Client Enterprise";

            if (!showTest && FomsIntegrationService.IsTestMockFomsRecord(null, clientName, invoiceNo, t.Title))
                continue;

            var isCompleted = t.Status == Models.Enums.TaskStatus.Completed;

            result.Add(new
            {
                id = $"live-endorse-{t.Id}",
                taskId = t.Id,
                taskNumber = t.TaskNumber,
                invoiceNumber = invoiceNo,
                clientName = clientName,
                clientAddress = (string?)null,
                clientContactPerson = parsedContact,
                clientContactNumber = (string?)null,
                clientEmail = (string?)null,
                invoiceAmount = parsedAmount,
                billingDate = (DateTime?)null,
                dueDate = (DateTime?)null,
                invoiceDocumentUrl = (string?)null,
                signedReceivingCopyUrl = (string?)null,
                actualReceivedDate = isCompleted ? (DateTime?)t.UpdatedAt : null,
                deliveryRemarks = isCompleted ? "Official invoice document received and endorsed with wet signature." : (string?)null,
                endorsementStatus = isCompleted ? "Completed" : "PendingEndorsement",
                fomsSyncStatus = isCompleted ? "Synced" : "Pending",
                lastSyncedAt = (DateTime?)t.UpdatedAt,
                calculatedPaymentDueDate = isCompleted && t.UpdatedAt.HasValue ? (DateTime?)t.UpdatedAt.Value.AddDays(30) : null,
                assignedCoordinatorName = t.AssignedCoordinatorName,
                taskStatus = t.Status.ToString(),
                isStarsTaskCreated = true
            });
        }

        return Ok(ApiResponseDTO<object>.Success(result));
    }

    private sealed record CollectionOutcomeInfo(
        string? Outcome, string? ActionTaken, DateTime? PromisedPaymentDate, string? Notes, DateTime RecordedAt);

    private static readonly System.Text.RegularExpressions.Regex CollectionOutcomeRegex = new(
        @"^\[Collection Outcome\] Recorded outcome: (?<o>.*?)\. Action: (?<a>.*?)\.(?: Promised settlement date: (?<d>\d{4}-\d{2}-\d{2})\.)?(?: Notes: (?<n>.*))?$",
        System.Text.RegularExpressions.RegexOptions.Singleline | System.Text.RegularExpressions.RegexOptions.Compiled);

    /// <summary>Parses the comment written by <c>SendCollectionOutcomeAsync</c>; null when the shape is unexpected.</summary>
    private static CollectionOutcomeInfo? ParseCollectionOutcome(string content, DateTime createdAt)
    {
        var m = CollectionOutcomeRegex.Match(content ?? string.Empty);
        if (!m.Success) return null;
        DateTime? promised = m.Groups["d"].Success
            && DateTime.TryParseExact(m.Groups["d"].Value, "yyyy-MM-dd",
                System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.AssumeUniversal | System.Globalization.DateTimeStyles.AdjustToUniversal, out var d)
            ? d
            : null;
        var notes = m.Groups["n"].Success ? m.Groups["n"].Value.Trim() : null;
        return new CollectionOutcomeInfo(
            m.Groups["o"].Value.Trim(), m.Groups["a"].Value.Trim(), promised,
            string.IsNullOrWhiteSpace(notes) ? null : notes, createdAt);
    }

    /// <summary>
    /// Defect #99: FOMS sync result and saved outcome of one collection task, so the task view can offer a retry
    /// for an outcome that STARS saved but FOMS never received, also after a page refresh.
    /// </summary>
    [HttpGet("api/foms-integration/tasks/{taskId:guid}/collection-sync")]
    [Authorize]
    public async Task<IActionResult> GetCollectionSyncStatus(Guid taskId)
    {
        var detail = await _db.TaskFomsCollectionDetails
            .AsNoTracking()
            .Where(c => c.TaskId == taskId)
            .Select(c => new { c.FomsSyncStatus, c.LastSyncError, c.LastSyncedAt })
            .FirstOrDefaultAsync();
        if (detail == null)
            return NotFound(ApiResponseDTO<object>.Failure("Collection follow-up details not found for this task."));

        var latest = await _db.TaskComments
            .AsNoTracking()
            .Where(c => c.TaskId == taskId && c.Content.StartsWith("[Collection Outcome]"))
            .OrderByDescending(c => c.CreatedAt)
            .Select(c => new { c.Content, c.CreatedAt })
            .FirstOrDefaultAsync();
        var oc = latest == null ? null : ParseCollectionOutcome(latest.Content, latest.CreatedAt);

        return Ok(ApiResponseDTO<object>.Success(new
        {
            fomsSyncStatus = detail.FomsSyncStatus,
            lastSyncError = detail.LastSyncError,
            lastSyncedAt = detail.LastSyncedAt,
            outcome = oc?.Outcome,
            actionTaken = oc?.ActionTaken,
            promisedPaymentDate = oc?.PromisedPaymentDate,
            outcomeNotes = oc?.Notes
        }));
    }

    /// <summary>
    /// Retrieve all collection follow-up alert records.
    /// </summary>
    [HttpGet("api/foms-integration/collection-alerts")]
    [Authorize]
    public async Task<IActionResult> GetAllCollectionAlerts([FromQuery] bool includeTestData = false)
    {
        var hasValidApiKey = FomsIntegrationService.ValidateApiKey(Request.Headers["X-Api-Key"].FirstOrDefault(), _settings.InboundApiKey);
        var showTest = includeTestData || hasValidApiKey;

        // Defect #99: the recorded outcome lives in the "[Collection Outcome]" task comment written by
        // SendCollectionOutcomeAsync. One batched read (newest first, first per task wins) feeds the
        // Completed Collection Routes tab without any schema change.
        var outcomeComments = await _db.TaskComments
            .AsNoTracking()
            .Where(c => c.Content.StartsWith("[Collection Outcome]"))
            .OrderByDescending(c => c.CreatedAt)
            .Select(c => new { c.TaskId, c.Content, c.CreatedAt })
            .ToListAsync();
        var outcomeByTask = new Dictionary<Guid, CollectionOutcomeInfo>();
        foreach (var oc in outcomeComments)
        {
            if (outcomeByTask.ContainsKey(oc.TaskId)) continue;
            var parsed = ParseCollectionOutcome(oc.Content, oc.CreatedAt);
            if (parsed != null) outcomeByTask[oc.TaskId] = parsed;
        }

        var rawItems = await _db.TaskFomsCollectionDetails
            .AsNoTracking()
            .Where(c => showTest ||
                        (!c.ClientName.Contains("[INTEGRATION-TEST]") &&
                         !c.InvoiceNumber.StartsWith("PROBE-")))
            .OrderByDescending(c => c.RoutedAt)
            .Select(c => new
            {
                id = $"stars-task-{c.TaskId}",
                invoiceNumber = c.InvoiceNumber,
                clientAccountId = c.ClientAccountId,
                clientName = c.ClientName,
                clientContactPerson = c.ClientContactPerson,
                clientContactNumber = c.ClientContactNumber,
                clientAddress = c.ClientAddress,
                amountDue = c.AmountDue,
                dueDate = c.DueDate,
                daysOverdue = c.DaysOverdue,
                agingStatus = c.AgingStatus,
                alertTimestamp = c.RoutedAt,
                remarks = "Imported from active STARS database collection task.",
                starsTaskId = c.TaskId,
                starsTaskNumber = c.Task != null ? c.Task.TaskNumber : "TK-COLLECT",
                assignedCoordinatorName = c.Task != null
                    ? c.Task.Assignments
                        .Where(a => a.AssignedUser != null)
                        .Select(a => (a.AssignedUser!.FirstName + " " + a.AssignedUser!.LastName).Trim())
                        .FirstOrDefault() ?? "Optimal Coordinator"
                    : "Optimal Coordinator",
                taskStatus = c.Task != null ? c.Task.Status.ToString() : "NotStarted",
                taskUpdatedAt = c.Task != null ? c.Task.UpdatedAt : (DateTime?)null,
                priorityLevel = c.Task != null ? c.Task.PriorityLevel.ToString() : "Urgent",
                workloadAtRouting = 2,
                routingStatus = "Routed & Assigned",
                fomsSyncStatus = c.FomsSyncStatus,
                lastSyncError = c.LastSyncError,
                lastSyncedAt = c.LastSyncedAt
            })
            .ToListAsync();

        var items = showTest
            ? rawItems
            : rawItems.Where(c => !FomsIntegrationService.IsTestMockFomsRecord(c.clientAccountId, c.clientName, c.invoiceNumber)).ToList();

        var result = items.Select(c =>
        {
            outcomeByTask.TryGetValue(c.starsTaskId, out var oc);
            var completed = c.taskStatus == nameof(Models.Enums.TaskStatus.Completed);
            return (object)new
            {
                c.id,
                c.invoiceNumber,
                c.clientAccountId,
                c.clientName,
                c.clientContactPerson,
                c.clientContactNumber,
                c.clientAddress,
                c.amountDue,
                c.dueDate,
                c.daysOverdue,
                c.agingStatus,
                c.alertTimestamp,
                c.remarks,
                c.starsTaskId,
                c.starsTaskNumber,
                c.assignedCoordinatorName,
                c.taskStatus,
                c.priorityLevel,
                c.workloadAtRouting,
                c.routingStatus,
                outcome = oc?.Outcome,
                actionTaken = oc?.ActionTaken,
                promisedPaymentDate = oc?.PromisedPaymentDate,
                outcomeNotes = oc?.Notes,
                completedAt = completed ? (oc?.RecordedAt ?? c.taskUpdatedAt) : (DateTime?)null,
                // Defect #99: persisted FOMS sync result of the recorded outcome (null = never sent / not tracked yet)
                c.fomsSyncStatus,
                c.lastSyncError,
                c.lastSyncedAt
            };
        }).ToList();

        // Also include any tasks with Collection Follow-up in title that don't yet have a TaskFomsCollectionDetail
        var existingCollectionTaskIds = rawItems.Select(i => i.starsTaskId).ToHashSet();
        var extraCollectionTasks = await _db.Tasks
            .AsNoTracking()
            .Where(t => !existingCollectionTaskIds.Contains(t.Id) &&
                        !_db.TaskFomsCollectionDetails.Any(c => c.TaskId == t.Id) &&
                        (t.Title.Contains("Collection") || t.Title.Contains("Follow-up")) &&
                        (showTest ||
                         (!t.Title.Contains("[INTEGRATION-TEST]") &&
                          !t.Title.StartsWith("PROBE-"))))
            .OrderByDescending(t => t.CreatedAt)
            .Select(t => new
            {
                t.Id,
                t.TaskNumber,
                t.Title,
                t.Description,
                t.Deadline,
                t.CreatedAt,
                t.Status,
                t.PriorityLevel,
                t.UpdatedAt,
                AssignedCoordinatorName = t.Assignments
                    .Where(a => a.AssignedUser != null)
                    .Select(a => (a.AssignedUser!.FirstName + " " + a.AssignedUser!.LastName).Trim())
                    .FirstOrDefault()
            })
            .ToListAsync();

        foreach (var t in extraCollectionTasks)
        {
            outcomeByTask.TryGetValue(t.Id, out var extraOutcome);
            var desc = t.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Invoice|invoice):\s*([A-Za-z0-9-]+)");
            var invoiceNo = invoiceMatch.Success ? invoiceMatch.Groups[1].Value.Trim() : (System.Text.RegularExpressions.Regex.Match(t.Title, @"(?:Invoice|INV-)\s*([A-Za-z0-9-]+)").Groups[1].Value.Trim());
            if (string.IsNullOrEmpty(invoiceNo)) invoiceNo = $"INV-{t.TaskNumber}";

            var titleParts = t.Title.Split(new[] { " - " }, StringSplitOptions.RemoveEmptyEntries);
            var clientName = titleParts.Length > 1 ? titleParts[^1].Trim() : "Client Enterprise";

            if (!showTest && FomsIntegrationService.IsTestMockFomsRecord(null, clientName, invoiceNo, t.Title))
            {
                continue;
            }

            var amtMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Amount\s*Due|Amount):\s*(?:PHP|₱)?\s*([0-9,]+(?:\.[0-9]+)?)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var parsedAmount = amtMatch.Success && decimal.TryParse(amtMatch.Groups[1].Value.Replace(",", ""), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var parsedAmt)
                ? parsedAmt
                : 0m;

            result.Add(new
            {
                id = $"stars-task-{t.Id}",
                invoiceNumber = invoiceNo,
                clientAccountId = $"CLI-{invoiceNo}",
                clientName = clientName,
                clientContactPerson = (string?)null,
                clientContactNumber = (string?)null,
                clientAddress = (string?)null,
                amountDue = parsedAmount,
                dueDate = (DateTime?)t.Deadline,
                daysOverdue = 15,
                agingStatus = "1-30",
                alertTimestamp = t.CreatedAt,
                remarks = "Imported from active STARS database collection task.",
                starsTaskId = t.Id,
                starsTaskNumber = t.TaskNumber ?? "TK-COLLECT",
                assignedCoordinatorName = !string.IsNullOrWhiteSpace(t.AssignedCoordinatorName)
                    ? t.AssignedCoordinatorName!
                    : "Optimal Coordinator",
                taskStatus = t.Status.ToString(),
                priorityLevel = t.PriorityLevel.ToString(),
                workloadAtRouting = 2,
                routingStatus = "Routed & Assigned",
                outcome = extraOutcome?.Outcome,
                actionTaken = extraOutcome?.ActionTaken,
                promisedPaymentDate = extraOutcome?.PromisedPaymentDate,
                outcomeNotes = extraOutcome?.Notes,
                completedAt = t.Status == Models.Enums.TaskStatus.Completed
                    ? (extraOutcome?.RecordedAt ?? t.UpdatedAt)
                    : (DateTime?)null
            });
        }

        // Also include overdue FomsClientFinancialStatuses awaiting manual review (no active STARS task yet).
        // Defect #102: only an ACTIVE task shadows a pending alert. An invoice whose earlier task is Completed /
        // Cancelled is shadowed only for plain overdue rows; an explicitly pushed FOMS alert (InvoiceStatus
        // CollectionAlert, consumed when a task is linked or completed) shows up again only when FOMS pushed it after
        // the latest completion (Defect #99).
        var activeLinkedInvoiceNumbers = new HashSet<string>();
        var closedLinkedInvoiceNumbers = new HashSet<string>();
        // Defect #99: latest completion per invoice. A CollectionAlert row only resurfaces when FOMS pushed it AFTER that.
        var closedCompletedAtByInvoice = new Dictionary<string, DateTime>();
        foreach (var r in result)
        {
            var type = r.GetType();
            var inv = (type.GetProperty("invoiceNumber")?.GetValue(r)?.ToString() ?? "").Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(inv)) continue;
            var taskStatus = type.GetProperty("taskStatus")?.GetValue(r)?.ToString();
            var closed = taskStatus == nameof(Models.Enums.TaskStatus.Completed) || taskStatus == nameof(Models.Enums.TaskStatus.Cancelled);
            (closed ? closedLinkedInvoiceNumbers : activeLinkedInvoiceNumbers).Add(inv);
            if (closed && type.GetProperty("completedAt")?.GetValue(r) is DateTime completedAt &&
                (!closedCompletedAtByInvoice.TryGetValue(inv, out var latest) || completedAt > latest))
            {
                closedCompletedAtByInvoice[inv] = completedAt;
            }
        }

        var nowUtc = DateTime.UtcNow;
        var pendingOverdueStatuses = await _db.FomsClientFinancialStatuses
            .AsNoTracking()
            .Where(fs => fs.OutstandingBalance > 0 &&
                        (fs.InvoiceStatus == FomsIntegrationService.CollectionAlertInvoiceStatus ||
                         fs.CurrentStatus == "Overdue" ||
                         fs.DueStatus == "Overdue" ||
                         (fs.NextDueDate != null && fs.NextDueDate < nowUtc)) &&
                        (showTest || (!fs.ClientName.Contains("[INTEGRATION-TEST]") && !fs.InvoiceNumber.StartsWith("PROBE-"))))
            .OrderByDescending(fs => fs.NextDueDate ?? fs.LastUpdatedFromFoms)
            .ToListAsync();

        var clientLookup = await _db.FomsClientAccounts
            .AsNoTracking()
            .ToListAsync();
        var clientMap = clientLookup
            .Where(c => !string.IsNullOrWhiteSpace(c.ClientAccountId))
            .GroupBy(c => c.ClientAccountId.Trim().ToUpperInvariant())
            .ToDictionary(g => g.Key, g => g.First());

        foreach (var statusItem in pendingOverdueStatuses)
        {
            var invKey = (statusItem.InvoiceNumber ?? "").Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(invKey) || activeLinkedInvoiceNumbers.Contains(invKey))
                continue;
            var isPushedAlert = string.Equals(statusItem.InvoiceStatus, FomsIntegrationService.CollectionAlertInvoiceStatus, StringComparison.Ordinal);
            if (!isPushedAlert && closedLinkedInvoiceNumbers.Contains(invKey))
                continue;
            if (isPushedAlert && closedCompletedAtByInvoice.TryGetValue(invKey, out var latestCompletedAt) &&
                statusItem.LastUpdatedFromFoms <= latestCompletedAt)
                continue;

            if (!showTest && FomsIntegrationService.IsTestMockFomsRecord(statusItem.ClientAccountId, statusItem.ClientName, statusItem.InvoiceNumber))
                continue;

            var daysOverdue = statusItem.NextDueDate.HasValue
                ? Math.Max(0, (int)Math.Floor((nowUtc - statusItem.NextDueDate.Value).TotalDays))
                : 0;
            var aging = !string.IsNullOrWhiteSpace(statusItem.AgingBucket)
                ? statusItem.AgingBucket
                : (daysOverdue >= 90 ? "90+" : daysOverdue >= 61 ? "61-90" : daysOverdue >= 31 ? "31-60" : "1-30");

            clientMap.TryGetValue((statusItem.ClientAccountId ?? "").Trim().ToUpperInvariant(), out var clientProfile);

            result.Add(new
            {
                id = $"pending-ar-{statusItem.Id}",
                invoiceNumber = statusItem.InvoiceNumber,
                clientAccountId = statusItem.ClientAccountId,
                clientName = statusItem.ClientName,
                clientContactPerson = clientProfile?.ContactPerson,
                clientContactNumber = clientProfile?.ContactNumber,
                clientAddress = clientProfile?.Address,
                amountDue = statusItem.OutstandingBalance,
                dueDate = statusItem.NextDueDate,
                daysOverdue = daysOverdue,
                agingStatus = aging,
                alertTimestamp = statusItem.LastUpdatedFromFoms,
                remarks = "Awaiting manual review before STARS collection task creation.",
                starsTaskId = (Guid?)null,
                starsTaskNumber = (string?)null,
                assignedCoordinatorName = (string?)null,
                taskStatus = "Awaiting Task",
                priorityLevel = daysOverdue >= 30 ? "Urgent" : "High",
                workloadAtRouting = 0,
                routingStatus = "Awaiting Manual Review"
            });
            activeLinkedInvoiceNumbers.Add(invKey);
        }

        return Ok(ApiResponseDTO<object>.Success(result));
    }

    /// <summary>
    /// Explicitly links a manually reviewed STARS task to an overdue FOMS collection alert.
    /// </summary>
    [HttpPost("api/foms-integration/tasks/link-collection")]
    [Authorize]
    public async Task<IActionResult> LinkTaskToCollection([FromBody] LinkCollectionTaskDTO dto)
    {
        if (dto.TaskId == Guid.Empty || string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            return BadRequest(ApiResponseDTO<object>.Failure("TaskId and InvoiceNumber are required."));

        var cleanInv = dto.InvoiceNumber.Trim();
        var task = await _db.Tasks.FindAsync(dto.TaskId);
        if (task == null)
            return NotFound(ApiResponseDTO<object>.Failure("Task not found."));

        var existing = await _db.TaskFomsCollectionDetails
            .FirstOrDefaultAsync(c => c.InvoiceNumber == cleanInv && c.TaskId == dto.TaskId);

        if (existing == null)
        {
            var detail = new TaskFomsCollectionDetail
            {
                TaskId = dto.TaskId,
                InvoiceNumber = cleanInv,
                ClientAccountId = string.IsNullOrWhiteSpace(dto.ClientAccountId) ? "CLI-FOMS" : dto.ClientAccountId.Trim(),
                ClientName = string.IsNullOrWhiteSpace(dto.ClientName) ? task.Title : dto.ClientName.Trim(),
                AmountDue = dto.AmountDue ?? 0m,
                DaysOverdue = dto.DaysOverdue ?? 0,
                AgingStatus = string.IsNullOrWhiteSpace(dto.AgingStatus) ? "1-30" : dto.AgingStatus.Trim(),
                DueDate = dto.DueDate.HasValue ? DateTime.SpecifyKind(dto.DueDate.Value, DateTimeKind.Utc) : null,
                ClientContactPerson = dto.ClientContactPerson?.Trim(),
                ClientContactNumber = dto.ClientContactNumber?.Trim(),
                ClientAddress = dto.ClientAddress?.Trim(),
                RoutedAt = DateTime.UtcNow
            };
            _db.TaskFomsCollectionDetails.Add(detail);
        }

        // Defect #102: the staged FOMS alert is now handled by this task. Consume its marker so the alert does not
        // resurface once the task is completed; a later FOMS push stages a fresh one.
        var upperInv = cleanInv.ToUpper();
        // Defect #99: consume the marker on every staged row for this invoice, not just the first one.
        var stagedAlerts = await _db.FomsClientFinancialStatuses
            .Where(s => s.InvoiceNumber.ToUpper() == upperInv && s.InvoiceStatus == FomsIntegrationService.CollectionAlertInvoiceStatus)
            .ToListAsync();
        foreach (var stagedAlert in stagedAlerts)
            stagedAlert.InvoiceStatus = "Overdue";

        if (existing == null || stagedAlerts.Count > 0)
        {
            await _db.SaveChangesAsync();
        }

        return Ok(ApiResponseDTO<object>.Success(new { taskId = dto.TaskId, invoiceNumber = cleanInv }, "Collection task linked successfully."));
    }

    /// <summary>
    /// Coordinator submits collection follow-up outcome (Promised to Pay, Disputed, Unreachable) and dispatches callback to FOMS (Integration 3 / FOMS FR-033).
    /// </summary>
    [HttpPost("api/foms-integration/tasks/{taskId:guid}/collection-outcome")]
    [Authorize]
    public async Task<IActionResult> SubmitCollectionOutcome(Guid taskId, [FromBody] SubmitCollectionOutcomeDTO dto)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var user = await _db.Users.FindAsync(userId.Value);
        var coordinatorName = user != null
            ? $"{user.FirstName} {user.LastName}".Trim()
            : "STARS Coordinator";

        var result = await _fomsService.SendCollectionOutcomeAsync(taskId, dto, userId.Value, coordinatorName);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: Retrieves synchronized client accounts with role-based scoping (Manager sees all, Coordinator sees assigned).
    /// Accessible via Manager/Coordinator JWT session or pre-shared X-Api-Key (M2M).
    /// </summary>
    [HttpGet("api/foms-integration/clients")]
    [AllowAnonymous]
    public async Task<IActionResult> GetClientAccounts([FromQuery] string? role = null, [FromQuery] Guid? coordinatorId = null, [FromQuery] bool includeTestData = false, [FromQuery] bool forceSync = false)
    {
        var apiKey = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        UserRole userRole;
        Guid? userId = null;

        if (hasApiKey)
        {
            if (!string.IsNullOrWhiteSpace(role) && Enum.TryParse<UserRole>(role, true, out var parsedRole))
            {
                userRole = parsedRole;
                userId = coordinatorId;
            }
            else
            {
                userRole = UserRole.Manager;
            }
        }
        else
        {
            if (User.Identity?.IsAuthenticated != true)
                return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required."));

            var roleStr = User.FindFirst(ClaimTypes.Role)?.Value;
            if (!Enum.TryParse<UserRole>(roleStr, true, out userRole) ||
                (userRole != UserRole.Coordinator && userRole != UserRole.Manager))
            {
                return StatusCode(403, ApiResponseDTO<object>.Failure("Forbidden: Insufficient permissions."));
            }
            userId = GetUserId();
        }

        var hasValidApiKey = FomsIntegrationService.ValidateApiKey(Request.Headers["X-Api-Key"].FirstOrDefault(), _settings.InboundApiKey);
        var showTest = includeTestData || hasValidApiKey;
        var result = await _fomsService.GetClientAccountsAsync(userRole, userId, showTest, forceSync);
        return Ok(result);
    }

    /// <summary>
    /// Integration 4: Retrieves a specific client account profile with role-based scoping.
    /// Accessible via Manager/Coordinator JWT session or pre-shared X-Api-Key (M2M).
    /// </summary>
    [HttpGet("api/foms-integration/clients/{clientAccountId}")]
    [AllowAnonymous]
    public async Task<IActionResult> GetClientAccount(string clientAccountId, [FromQuery] string? role = null, [FromQuery] Guid? coordinatorId = null)
    {
        var apiKey = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        UserRole userRole;
        Guid? userId = null;

        if (hasApiKey)
        {
            if (!string.IsNullOrWhiteSpace(role) && Enum.TryParse<UserRole>(role, true, out var parsedRole))
            {
                userRole = parsedRole;
                userId = coordinatorId;
            }
            else
            {
                userRole = UserRole.Manager;
            }
        }
        else
        {
            if (User.Identity?.IsAuthenticated != true)
                return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required."));

            var roleStr = User.FindFirst(ClaimTypes.Role)?.Value;
            if (!Enum.TryParse<UserRole>(roleStr, true, out userRole) ||
                (userRole != UserRole.Coordinator && userRole != UserRole.Manager))
            {
                return StatusCode(403, ApiResponseDTO<object>.Failure("Forbidden: Insufficient permissions."));
            }
            userId = GetUserId();
        }

        var result = await _fomsService.GetClientAccountByIdAsync(clientAccountId, userRole, userId);
        if (!result.IsSuccess)
        {
            if (result.Message.Contains("not found", StringComparison.OrdinalIgnoreCase))
                return NotFound(result);
            if (result.Message.Contains("denied", StringComparison.OrdinalIgnoreCase))
                return StatusCode(403, result);
            return BadRequest(result);
        }
        return Ok(result);
    }

    /// <summary>
    /// Integration 4: Manager assigns a Coordinator to manage a synchronized FOMS client account (FR-011).
    /// Accessible by Manager JWT or pre-shared X-Api-Key (M2M).
    /// </summary>
    [HttpPut("api/foms-integration/clients/{clientAccountId}/assign-coordinator")]
    [AllowAnonymous]
    public async Task<IActionResult> AssignClientCoordinator(string clientAccountId, [FromBody] AssignClientCoordinatorDTO dto)
    {
        var apiKey = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        Guid managerUserId;
        if (hasApiKey)
        {
            var mgr = await _db.Users.FirstOrDefaultAsync(u => u.Role == UserRole.Manager);
            managerUserId = dto.ManagerUserId ?? mgr?.Id ?? Guid.NewGuid();
        }
        else
        {
            if (User.Identity?.IsAuthenticated != true)
                return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required."));

            var roleStr = User.FindFirst(ClaimTypes.Role)?.Value;
            if (!string.Equals(roleStr, nameof(UserRole.Manager), StringComparison.OrdinalIgnoreCase))
            {
                return StatusCode(403, ApiResponseDTO<object>.Failure("Forbidden: Manager role required."));
            }

            var userId = GetUserId();
            if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token."));
            managerUserId = userId.Value;
        }

        var result = await _fomsService.AssignClientCoordinatorAsync(clientAccountId, dto.CoordinatorId, managerUserId);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// <summary>
    /// Explicitly links a newly created operational STARS task to a FOMS liquidation correction record.
    /// </summary>
    [HttpPost("api/foms-integration/tasks/link-liquidation")]
    [Authorize]
    public async Task<IActionResult> LinkTaskToLiquidation([FromBody] LinkLiquidationTaskDTO dto)
    {
        if (dto.TaskId == Guid.Empty || string.IsNullOrWhiteSpace(dto.RequestId))
            return BadRequest(ApiResponseDTO<object>.Failure("TaskId and RequestId are required."));

        var cleanReqId = dto.RequestId.Trim();
        var task = await _db.Tasks.FindAsync(dto.TaskId);
        if (task == null)
            return NotFound(ApiResponseDTO<object>.Failure("Task not found."));

        var detail = await _db.TaskFomsLiquidationDetails
            .FirstOrDefaultAsync(d => d.RequestId == cleanReqId);

        if (detail == null)
        {
            detail = new TaskFomsLiquidationDetail
            {
                TaskId = dto.TaskId,
                RequestId = cleanReqId,
                Requester = dto.Requester?.Trim() ?? "Assigned Personnel",
                RequesterEmployeeId = dto.RequesterEmployeeId?.Trim(),
                DeliveryReference = dto.DeliveryReference?.Trim(),
                LiquidationStatus = dto.LiquidationStatus?.Trim() ?? "For Correction",
                CorrectionReason = dto.CorrectionReason?.Trim() ?? "Receipt verification discrepancy",
                DueDate = task.Deadline,
                Amount = dto.Amount,
                Priority = task.PriorityLevel.ToString(),
                CorrectionStatus = "PendingCorrection",
                FomsSyncStatus = "Pending",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            };
            _db.TaskFomsLiquidationDetails.Add(detail);
        }
        else
        {
            var oldTaskId = detail.TaskId;
            detail.TaskId = dto.TaskId;
            detail.CorrectionStatus = "PendingCorrection";
            detail.FomsSyncStatus = "Pending";
            detail.Priority ??= task.PriorityLevel.ToString();
            detail.UpdatedAt = DateTime.UtcNow;

            if (oldTaskId != Guid.Empty && oldTaskId != dto.TaskId)
            {
                var oldTask = await _db.Tasks.FindAsync(oldTaskId);
                if (oldTask != null && oldTask.Status == Models.Enums.TaskStatus.NotStarted)
                {
                    var hasComments = await _db.TaskComments.AnyAsync(c => c.TaskId == oldTaskId);
                    if (!hasComments)
                    {
                        var oldAssignments = await _db.TaskAssignments.Where(a => a.TaskId == oldTaskId).ToListAsync();
                        if (oldAssignments.Count > 0)
                            _db.TaskAssignments.RemoveRange(oldAssignments);
                        _db.Tasks.Remove(oldTask);
                    }
                }
            }
        }

        // Ensure all 6 structured liquidation details are visible in the converted task description
        var extraLines = new List<string>();
        if (!string.IsNullOrWhiteSpace(detail.VoucherReference) && (task.Description == null || !task.Description.Contains("Voucher", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Voucher / Trip Reference: {detail.VoucherReference}");
        if (detail.Amount.HasValue && (task.Description == null || !task.Description.Contains("Total Liquidated Amount", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Total Liquidated Amount: ₱{detail.Amount.Value:N2}");
        if (detail.LeftoverCashReturned.HasValue && (task.Description == null || !task.Description.Contains("Leftover Cash Returned", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Leftover Cash Returned: ₱{detail.LeftoverCashReturned.Value:N2}");
        if (detail.ReimbursementDue.HasValue && (task.Description == null || !task.Description.Contains("Reimbursement Due", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Reimbursement Due: ₱{detail.ReimbursementDue.Value:N2}");
        if (!string.IsNullOrWhiteSpace(detail.Purpose) && (task.Description == null || !task.Description.Contains("Purpose:", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Purpose: {detail.Purpose}");
        if (!string.IsNullOrWhiteSpace(detail.ExpenseSummary) && (task.Description == null || !task.Description.Contains("Expense Summary", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Expense Summary: {detail.ExpenseSummary}");
        if (!string.IsNullOrWhiteSpace(detail.SupportingNotes) && (task.Description == null || !task.Description.Contains("Supporting Notes", StringComparison.OrdinalIgnoreCase)))
            extraLines.Add($"Supporting Notes / Receipt Remarks: {detail.SupportingNotes}");

        if (extraLines.Count > 0)
        {
            task.Description = string.IsNullOrWhiteSpace(task.Description)
                ? string.Join("\n", extraLines)
                : $"{task.Description.TrimEnd()}\n{string.Join("\n", extraLines)}";
        }

        await _db.SaveChangesAsync();
        return Ok(ApiResponseDTO<object>.Success(new { detail.TaskId, detail.RequestId }, "Task linked to liquidation correction successfully."));
    }

    /// <summary>
    /// Integration 1 & 5 (Public Signed Download): Streams a STARS TaskAttachment to FOMS users
    /// when presented with a valid HMAC-SHA256 signature, X-Api-Key, or authenticated JWT.
    /// </summary>
    [HttpGet("api/foms-integration/attachments/{attachmentId:guid}/{fileName?}")]
    [AllowAnonymous]
    public async Task<IActionResult> DownloadSignedAttachment(Guid attachmentId, string? fileName, [FromQuery] string? sig = null)
    {
        var isAuthenticated = User?.Identity?.IsAuthenticated == true;
        var hasValidKey = FomsIntegrationService.ValidateApiKey(Request.Headers["X-Api-Key"].FirstOrDefault(), _settings.InboundApiKey);
        var hasValidSig = _fomsService.ValidateAttachmentSignature(attachmentId, sig);

        if (!isAuthenticated && !hasValidKey && !hasValidSig)
            return Unauthorized(ApiResponseDTO<object>.Failure("Invalid or missing attachment signature"));

        var attachment = await _db.TaskAttachments
            .AsNoTracking()
            .Where(a => a.Id == attachmentId)
            .Select(a => new { a.FilePath, a.FileName })
            .FirstOrDefaultAsync();

        if (attachment == null)
        {
            attachment = await _db.TaskCommentAttachments
                .AsNoTracking()
                .Where(a => a.Id == attachmentId)
                .Select(a => new { a.FilePath, a.FileName })
                .FirstOrDefaultAsync();
        }

        if (attachment == null || string.IsNullOrWhiteSpace(attachment.FilePath) || !System.IO.File.Exists(attachment.FilePath))
            return NotFound(ApiResponseDTO<object>.Failure("Attachment not found"));

        var ext = Path.GetExtension(attachment.FileName).ToLowerInvariant();
        var contentType = ext switch
        {
            ".pdf" => "application/pdf",
            ".png" => "image/png",
            ".jpg" or ".jpeg" => "image/jpeg",
            ".docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ".xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            _ => "application/octet-stream"
        };

        var safeDownloadName = string.IsNullOrWhiteSpace(attachment.FileName) ? "attachment" : Path.GetFileName(attachment.FileName);
        Response.Headers.ContentDisposition = $"inline; filename=\"{safeDownloadName}\"";
        var bytes = await System.IO.File.ReadAllBytesAsync(attachment.FilePath);
        return File(bytes, contentType);
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Retrieve all liquidation correction tasks.
    /// </summary>
    [HttpGet("api/foms-integration/liquidation-tasks")]
    [AllowAnonymous]
    public async Task<IActionResult> GetLiquidationTasks([FromQuery] bool includeTestData = false)
    {
        var apiKey = Request.Headers["X-Api-Key"].FirstOrDefault();
        var hasValidApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);
        if (!hasValidApiKey && User.Identity?.IsAuthenticated != true)
        {
            return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required"));
        }

        var result = await _fomsService.GetLiquidationTasksAsync(includeTestData || hasValidApiKey);
        return Ok(result);
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Retrieve liquidation correction details for a specific STARS task.
    /// </summary>
    [HttpGet("api/foms-integration/liquidation-tasks/{taskId:guid}")]
    [Authorize]
    public async Task<IActionResult> GetLiquidationDetail(Guid taskId)
    {
        var result = await _fomsService.GetLiquidationDetailAsync(taskId);
        return result.IsSuccess ? Ok(result) : NotFound(result);
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Coordinator or Assignee submits corrected receipts and resolution notes.
    /// </summary>
    [HttpPost("api/foms-integration/liquidation-tasks/{taskId:guid}/submit-correction")]
    [Authorize]
    public async Task<IActionResult> SubmitLiquidationCorrection(Guid taskId, [FromBody] SubmitLiquidationCorrectionDTO dto)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _fomsService.SubmitLiquidationCorrectionAsync(taskId, dto, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Coordinator/Manager authorizes completion and dispatches callback to FOMS.
    /// </summary>
    [HttpPost("api/foms-integration/liquidation-tasks/{taskId:guid}/callback")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> SendLiquidationCallback(Guid taskId, [FromBody] SubmitLiquidationCorrectionDTO? dto)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _fomsService.SendLiquidationCorrectionCallbackAsync(taskId, userId.Value, dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Manually retry sending the liquidation correction callback to FOMS.
    /// </summary>
    [HttpPost("api/foms-integration/liquidation-tasks/{taskId:guid}/retry")]
    [Authorize(Policy = AuthorizationPolicies.CoordinatorAndAbove)]
    public async Task<IActionResult> RetryLiquidationCallback(Guid taskId)
    {
        var userId = GetUserId();
        if (!userId.HasValue) return Unauthorized(ApiResponseDTO<object>.Failure("Invalid user token"));

        var result = await _fomsService.RetryLiquidationCorrectionCallbackAsync(taskId, userId.Value);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    // ─── Machine-to-Machine Endpoints (API Key Guarded) ──────────────────────

    /// <summary>
    /// Integration 1: FOMS pushes a finalized invoice to STARS to create an endorsement task.
    /// </summary>
    [HttpPost("api/integration/foms/endorsement-request")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveEndorsementRequest([FromBody] FomsEndorsementRequestDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.CreateEndorsementTaskAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 2: FOMS pushes real-time invoice and payment status updates to STARS.
    /// </summary>
    [HttpPost("api/integration/foms/payment-status")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceivePaymentStatus([FromBody] FomsPaymentStatusDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.ProcessPaymentStatusWebhookAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 3: FOMS aging logic pushes an overdue receivable alert to STARS.
    /// STARS creates a Collection Follow-up task and routes it to the optimal Coordinator.
    /// </summary>
    [HttpPost("api/integration/foms/overdue-alert")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveOverdueAlert([FromBody] FomsOverdueAlertDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.ProcessOverdueAlertWebhookAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: FOMS pushes client account lifecycle updates (create/update/deactivate) to STARS.
    /// Machine-to-machine endpoint guarded by pre-shared X-Api-Key.
    /// </summary>
    [HttpPost("api/integration/foms/client-sync")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveClientSync([FromBody] FomsClientSyncDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.ProcessClientSyncWebhookAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 4: Bulk/full load client account synchronization from FOMS to STARS.
    /// Machine-to-machine endpoint guarded by pre-shared X-Api-Key.
    /// </summary>
    [HttpPost("api/integration/foms/client-sync/batch")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveClientBatchSync([FromBody] FomsClientBatchSyncDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.ProcessClientBatchSyncWebhookAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Integration 5: FOMS flags an overdue, rejected, or invalid expense liquidation for correction.
    /// STARS creates a Liquidation Correction task and routes it via Graph Routing to the optimal Coordinator.
    /// </summary>
    [HttpPost("api/integration/foms/liquidation-correction")]
    [AllowAnonymous]
    public async Task<IActionResult> ReceiveLiquidationCorrection([FromBody] FomsLiquidationCorrectionRequestDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var result = await _fomsService.CreateLiquidationCorrectionTaskAsync(dto);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Dashboard summary reporting aggregated client balances and overdue invoices.
    /// Accessible via API Key (M2M) or Manager/Coordinator JWT session.
    /// Supports role-based scoping (Coordinators see managed accounts, Managers/API see company-wide).
    /// </summary>
    [HttpGet("api/integration/foms/dashboard-summary")]
    [AllowAnonymous]
    public async Task<IActionResult> GetDashboardSummary()
    {
        var apiKey = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        bool hasApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        Guid? userId = null;
        Backend.Models.Enums.UserRole? userRole = null;

        if (!hasApiKey)
        {
            var isUserAuth = User.Identity?.IsAuthenticated == true;

            if (!isUserAuth)
                return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required (valid API key or authenticated user session)."));

            userId = GetUserId();
            var userRoleStr = User.FindFirst(ClaimTypes.Role)?.Value;
            if (Enum.TryParse<Backend.Models.Enums.UserRole>(userRoleStr, true, out var parsedRole))
            {
                userRole = parsedRole;
            }
        }

        var result = await _fomsService.GetDashboardFinancialSummaryAsync(userId, userRole, includeTestData: hasApiKey);
        return Ok(result);
    }

    /// <summary>
    /// Paged list of individual FOMS payment records. API key (company-wide) or user session (Coordinators scoped to assigned clients).
    /// </summary>
    [HttpGet("api/foms-integration/payments")]
    [AllowAnonymous]
    public async Task<IActionResult> GetPayments([FromQuery] int page = 1, [FromQuery] int pageSize = 20,
        [FromQuery] string? status = null, [FromQuery] string? search = null)
    {
        var apiKey = Request.Headers[FomsIntegrationService.ApiKeyHeaderName].FirstOrDefault();
        var hasApiKey = FomsIntegrationService.ValidateApiKey(apiKey, _settings.InboundApiKey);

        Guid? userId = null;
        Backend.Models.Enums.UserRole? userRole = null;
        if (!hasApiKey)
        {
            if (User.Identity?.IsAuthenticated != true)
                return Unauthorized(ApiResponseDTO<object>.Failure("Authentication required (valid API key or authenticated user session)."));
            userId = GetUserId();
            if (Enum.TryParse<Backend.Models.Enums.UserRole>(User.FindFirst(ClaimTypes.Role)?.Value, true, out var parsedRole))
                userRole = parsedRole;
        }

        var result = await _fomsService.GetPaymentsAsync(userId, userRole, page, pageSize, status, search, includeTestData: hasApiKey);
        return Ok(result);
    }

    /// <summary>
    /// Machine-to-machine trigger: Simulates or triggers Integration 1 completion callback to FOMS for testing.
    /// </summary>
    [HttpPost("api/integration/foms/dispatch-completion")]
    [AllowAnonymous]
    public async Task<IActionResult> TriggerDispatchCompletion([FromBody] TriggerEndorsementCompletionDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var explicitSubmission = dto.ActualReceivedDate.HasValue
            ? new SubmitSignedEndorsementDTO
            {
                ActualReceivedDate = dto.ActualReceivedDate.Value,
                SignedCopyUrl = dto.SignedCopyUrl,
                DeliveryRemarks = dto.DeliveryRemarks
            }
            : null;

        var result = await _fomsService.SendInvoiceEndorsementCompletionAsync(dto.TaskId, null, explicitSubmission);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Machine-to-machine trigger: Simulates or triggers Integration 3 collection outcome callback to FOMS for testing.
    /// </summary>
    [HttpPost("api/integration/foms/dispatch-collection-outcome")]
    [AllowAnonymous]
    public async Task<IActionResult> TriggerDispatchCollectionOutcome([FromBody] TriggerCollectionOutcomeDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var submitDto = new SubmitCollectionOutcomeDTO
        {
            Outcome = dto.Outcome,
            PromisedPaymentDate = dto.PromisedPaymentDate,
            ActionTaken = dto.ActionTaken,
            Notes = dto.Notes
        };

        var coordinatorId = dto.CoordinatorId ?? Guid.Empty;
        var coordinatorName = dto.CoordinatorName ?? "STARS Coordinator";

        var result = await _fomsService.SendCollectionOutcomeAsync(dto.TaskId, submitDto, coordinatorId, coordinatorName);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Machine-to-machine trigger: Simulates or triggers Integration 4 coordinator assignment for testing.
    /// </summary>
    [HttpPost("api/integration/foms/dispatch-assign-coordinator")]
    [AllowAnonymous]
    public async Task<IActionResult> TriggerDispatchAssignCoordinator([FromBody] TriggerAssignCoordinatorDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var mgr = await _db.Users.FirstOrDefaultAsync(u => u.Role == UserRole.Manager);
        var managerUserId = dto.ManagerUserId ?? mgr?.Id ?? Guid.NewGuid();

        var result = await _fomsService.AssignClientCoordinatorAsync(dto.ClientAccountId, dto.CoordinatorId, managerUserId);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Machine-to-machine trigger: Simulates or triggers Integration 5 liquidation correction callback to FOMS for testing.
    /// </summary>
    [HttpPost("api/integration/foms/dispatch-liquidation-callback")]
    [AllowAnonymous]
    public async Task<IActionResult> TriggerDispatchLiquidationCallback([FromBody] TriggerLiquidationCorrectionDTO dto)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        var explicitSubmission = !string.IsNullOrWhiteSpace(dto.CorrectedReceiptsUrl) || !string.IsNullOrWhiteSpace(dto.Remarks)
            ? new SubmitLiquidationCorrectionDTO
            {
                CorrectedReceiptsUrl = dto.CorrectedReceiptsUrl ?? "https://stars.speedex.com/receipts/placeholder.jpg",
                Remarks = dto.Remarks
            }
            : null;

        var result = await _fomsService.SendLiquidationCorrectionCallbackAsync(dto.TaskId, dto.CoordinatorId, explicitSubmission);
        return result.IsSuccess ? Ok(result) : BadRequest(result);
    }

    /// <summary>
    /// Cross-system uniqueness probe: checks whether an email or employee number is already in use in STARS.
    /// Authenticated by shared X-Api-Key.
    /// </summary>
    [HttpGet("api/integration/check-user-exists")]
    [AllowAnonymous]
    public async Task<IActionResult> CheckUserExists([FromQuery] string? email, [FromQuery] string? employeeNumber)
    {
        var authError = ValidateApiKey();
        if (authError != null) return authError;

        if (string.IsNullOrWhiteSpace(email) && string.IsNullOrWhiteSpace(employeeNumber))
            return BadRequest(new { exists = false, message = "Either email or employeeNumber must be provided." });

        if (!string.IsNullOrWhiteSpace(email))
        {
            var emailLower = email.Trim().ToLower();
            var existsByEmail = await _db.Users.AnyAsync(u => u.Email.ToLower() == emailLower);
            if (existsByEmail)
                return Ok(new { exists = true, system = "STARS", matchedBy = "email" });
        }

        if (!string.IsNullOrWhiteSpace(employeeNumber))
        {
            var empLower = employeeNumber.Trim().ToLower();
            var existsByEmp = await _db.Users.AnyAsync(u => u.EmployeeNumber.ToLower() == empLower);
            if (existsByEmp)
                return Ok(new { exists = true, system = "STARS", matchedBy = "employeeNumber" });
        }

        return Ok(new { exists = false, system = "STARS", matchedBy = "none" });
    }
}

public class LinkLiquidationTaskDTO
{
    public Guid TaskId { get; set; }
    public string RequestId { get; set; } = string.Empty;
    public string? Requester { get; set; }
    public string? RequesterEmployeeId { get; set; }
    public string? DeliveryReference { get; set; }
    public string? LiquidationStatus { get; set; }
    public string? CorrectionReason { get; set; }
    public decimal? Amount { get; set; }
}

public class LinkCollectionTaskDTO
{
    public Guid TaskId { get; set; }
    public string InvoiceNumber { get; set; } = string.Empty;
    public string? ClientAccountId { get; set; }
    public string? ClientName { get; set; }
    public decimal? AmountDue { get; set; }
    public int? DaysOverdue { get; set; }
    public string? AgingStatus { get; set; }
    public DateTime? DueDate { get; set; }
    public string? ClientContactPerson { get; set; }
    public string? ClientContactNumber { get; set; }
    public string? ClientAddress { get; set; }
}
