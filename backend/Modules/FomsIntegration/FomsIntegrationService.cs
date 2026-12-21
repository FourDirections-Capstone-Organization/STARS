using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Options;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Notifications;
using Backend.Modules.TaskManagement;
using Backend.Modules.Utilities;

namespace Backend.Modules.FomsIntegration;

public class FomsIntegrationService : IFomsIntegrationService
{
    public const string HttpClientName = "foms";
    public const string ApiKeyHeaderName = "X-Api-Key";

    private readonly AppDbContext _db;
    private readonly IHttpClientFactory _http;
    private readonly FomsIntegrationSettings _settings;
    private readonly INotificationService _notificationService;
    private readonly IAuditLogService _auditLogService;
    private readonly ILogger<FomsIntegrationService> _logger;
    private readonly IMemoryCache? _cache;

    private const string FomsArSyncCooldownKey = "foms_ar_sync_cooldown";

    /// <summary>
    /// Defect #102: <c>InvoiceStatus</c> of a FOMS overdue alert staged for manual review. Live AR pulls keep it (and the
    /// alert's overdue fields) while a balance is open, so the alert never disappears from STARS before a task exists.
    /// </summary>
    public const string CollectionAlertInvoiceStatus = "CollectionAlert";

    /// <summary>
    /// Defect #99: error code of a collection outcome that was saved in STARS (task Completed) but did not reach FOMS,
    /// so the UI can show the task as Completed and offer a retry instead of treating it as nothing saved.
    /// </summary>
    public const string CollectionOutcomeSyncFailedCode = "FOMS_SYNC_FAILED";

    /// <summary>Projection of a FOMS-titled task used only as the dashboard fallback source.</summary>
    private sealed record FomsTitledTaskRow(
        Guid Id, string? TaskNumber, string Title, string? Description, Models.Enums.TaskStatus Status, DateTime Deadline);
    private const string FomsClientsSyncCooldownKey = "foms_clients_sync_cooldown";
    private static readonly TimeSpan FomsSyncCooldown = TimeSpan.FromSeconds(60);
    // Short failure cooldown (Defect #92): a transient FOMS error must not hide newly created clients for long.
    private static readonly TimeSpan FomsSyncFailureCooldown = TimeSpan.FromSeconds(10);
    private const string InvoicePdfCachePrefix = "foms_invoice_pdf:";
    private static readonly TimeSpan InvoicePdfCacheTtl = TimeSpan.FromMinutes(5);

    private static readonly string[] PendingPaymentValidationStatuses =
        { "Pending Validation", "Pending for Validation", "Pending Finance Validation", "Unvalidated" };

    /// <summary>Integration 2: true when FOMS has not yet completed payment validation for this status.</summary>
    internal static bool IsPendingPaymentValidation(string? status) =>
        !string.IsNullOrWhiteSpace(status)
        && PendingPaymentValidationStatuses.Contains(status.Trim(), StringComparer.OrdinalIgnoreCase);

    public FomsIntegrationService(
        AppDbContext db,
        IHttpClientFactory http,
        IOptions<FomsIntegrationSettings> settings,
        INotificationService notificationService,
        IAuditLogService auditLogService,
        ILogger<FomsIntegrationService> logger,
        IMemoryCache? cache = null)
    {
        _db = db;
        _http = http;
        _settings = settings.Value;
        _notificationService = notificationService;
        _auditLogService = auditLogService;
        _logger = logger;
        _cache = cache;
    }

    public bool IsConfigured => _settings.CanCallFoms;

    public static bool ValidateApiKey(string? provided, string? expected)
    {
        if (string.IsNullOrWhiteSpace(provided) || string.IsNullOrWhiteSpace(expected)) return false;
        var a = SHA256.HashData(Encoding.UTF8.GetBytes(provided));
        var b = SHA256.HashData(Encoding.UTF8.GetBytes(expected));
        return CryptographicOperations.FixedTimeEquals(a, b);
    }

    public string BuildSignedAttachmentUrl(Guid attachmentId, string fileName)
    {
        var safeFileName = string.IsNullOrWhiteSpace(fileName) ? "attachment" : Path.GetFileName(fileName);
        var sig = ComputeAttachmentSignature(attachmentId, _settings.OutboundApiKey);
        var baseUrl = (_settings.PublicBaseUrl ?? string.Empty).TrimEnd('/');
        return $"{baseUrl}/api/foms-integration/attachments/{attachmentId}/{Uri.EscapeDataString(safeFileName)}?sig={sig}";
    }

    public bool ValidateAttachmentSignature(Guid attachmentId, string? signature)
    {
        if (string.IsNullOrWhiteSpace(signature) || string.IsNullOrWhiteSpace(_settings.OutboundApiKey))
            return false;

        var expected = ComputeAttachmentSignature(attachmentId, _settings.OutboundApiKey);
        var expectedBytes = Encoding.UTF8.GetBytes(expected);
        var providedBytes = Encoding.UTF8.GetBytes(signature.Trim().ToLowerInvariant());
        return expectedBytes.Length == providedBytes.Length
            && CryptographicOperations.FixedTimeEquals(expectedBytes, providedBytes);
    }

    private static bool IsPlaceholderBlobUrl(string? url) =>
        !string.IsNullOrWhiteSpace(url)
        && url.Contains("stars.blob.core.windows.net", StringComparison.OrdinalIgnoreCase);

    /// <summary>STARS-hosted authenticated proxy path for an endorsement's invoice PDF.</summary>
    internal static string BuildInvoicePdfProxyPath(string invoiceNumber) =>
        $"/api/foms-integration/endorsements/{Uri.EscapeDataString(invoiceNumber.Trim())}/document.pdf";

    /// <summary>
    /// Defect #95: an empty URL, the dead FOMS blob placeholder, or FOMS's API-key-protected PDF endpoint
    /// are all replaced with the STARS proxy path so the browser never hits a 404/401 directly.
    /// </summary>
    internal static string? NormalizeInvoiceDocumentUrl(string? url, string invoiceNumber)
    {
        var trimmed = url?.Trim();
        if (string.IsNullOrEmpty(trimmed)
            || trimmed.Contains("foms.blob.core.windows.net", StringComparison.OrdinalIgnoreCase)
            || trimmed.Contains("/api/integration/stars/invoices/", StringComparison.OrdinalIgnoreCase))
            return BuildInvoicePdfProxyPath(invoiceNumber);
        return trimmed;
    }

    public async Task<byte[]?> GetEndorsementInvoicePdfAsync(string invoiceNumber)
    {
        if (string.IsNullOrWhiteSpace(invoiceNumber) || !IsConfigured) return null;

        var clean = invoiceNumber.Trim();
        var cacheKey = InvoicePdfCachePrefix + clean.ToUpperInvariant();
        if (_cache != null && _cache.TryGetValue(cacheKey, out byte[]? cached) && cached != null)
            return cached;

        try
        {
            var httpClient = _http.CreateClient(HttpClientName);
            httpClient.Timeout = TimeSpan.FromSeconds(10);
            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/invoices/{Uri.EscapeDataString(clean)}/document.pdf";
            using var req = new HttpRequestMessage(HttpMethod.Get, endpoint);
            req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            using var res = await httpClient.SendAsync(req);
            if (!res.IsSuccessStatusCode)
            {
                _logger.LogWarning("FOMS invoice PDF fetch for {InvoiceNumber} returned {StatusCode}", clean, (int)res.StatusCode);
                return null;
            }

            var bytes = await res.Content.ReadAsByteArrayAsync();
            // Reject anything that is not a real PDF (e.g. an XML/HTML error body served with 200).
            if (bytes.Length < 5 || bytes[0] != 0x25 || bytes[1] != 0x50 || bytes[2] != 0x44 || bytes[3] != 0x46 || bytes[4] != 0x2D)
            {
                _logger.LogWarning("FOMS invoice PDF for {InvoiceNumber} was not a valid PDF payload", clean);
                return null;
            }

            _cache?.Set(cacheKey, bytes, InvoicePdfCacheTtl);
            return bytes;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to fetch invoice PDF {InvoiceNumber} from FOMS", clean);
            return null;
        }
    }

    private static string ComputeAttachmentSignature(Guid attachmentId, string secret)
    {
        var keyBytes = Encoding.UTF8.GetBytes(secret);
        var dataBytes = Encoding.UTF8.GetBytes($"attachment:{attachmentId:N}");
        var hash = HMACSHA256.HashData(keyBytes, dataBytes);
        return Convert.ToHexString(hash).ToLowerInvariant();
    }

    private async System.Threading.Tasks.Task<(Guid Id, string FileName)?> GetLatestTaskOrCommentAttachmentAsync(Guid taskId)
    {
        var latestTaskAttachment = await _db.TaskAttachments
            .AsNoTracking()
            .Where(a => a.TaskId == taskId)
            .OrderByDescending(a => a.CreatedAt)
            .Select(a => new { a.Id, a.FileName, a.CreatedAt })
            .FirstOrDefaultAsync();

        var latestCommentAttachment = await _db.TaskCommentAttachments
            .AsNoTracking()
            .Where(a => a.Comment != null && a.Comment.TaskId == taskId)
            .OrderByDescending(a => a.CreatedAt)
            .Select(a => new { a.Id, a.FileName, a.CreatedAt })
            .FirstOrDefaultAsync();

        if (latestTaskAttachment == null && latestCommentAttachment == null)
            return null;

        if (latestTaskAttachment != null && latestCommentAttachment != null)
        {
            return latestCommentAttachment.CreatedAt >= latestTaskAttachment.CreatedAt
                ? (latestCommentAttachment.Id, latestCommentAttachment.FileName)
                : (latestTaskAttachment.Id, latestTaskAttachment.FileName);
        }

        return latestTaskAttachment != null
            ? (latestTaskAttachment.Id, latestTaskAttachment.FileName)
            : (latestCommentAttachment!.Id, latestCommentAttachment.FileName);
    }

    public async System.Threading.Tasks.Task SyncAttachmentToFomsIfLinkedAsync(Guid taskId, Guid attachmentId, string fileName)
    {
        var signedUrl = BuildSignedAttachmentUrl(attachmentId, fileName);

        var invoiceDetail = await _db.TaskFomsInvoiceDetails
            .FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (invoiceDetail == null)
        {
            var taskMeta = await _db.Tasks.AsNoTracking()
                .Where(t => t.Id == taskId)
                .Select(t => new { t.Title, t.Description })
                .FirstOrDefaultAsync();
            if (taskMeta != null)
            {
                var match = System.Text.RegularExpressions.Regex.Match(
                    $"{taskMeta.Title ?? ""} {taskMeta.Description ?? ""}",
                    @"Invoice(?:\s+Number)?[:\s]+([A-Za-z0-9-]+)");
                if (match.Success)
                {
                    var invNo = match.Groups[1].Value.Trim();
                    invoiceDetail = await _db.TaskFomsInvoiceDetails
                        .FirstOrDefaultAsync(d => d.InvoiceNumber == invNo);
                    if (invoiceDetail != null)
                    {
                        invoiceDetail.TaskId = taskId;
                    }
                }
            }
        }
        if (invoiceDetail != null)
        {
            invoiceDetail.SignedReceivingCopyUrl = signedUrl;
            invoiceDetail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            var taskStatus = await _db.Tasks.AsNoTracking()
                .Where(t => t.Id == taskId)
                .Select(t => t.Status)
                .FirstOrDefaultAsync();

            // Defect 91: re-sync the endorsement only after Coordinator approval (task Completed).
            if (taskStatus == Models.Enums.TaskStatus.Completed)
            {
                try
                {
                    await SendInvoiceEndorsementCompletionAsync(taskId);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Auto re-sync of FOMS endorsement attachment failed for task {TaskId}", taskId);
                }
            }
        }

        var liquidationDetail = await _db.TaskFomsLiquidationDetails
            .FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (liquidationDetail != null)
        {
            liquidationDetail.CorrectedReceiptsUrl = signedUrl;
            liquidationDetail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            var taskStatus = await _db.Tasks.AsNoTracking()
                .Where(t => t.Id == taskId)
                .Select(t => t.Status)
                .FirstOrDefaultAsync();

            if (taskStatus == Models.Enums.TaskStatus.Completed
                || liquidationDetail.FomsSyncStatus == "Synced"
                || liquidationDetail.FomsSyncStatus == "CallbackSuccess")
            {
                try
                {
                    await SendLiquidationCorrectionCallbackAsync(taskId);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Auto re-sync of FOMS liquidation attachment failed for task {TaskId}", taskId);
                }
            }
        }
    }

    private static DateTime? ToUtc(DateTime? dt) =>
        dt.HasValue ? (dt.Value.Kind == DateTimeKind.Utc ? dt.Value : DateTime.SpecifyKind(dt.Value, DateTimeKind.Utc)) : null;

    private static DateTime ToUtc(DateTime dt) =>
        dt.Kind == DateTimeKind.Utc ? dt : DateTime.SpecifyKind(dt, DateTimeKind.Utc);

    /// <summary>
    /// Integration 1 (FOMS → STARS): Receives a finalized invoice from FOMS and creates an endorsement task in STARS.
    /// </summary>
    public async Task<ApiResponseDTO<FomsEndorsementResponseDTO>> CreateEndorsementTaskAsync(FomsEndorsementRequestDTO dto)
    {
        if (string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure("InvoiceNumber is required");

        // Idempotency: If an endorsement detail already exists for this invoice, return existing task
        var existingDetail = await _db.TaskFomsInvoiceDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.InvoiceNumber == dto.InvoiceNumber.Trim());

        if (existingDetail != null && existingDetail.Task != null)
        {
            // FR-044: If an open task exists, append an official audit remark (TaskComment) and halt duplicate creation
            if (existingDetail.Task.Status != Models.Enums.TaskStatus.Completed &&
                existingDetail.Task.Status != Models.Enums.TaskStatus.Cancelled)
            {
                var commentAuthorId = existingDetail.Task.CreatedById != Guid.Empty
                    ? existingDetail.Task.CreatedById
                    : (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync());

                _db.TaskComments.Add(new TaskComment
                {
                    Id = Guid.NewGuid(),
                    TaskId = existingDetail.TaskId,
                    AuthorId = commentAuthorId,
                    Content = $"[FOMS Endorsement Sync] Duplicate endorsement request received from FOMS for invoice {dto.InvoiceNumber.Trim()}. Details verified and acknowledged.",
                    CreatedAt = DateTime.UtcNow
                });
                await _db.SaveChangesAsync();
            }

            return ApiResponseDTO<FomsEndorsementResponseDTO>.Success(new FomsEndorsementResponseDTO
            {
                IsSuccess = true,
                StarsTaskId = existingDetail.TaskId,
                StarsTaskNumber = existingDetail.Task.TaskNumber,
                InvoiceNumber = existingDetail.InvoiceNumber,
                Status = existingDetail.EndorsementStatus,
                AssignedTo = "Optimal Coordinator",
                Message = "Invoice endorsement task already exists in STARS (idempotent response)."
            });
        }

        // Inactive Account Gate Enforcement: Block new client-linked tasks if client is Inactive
        if (!string.IsNullOrWhiteSpace(dto.ClientAccountId))
        {
            var clientAccount = await _db.FomsClientAccounts
                .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == dto.ClientAccountId.Trim().ToUpper());
            if (clientAccount != null && string.Equals(clientAccount.Status, "Inactive", StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure($"Client account '{dto.ClientAccountId.Trim()}' is inactive. Cannot create new tasks for inactive clients.");
            }
        }
        else if (!string.IsNullOrWhiteSpace(dto.ClientName))
        {
            var clientAccount = await _db.FomsClientAccounts
                .FirstOrDefaultAsync(c => c.ClientName == dto.ClientName.Trim());
            if (clientAccount != null && string.Equals(clientAccount.Status, "Inactive", StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure($"Client account '{dto.ClientName.Trim()}' is inactive. Cannot create new tasks for inactive clients.");
            }
        }

        // Determine creator/manager user
        var defaultCreatorId = await _db.Users
            .Where(u => u.Role == UserRole.Manager || u.Role == UserRole.Coordinator)
            .Select(u => u.Id)
            .FirstOrDefaultAsync();

        if (defaultCreatorId == Guid.Empty)
        {
            defaultCreatorId = await _db.Users.Select(u => u.Id).FirstOrDefaultAsync();
        }

        var taskNumber = TaskNumberGenerator.Generate(8);
        var now = DateTime.UtcNow;
        var documentUrl = NormalizeInvoiceDocumentUrl(dto.InvoiceDocumentUrl, dto.InvoiceNumber);

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = taskNumber,
            Title = $"[FOMS Endorsement] Invoice {dto.InvoiceNumber.Trim()} - {dto.ClientName.Trim()}",
            Description = $"Deliver finalized invoice {dto.InvoiceNumber.Trim()} to client {dto.ClientName.Trim()} for official receiving endorsement and signature.\n" +
                          $"Amount: ₱{dto.InvoiceAmount:N2}\n" +
                          $"Due Date: {(dto.DueDate.HasValue ? dto.DueDate.Value.ToString("yyyy-MM-dd") : "30 days upon receipt")}\n" +
                          $"Address: {dto.ClientAddress ?? "N/A"}\n" +
                          $"Contact: {dto.ClientContactPerson ?? "N/A"} ({dto.ClientContactNumber ?? "N/A"})\n" +
                          $"Document: {documentUrl ?? "Attached in FOMS"}\n" +
                          $"Remarks: {dto.Remarks ?? "Finalized invoice endorsement requested"}",
            PriorityLevel = PriorityLevel.Medium,
            Status = Models.Enums.TaskStatus.NotStarted,
            Classification = TaskClassification.SpecialTask,
            Deadline = ToUtc(dto.DueDate) ?? now.AddDays(7),
            CreatedById = defaultCreatorId,
            CreatedAt = now,
            UpdatedAt = now
        };

        _db.Tasks.Add(task);

        var endorsementDetail = new TaskFomsInvoiceDetail
        {
            TaskId = task.Id,
            InvoiceNumber = dto.InvoiceNumber.Trim(),
            ClientName = dto.ClientName.Trim(),
            ClientAddress = dto.ClientAddress?.Trim(),
            ClientContactPerson = dto.ClientContactPerson?.Trim(),
            ClientContactNumber = dto.ClientContactNumber?.Trim(),
            ClientEmail = dto.ClientEmail?.Trim(),
            InvoiceAmount = dto.InvoiceAmount,
            BillingDate = ToUtc(dto.BillingDate ?? dto.SentDate),
            DueDate = ToUtc(dto.DueDate),
            InvoiceDocumentUrl = documentUrl,
            EndorsementStatus = "PendingEndorsement",
            FomsSyncStatus = "Synced",
            LastSyncedAt = now,
            CreatedAt = now,
            UpdatedAt = now
        };

        _db.TaskFomsInvoiceDetails.Add(endorsementDetail);

        // Destination Scoping (FR-019): Evaluate coordinator workload and assign optimal coordinator
        var optimalCoordinator = await _db.Users
            .Where(u => u.Role == UserRole.Coordinator && (u.EmploymentStatus == "Active" || u.EmploymentStatus == null) && u.IsActive && !u.IsDeactivated)
            .OrderBy(u => _db.TaskAssignments.Count(a => a.AssignedUserId == u.Id && a.Task!.Status != Models.Enums.TaskStatus.Completed && a.Task!.Status != Models.Enums.TaskStatus.Cancelled))
            .FirstOrDefaultAsync();

        if (optimalCoordinator == null)
        {
            optimalCoordinator = await _db.Users
                .Where(u => (u.Role == UserRole.Coordinator || u.Role == UserRole.Manager) && u.IsActive && !u.IsDeactivated)
                .OrderBy(u => _db.TaskAssignments.Count(a => a.AssignedUserId == u.Id && a.Task!.Status != Models.Enums.TaskStatus.Completed && a.Task!.Status != Models.Enums.TaskStatus.Cancelled))
                .FirstOrDefaultAsync();
        }

        if (optimalCoordinator != null)
        {
            _db.TaskAssignments.Add(new TaskAssignment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AssignedUserId = optimalCoordinator.Id,
                AssignedAt = now,
                CompletionPercentage = 0
            });
        }

        await _db.SaveChangesAsync();

        // Dispatch in-app notification (FR-033) alerting the assigned Coordinator
        if (optimalCoordinator != null)
        {
            try
            {
                await _notificationService.SendNotificationAsync(
                    optimalCoordinator.Id,
                    NotificationType.TaskAssigned,
                    "Invoice Endorsement Task Assigned",
                    $"New invoice delivery and endorsement task assigned for Invoice {dto.InvoiceNumber.Trim()} ({dto.ClientName.Trim()}).",
                    task.Id);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to send assignment notification for task {TaskId}", task.Id);
            }
        }

        // Record inbound event in audit logging (FR-046)
        try
        {
            var coordinatorName = optimalCoordinator != null
                ? (!string.IsNullOrWhiteSpace(optimalCoordinator.FirstName) ? $"{optimalCoordinator.FirstName} {optimalCoordinator.LastName}".Trim() : optimalCoordinator.Username)
                : "Unassigned";

            await _auditLogService.LogAsync(
                defaultCreatorId != Guid.Empty ? defaultCreatorId : null,
                AuditActionType.Create,
                "TaskManagement",
                task.Id,
                null,
                $"Created invoice endorsement delivery task for invoice {dto.InvoiceNumber.Trim()} assigned to {coordinatorName}.",
                "TaskManagement");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write audit log for task {TaskId}", task.Id);
        }

        var assignedDisplay = optimalCoordinator != null
            ? (!string.IsNullOrWhiteSpace(optimalCoordinator.FirstName) ? $"{optimalCoordinator.FirstName} {optimalCoordinator.LastName}".Trim() : optimalCoordinator.Username)
            : "Optimal Coordinator";

        return ApiResponseDTO<FomsEndorsementResponseDTO>.Success(new FomsEndorsementResponseDTO
        {
            IsSuccess = true,
            StarsTaskId = task.Id,
            StarsTaskNumber = task.TaskNumber,
            InvoiceNumber = endorsementDetail.InvoiceNumber,
            Status = endorsementDetail.EndorsementStatus,
            AssignedTo = assignedDisplay,
            Message = "Invoice endorsement task created and assigned."
        });
    }

    /// <summary>
    /// Integration 1 (STARS → FOMS): Sends completion callback with signed copy URL and received date to FOMS.
    /// </summary>
    public async Task<ApiResponseDTO<bool>> SendInvoiceEndorsementCompletionAsync(
        Guid taskId, Guid? reviewerId = null, SubmitSignedEndorsementDTO? explicitSubmission = null)
    {
        var detail = await _db.TaskFomsInvoiceDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        var task = detail?.Task ?? await _db.Tasks.FindAsync(taskId);

        // Fallback: If detail is not linked by TaskId, search by Invoice Number from task title / description
        if (detail == null && task != null)
        {
            var title = task.Title ?? "";
            var desc = task.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match($"{title} {desc}", @"(?:Invoice|invoice)[:\s]+([A-Za-z0-9-]+)");
            if (invoiceMatch.Success)
            {
                var invNo = invoiceMatch.Groups[1].Value.Trim();
                detail = await _db.TaskFomsInvoiceDetails.FirstOrDefaultAsync(d => d.InvoiceNumber == invNo);
                if (detail != null)
                {
                    detail.TaskId = taskId;
                }
                else
                {
                    detail = new TaskFomsInvoiceDetail
                    {
                        TaskId = taskId,
                        InvoiceNumber = invNo,
                        ClientName = title.Replace("[FOMS Endorsement]", "").Trim(),
                        EndorsementStatus = "PendingEndorsement",
                        CreatedAt = DateTime.UtcNow,
                        UpdatedAt = DateTime.UtcNow
                    };
                    _db.TaskFomsInvoiceDetails.Add(detail);
                }
            }
        }

        if (detail == null)
            return ApiResponseDTO<bool>.Failure("No FOMS invoice endorsement linked to this task");

        if (task == null)
            return ApiResponseDTO<bool>.Failure("Task not found");

        // Defect 91: FOMS starts the 30-day payment clock on this callback, so it is only sent once the
        // Coordinator has approved the task. The M2M dispatch trigger (no reviewer, explicit submission) is exempt.
        var isM2MDispatch = reviewerId == null && explicitSubmission != null;
        if (task.Status != Models.Enums.TaskStatus.Completed && !isM2MDispatch)
            return ApiResponseDTO<bool>.Failure("Endorsement can only be forwarded to FOMS after the Coordinator approves the task.");

        if (explicitSubmission != null)
        {
            detail.ActualReceivedDate = explicitSubmission.ActualReceivedDate;
            if (!string.IsNullOrWhiteSpace(explicitSubmission.SignedCopyUrl)
                && !IsPlaceholderBlobUrl(explicitSubmission.SignedCopyUrl))
                detail.SignedReceivingCopyUrl = explicitSubmission.SignedCopyUrl.Trim();
            if (!string.IsNullOrWhiteSpace(explicitSubmission.DeliveryRemarks))
                detail.DeliveryRemarks = explicitSubmission.DeliveryRemarks.Trim();
        }

        if (!detail.ActualReceivedDate.HasValue)
        {
            detail.ActualReceivedDate = DateTime.UtcNow;
        }

        if (string.IsNullOrWhiteSpace(detail.SignedReceivingCopyUrl)
            || !detail.SignedReceivingCopyUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase)
            || IsPlaceholderBlobUrl(detail.SignedReceivingCopyUrl))
        {
            detail.SignedReceivingCopyUrl = null;

            var latestAttachment = await GetLatestTaskOrCommentAttachmentAsync(taskId);
            if (latestAttachment.HasValue)
            {
                detail.SignedReceivingCopyUrl = BuildSignedAttachmentUrl(latestAttachment.Value.Id, latestAttachment.Value.FileName);
            }
        }

        var reviewer = reviewerId.HasValue ? await _db.Users.FindAsync(reviewerId.Value) : null;
        var completedByName = reviewer != null
            ? $"{reviewer.FirstName} {reviewer.LastName}".Trim()
            : "Operations Coordinator";

        // QA-001: prefer the reviewer's real remark over a generic text when no delivery remark was recorded.
        var deliveryRemarks = detail.DeliveryRemarks;
        if (string.IsNullOrWhiteSpace(deliveryRemarks) && reviewerId.HasValue)
        {
            deliveryRemarks = await _db.TaskComments.AsNoTracking()
                .Where(c => c.TaskId == taskId && c.AuthorId == reviewerId.Value && !string.IsNullOrWhiteSpace(c.Content) && !c.Content.StartsWith("["))
                .OrderByDescending(c => c.CreatedAt)
                .Select(c => c.Content)
                .FirstOrDefaultAsync();
        }

        var payload = new StarsEndorsementCompletionDTO
        {
            InvoiceNumber = detail.InvoiceNumber,
            StarsTaskId = task.Id,
            StarsTaskNumber = task.TaskNumber,
            CompletionResult = "Completed",
            DeliveryResult = "Delivered",
            CoordinatorId = reviewerId,
            ActualReceivedDate = detail.ActualReceivedDate.Value,
            SignedCopyUrl = detail.SignedReceivingCopyUrl,
            DeliveryRemarks = !string.IsNullOrWhiteSpace(deliveryRemarks) ? deliveryRemarks.Trim() : $"Approved in STARS by {completedByName}",
            CompletedAt = DateTime.UtcNow,
            CompletedBy = completedByName
        };

        if (!IsConfigured)
        {
            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = "FOMS integration is not configured (missing BaseUrl or OutboundApiKey)";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Endorsement Sync Failed",
                        $"Invoice endorsement completion for {detail.InvoiceNumber} could not be synced to FOMS. Task remains Completed. Please retry when FOMS is available.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogWarning("Cannot send endorsement completion for task {TaskId}: FOMS integration not configured", taskId);
            return ApiResponseDTO<bool>.Failure("FOMS integration is not configured on this server");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(30);

            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/invoice-endorsed";
            using var req = new HttpRequestMessage(HttpMethod.Post, endpoint)
            {
                Content = JsonContent.Create(payload)
            };
            req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var res = await client.SendAsync(req);
            var responseBody = await res.Content.ReadAsStringAsync();

            if (res.IsSuccessStatusCode)
            {
                detail.EndorsementStatus = "Completed";
                detail.FomsSyncStatus = "Synced";
                detail.LastSyncedAt = DateTime.UtcNow;
                detail.LastSyncError = null;
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();

                _logger.LogInformation("Successfully synced endorsement completion to FOMS for invoice {InvoiceNumber}", detail.InvoiceNumber);
                return ApiResponseDTO<bool>.Success(true, "Endorsement completion acknowledged by FOMS");
            }

            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = $"HTTP {(int)res.StatusCode}: {responseBody}";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Endorsement Sync Failed",
                        $"Invoice endorsement completion for {detail.InvoiceNumber} could not be synced to FOMS. Task remains Completed. Please retry when FOMS is available.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogWarning("FOMS returned HTTP {Status} for invoice {InvoiceNumber}: {Body}", (int)res.StatusCode, detail.InvoiceNumber, responseBody);
            return ApiResponseDTO<bool>.Failure($"FOMS returned HTTP {(int)res.StatusCode}: {responseBody}");
        }
        catch (Exception ex)
        {
            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = ex.Message;
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Endorsement Sync Failed",
                        $"Invoice endorsement completion for {detail.InvoiceNumber} could not be synced to FOMS. Task remains Completed. Please retry when FOMS is available.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogError(ex, "Exception sending endorsement completion for invoice {InvoiceNumber}", detail.InvoiceNumber);
            return ApiResponseDTO<bool>.Failure($"Failed to contact FOMS: {ex.Message}");
        }
    }

    /// <summary>
    /// Integration 2 (FOMS → STARS): Real-time payment / invoice workflow status update pushed from FOMS.
    /// </summary>
    public async Task<ApiResponseDTO<bool>> ProcessPaymentStatusWebhookAsync(FomsPaymentStatusDTO dto)
    {
        if (string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            return ApiResponseDTO<bool>.Failure("InvoiceNumber is required");

        var cleanInvoiceNumber = dto.InvoiceNumber.Trim();
        if (string.IsNullOrWhiteSpace(dto.ClientAccountId))
            return ApiResponseDTO<bool>.Failure("ClientAccountId is required");

        // Integration 2 defense-in-depth: payments still awaiting FOMS validation must never be stored.
        if (IsPendingPaymentValidation(dto.PaymentStatus) || IsPendingPaymentValidation(dto.CurrentStatus))
        {
            _logger.LogInformation("Rejected FOMS payment status for invoice {InvoiceNumber}: payment is pending validation", cleanInvoiceNumber);
            return ApiResponseDTO<bool>.Failure("Payment is pending validation in FOMS and cannot be synchronized until validated.");
        }

        var clientAccountId = NormalizeClientAccountId(dto.ClientAccountId);
        var clientName = string.IsNullOrWhiteSpace(dto.ClientName) ? clientAccountId : dto.ClientName.Trim();

        // Determine effective statuses and dates
        var invoiceStatus = !string.IsNullOrWhiteSpace(dto.InvoiceStatus) ? dto.InvoiceStatus.Trim() : null;
        var paymentStatus = !string.IsNullOrWhiteSpace(dto.PaymentStatus)
            ? dto.PaymentStatus.Trim()
            : (string.Equals(dto.CurrentStatus, "Paid", StringComparison.OrdinalIgnoreCase) || dto.OutstandingBalance <= 0 ? "Paid" : "Unpaid");

        var dueStatus = !string.IsNullOrWhiteSpace(dto.DueStatus)
            ? dto.DueStatus.Trim()
            : (string.Equals(dto.CurrentStatus, "Overdue", StringComparison.OrdinalIgnoreCase) ? "Overdue" : "Normal");

        var agingBucket = !string.IsNullOrWhiteSpace(dto.AgingBucket) ? dto.AgingBucket.Trim() : "Current";

        // FOMS sends overdue only in DueStatus (CurrentStatus mirrors paymentStatus), so derive it here.
        var currentStatus = !string.IsNullOrWhiteSpace(dto.CurrentStatus)
            ? dto.CurrentStatus.Trim()
            : (paymentStatus == "Paid" ? "Paid" : (dueStatus == "Overdue" ? "Overdue" : (invoiceStatus ?? "Unpaid")));
        if (!string.Equals(paymentStatus, "Paid", StringComparison.OrdinalIgnoreCase) && dto.OutstandingBalance > 0
            && string.Equals(dueStatus, "Overdue", StringComparison.OrdinalIgnoreCase))
            currentStatus = "Overdue";

        var effectiveDueDate = dto.DueDate ?? dto.NextDueDate;
        var now = DateTime.UtcNow;

        var record = await _db.FomsClientFinancialStatuses
            .FirstOrDefaultAsync(s => s.InvoiceNumber == cleanInvoiceNumber);

        if (record == null)
        {
            record = new FomsClientFinancialStatus
            {
                ClientAccountId = clientAccountId,
                ClientName = clientName,
                InvoiceNumber = cleanInvoiceNumber,
                CurrentStatus = currentStatus,
                InvoiceStatus = invoiceStatus,
                PaymentStatus = paymentStatus,
                DueStatus = dueStatus,
                AgingBucket = agingBucket,
                TotalAmount = dto.TotalAmount,
                AmountPaid = dto.AmountPaid,
                OutstandingBalance = dto.OutstandingBalance,
                NextDueDate = ToUtc(effectiveDueDate),
                LastPaymentDate = ToUtc(dto.LastPaymentDate),
                LastUpdatedFromFoms = now
            };
            _db.FomsClientFinancialStatuses.Add(record);
        }
        else
        {
            record.ClientAccountId = clientAccountId;
            if (!string.IsNullOrWhiteSpace(dto.ClientName))
                record.ClientName = clientName;
            record.CurrentStatus = currentStatus;
            // Defect #102: a staged collection alert stays until the invoice is settled.
            var keepAlert = string.Equals(record.InvoiceStatus, CollectionAlertInvoiceStatus, StringComparison.Ordinal)
                && dto.OutstandingBalance > 0 && !string.Equals(paymentStatus, "Paid", StringComparison.OrdinalIgnoreCase);
            if (!keepAlert)
                record.InvoiceStatus = invoiceStatus
                    ?? (string.Equals(record.InvoiceStatus, CollectionAlertInvoiceStatus, StringComparison.Ordinal) ? currentStatus : record.InvoiceStatus);
            record.PaymentStatus = paymentStatus;
            record.DueStatus = dueStatus;
            record.AgingBucket = agingBucket;
            if (dto.TotalAmount > 0) record.TotalAmount = dto.TotalAmount;
            record.AmountPaid = dto.AmountPaid;
            record.OutstandingBalance = dto.OutstandingBalance;
            if (effectiveDueDate.HasValue) record.NextDueDate = ToUtc(effectiveDueDate);
            if (dto.LastPaymentDate.HasValue) record.LastPaymentDate = ToUtc(dto.LastPaymentDate);
            record.LastUpdatedFromFoms = now;
        }

        await _db.SaveChangesAsync();
        // Defect #98: the next dashboard/payments read must reflect this update, so drop the AR pull cooldown.
        _cache?.Remove(FomsArSyncCooldownKey);
        _logger.LogInformation("Recorded FOMS financial status update for invoice {InvoiceNumber}: Status={Status}, PaymentStatus={PaymentStatus}, Balance={Balance}",
            record.InvoiceNumber, record.CurrentStatus, record.PaymentStatus, record.OutstandingBalance);

        // 1. Notification Alerts (FR-033)
        var invoiceDetail = await _db.TaskFomsInvoiceDetails
            .Include(d => d.Task)
                .ThenInclude(t => t!.Assignments)
            .FirstOrDefaultAsync(d => d.InvoiceNumber == cleanInvoiceNumber);

        var collectionDetail = await _db.TaskFomsCollectionDetails
            .Include(c => c.Task)
                .ThenInclude(t => t!.Assignments)
            .FirstOrDefaultAsync(c => c.InvoiceNumber == cleanInvoiceNumber);

        var coordinatorUserIds = new HashSet<Guid>();
        if (invoiceDetail?.Task?.Assignments != null)
        {
            foreach (var a in invoiceDetail.Task.Assignments)
            {
                if (a.AssignedUserId != Guid.Empty) coordinatorUserIds.Add(a.AssignedUserId);
            }
        }
        if (collectionDetail?.Task?.Assignments != null)
        {
            foreach (var a in collectionDetail.Task.Assignments)
            {
                if (a.AssignedUserId != Guid.Empty) coordinatorUserIds.Add(a.AssignedUserId);
            }
        }

        if (coordinatorUserIds.Count == 0)
        {
            var fallbackCoordinators = await _db.Users
                .Where(u => u.Role == UserRole.Coordinator && u.IsActive && !u.IsDeactivated)
                .Select(u => u.Id)
                .ToListAsync();

            if (fallbackCoordinators.Count == 0)
            {
                fallbackCoordinators = await _db.Users
                    .Where(u => u.Role == UserRole.Coordinator)
                    .Select(u => u.Id)
                    .ToListAsync();
            }

            foreach (var cId in fallbackCoordinators)
            {
                coordinatorUserIds.Add(cId);
            }
        }

        var isOverdue = string.Equals(dueStatus, "Overdue", StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(currentStatus, "Overdue", StringComparison.OrdinalIgnoreCase);

        var isPaid = string.Equals(paymentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(currentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
                     dto.OutstandingBalance <= 0;

        var refTaskId = collectionDetail?.TaskId ?? invoiceDetail?.TaskId;

        if (isOverdue)
        {
            var overdueTitle = "Invoice Overdue Alert";
            var overdueMsg = $"Invoice {cleanInvoiceNumber} for {clientName} is now overdue (Outstanding: ₱{dto.OutstandingBalance:N2}).";
            foreach (var cId in coordinatorUserIds)
            {
                await _notificationService.SendNotificationAsync(
                    cId,
                    NotificationType.TaskOverdue,
                    overdueTitle,
                    overdueMsg,
                    refTaskId);
            }
        }
        else if (isPaid)
        {
            var paidTitle = "Invoice Payment Settled";
            var paidMsg = $"Invoice {cleanInvoiceNumber} for {clientName} has been settled in full.";
            foreach (var cId in coordinatorUserIds)
            {
                await _notificationService.SendNotificationAsync(
                    cId,
                    NotificationType.TaskCompleted,
                    paidTitle,
                    paidMsg,
                    refTaskId);
            }
        }

        // 2. Collection Follow-up Interception & Conclusion (Workflow Step 6)
        var openCollection = (collectionDetail?.Task != null &&
                              collectionDetail.Task.Status != Models.Enums.TaskStatus.Completed &&
                              collectionDetail.Task.Status != Models.Enums.TaskStatus.Cancelled)
            ? collectionDetail
            : null;

        if (openCollection != null && isPaid)
        {
            var commentAuthorId = openCollection.Task!.CreatedById != Guid.Empty
                ? openCollection.Task.CreatedById
                : (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync());

            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = openCollection.TaskId,
                AuthorId = commentAuthorId,
                Content = $"[FOMS Payment Notification] Full payment settled for invoice {cleanInvoiceNumber}. Outstanding balance cleared. Follow-up concluded.",
                CreatedAt = DateTime.UtcNow
            });

            openCollection.Task.Status = Models.Enums.TaskStatus.Completed;
            openCollection.Task.UpdatedAt = DateTime.UtcNow;

            await _db.SaveChangesAsync();

            var collectionAssignees = await _db.TaskAssignments
                .Where(a => a.TaskId == openCollection.TaskId)
                .Select(a => a.AssignedUserId)
                .ToListAsync();

            foreach (var assigneeId in collectionAssignees)
            {
                await _notificationService.SendNotificationAsync(
                    assigneeId,
                    NotificationType.TaskCompleted,
                    "Collection Follow-up Concluded",
                    $"[FOMS Payment Notification] Full payment settled for invoice {cleanInvoiceNumber}. Outstanding balance cleared. Follow-up concluded.",
                    openCollection.TaskId);
            }

            try
            {
                await _auditLogService.LogAsync(
                    commentAuthorId != Guid.Empty ? commentAuthorId : null,
                    AuditActionType.Update,
                    "TaskManagement",
                    openCollection.TaskId,
                    null,
                    $"Concluded collection follow-up task {openCollection.Task.TaskNumber} for settled invoice {cleanInvoiceNumber}.",
                    "FomsIntegration");
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to write audit log for concluded collection task {TaskId}", openCollection.TaskId);
            }
        }

        // 3. Event Logging (FR-046)
        try
        {
            await _auditLogService.LogAsync(
                null,
                AuditActionType.Update,
                "FomsClientFinancialStatus",
                record.Id,
                null,
                $"Updated financial status for invoice {cleanInvoiceNumber}: Status={record.CurrentStatus}, PaymentStatus={record.PaymentStatus}, Balance=₱{record.OutstandingBalance:N2}.",
                "FomsIntegration");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write audit log for financial status record {RecordId}", record.Id);
        }

        return ApiResponseDTO<bool>.Success(true, "Payment status recorded successfully");
    }

    /// <summary>
    /// Integration 3 (FOMS → STARS): Overdue accounts collection alert from FOMS aging logic.
    /// Creates a collection follow-up task and routes via Graph Routing / workload distribution.
    /// </summary>
    public async Task<ApiResponseDTO<FomsEndorsementResponseDTO>> ProcessOverdueAlertWebhookAsync(FomsOverdueAlertDTO dto)
    {
        if (string.IsNullOrWhiteSpace(dto.InvoiceNumber))
            return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure("InvoiceNumber is required");

        // Idempotency: If an active collection follow-up task already exists for this invoice, return it
        var existingActiveCollection = await _db.TaskFomsCollectionDetails
            .Include(c => c.Task)
            .FirstOrDefaultAsync(c => c.InvoiceNumber == dto.InvoiceNumber.Trim() &&
                                      c.Task != null &&
                                      c.Task.Status != Models.Enums.TaskStatus.Completed &&
                                      c.Task.Status != Models.Enums.TaskStatus.Cancelled);

        if (existingActiveCollection != null && existingActiveCollection.Task != null)
        {
            // FR-044: Append an immutable remark comment (TaskComment) to the existing open task
            var authorId = existingActiveCollection.Task.CreatedById != Guid.Empty
                ? existingActiveCollection.Task.CreatedById
                : (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync());

            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = existingActiveCollection.TaskId,
                AuthorId = authorId,
                Content = $"[FOMS Overdue Alert] Duplicate overdue alert received for invoice {dto.InvoiceNumber.Trim()} ({dto.DaysOverdue} days overdue, ₱{dto.AmountDue:N2}). Existing open task retained per FR-044.",
                CreatedAt = DateTime.UtcNow
            });
            await _db.SaveChangesAsync();

            return ApiResponseDTO<FomsEndorsementResponseDTO>.Success(new FomsEndorsementResponseDTO
            {
                IsSuccess = true,
                StarsTaskId = existingActiveCollection.TaskId,
                StarsTaskNumber = existingActiveCollection.Task.TaskNumber,
                InvoiceNumber = existingActiveCollection.InvoiceNumber,
                Status = existingActiveCollection.Task.Status.ToString(),
                Message = "Active collection follow-up task already exists in STARS; duplicate remark appended (FR-044)."
            });
        }

        // Inactive Account Gate Enforcement: Block new collection tasks if client is Inactive
        if (!string.IsNullOrWhiteSpace(dto.ClientAccountId))
        {
            var clientAccount = await _db.FomsClientAccounts
                .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == dto.ClientAccountId.Trim().ToUpper());
            if (clientAccount != null && string.Equals(clientAccount.Status, "Inactive", StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure($"Client account '{dto.ClientAccountId.Trim()}' is inactive. Cannot create new tasks for inactive clients.");
            }
        }
        else if (!string.IsNullOrWhiteSpace(dto.ClientName))
        {
            var clientAccount = await _db.FomsClientAccounts
                .FirstOrDefaultAsync(c => c.ClientName == dto.ClientName.Trim());
            if (clientAccount != null && string.Equals(clientAccount.Status, "Inactive", StringComparison.OrdinalIgnoreCase))
            {
                return ApiResponseDTO<FomsEndorsementResponseDTO>.Failure($"Client account '{dto.ClientName.Trim()}' is inactive. Cannot create new tasks for inactive clients.");
            }
        }

        // Stage overdue alert in FomsClientFinancialStatuses for manual review instead of auto-creating a STARS task
        var now = DateTime.UtcNow;
        var cleanInv = dto.InvoiceNumber.Trim();
        var cleanAccountId = string.IsNullOrWhiteSpace(dto.ClientAccountId) ? "CLI-FOMS" : dto.ClientAccountId.Trim();
        var cleanClientName = string.IsNullOrWhiteSpace(dto.ClientName) ? "Client" : dto.ClientName.Trim();
        var cleanAging = string.IsNullOrWhiteSpace(dto.AgingStatus) ? "1-30" : dto.AgingStatus.Trim();
        var effectiveDueDate = ToUtc(dto.DueDate) ?? (dto.DaysOverdue > 0 ? now.AddDays(-dto.DaysOverdue) : now);

        var existingStatus = await _db.FomsClientFinancialStatuses
            .FirstOrDefaultAsync(s => s.InvoiceNumber.ToUpper() == cleanInv.ToUpper());

        if (existingStatus == null)
        {
            existingStatus = new FomsClientFinancialStatus
            {
                Id = Guid.NewGuid(),
                ClientAccountId = cleanAccountId,
                ClientName = cleanClientName,
                InvoiceNumber = cleanInv,
                CurrentStatus = "Overdue",
                InvoiceStatus = CollectionAlertInvoiceStatus,
                PaymentStatus = "Unpaid",
                AgingBucket = cleanAging,
                DueStatus = "Overdue",
                TotalAmount = dto.AmountDue,
                AmountPaid = 0m,
                OutstandingBalance = dto.AmountDue,
                NextDueDate = effectiveDueDate,
                LastUpdatedFromFoms = now
            };
            _db.FomsClientFinancialStatuses.Add(existingStatus);
        }
        else
        {
            existingStatus.ClientAccountId = cleanAccountId;
            existingStatus.ClientName = cleanClientName;
            existingStatus.CurrentStatus = "Overdue";
            existingStatus.InvoiceStatus = CollectionAlertInvoiceStatus;
            existingStatus.AgingBucket = cleanAging;
            existingStatus.DueStatus = "Overdue";
            existingStatus.OutstandingBalance = dto.AmountDue > 0 ? dto.AmountDue : existingStatus.OutstandingBalance;
            existingStatus.NextDueDate = effectiveDueDate;
            existingStatus.LastUpdatedFromFoms = now;
        }

        // A re-pushed alert can revive a row a payment webhook had marked Paid: it is unpaid again until FOMS says otherwise.
        if (string.Equals(existingStatus.PaymentStatus, "Paid", StringComparison.OrdinalIgnoreCase) && existingStatus.OutstandingBalance > 0)
            existingStatus.PaymentStatus = "Unpaid";

        await _db.SaveChangesAsync();

        return ApiResponseDTO<FomsEndorsementResponseDTO>.Success(new FomsEndorsementResponseDTO
        {
            IsSuccess = true,
            StarsTaskId = Guid.Empty,
            StarsTaskNumber = string.Empty,
            InvoiceNumber = cleanInv,
            Status = "Awaiting Manual Review",
            AssignedTo = "Pending Manual Review",
            Message = "Overdue alert staged in STARS for manual review."
        });
    }

    /// <summary>
    /// Integration 3 (STARS → FOMS): Submits follow-up outcome for a collection task, marks task completed, and dispatches callback to FOMS (FOMS FR-033).
    /// </summary>
    public async Task<ApiResponseDTO<bool>> SendCollectionOutcomeAsync(
        Guid taskId, SubmitCollectionOutcomeDTO dto, Guid coordinatorId, string coordinatorName)
    {
        if (dto == null)
            return ApiResponseDTO<bool>.Failure("Collection outcome details are required");

        var task = await _db.Tasks
            .Include(t => t.Assignments)
            .FirstOrDefaultAsync(t => t.Id == taskId);

        if (task == null)
            return ApiResponseDTO<bool>.Failure("Task not found");

        if (task.Status == Models.Enums.TaskStatus.Cancelled)
            return ApiResponseDTO<bool>.Failure("Cancelled task cannot have collection outcome recorded");

        var collectionDetail = await _db.TaskFomsCollectionDetails
            .FirstOrDefaultAsync(c => c.TaskId == taskId);

        // Fallback: If not linked by TaskId, check if description or title matches invoice
        if (collectionDetail == null)
        {
            var title = task.Title ?? "";
            var desc = task.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match($"{title} {desc}", @"(?:Invoice|invoice)[:\s]+([A-Za-z0-9-]+)");
            if (invoiceMatch.Success)
            {
                var invNo = invoiceMatch.Groups[1].Value.Trim();
                collectionDetail = await _db.TaskFomsCollectionDetails.FirstOrDefaultAsync(c => c.InvoiceNumber == invNo);
                if (collectionDetail != null)
                {
                    collectionDetail.TaskId = taskId;
                }
            }
        }

        if (collectionDetail == null)
            return ApiResponseDTO<bool>.Failure("Collection follow-up details not found for this task");

        var actionTaken = string.IsNullOrWhiteSpace(dto.ActionTaken) ? "Client Contact" : dto.ActionTaken.Trim();
        var outcome = string.IsNullOrWhiteSpace(dto.Outcome) ? "Promised to Pay" : dto.Outcome.Trim();

        var commentContent = $"[Collection Outcome] Recorded outcome: {outcome}. Action: {actionTaken}." +
                             (dto.PromisedPaymentDate.HasValue ? $" Promised settlement date: {dto.PromisedPaymentDate.Value:yyyy-MM-dd}." : "") +
                             (!string.IsNullOrWhiteSpace(dto.Notes) ? $" Notes: {dto.Notes.Trim()}" : "");

        // Defect #99: resending the same outcome for an already completed task (retry after a failed FOMS callback) only
        // re-sends it to FOMS. It must not add a repeated comment to the task history or move the completion time.
        var isResend = task.Status == Models.Enums.TaskStatus.Completed &&
            await _db.TaskComments
                .Where(c => c.TaskId == taskId && c.Content.StartsWith("[Collection Outcome]"))
                .OrderByDescending(c => c.CreatedAt)
                .Select(c => c.Content)
                .FirstOrDefaultAsync() == commentContent;

        if (!isResend)
        {
            // 1. Transition Task FSM to Completed (FR-022)
            task.Status = Models.Enums.TaskStatus.Completed;
            task.UpdatedAt = DateTime.UtcNow;

            // 2. Append audit remark comment (TaskComment)
            var commentAuthorId = coordinatorId != Guid.Empty
                ? coordinatorId
                : (task.CreatedById != Guid.Empty ? task.CreatedById : (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync()));

            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = taskId,
                AuthorId = commentAuthorId,
                Content = commentContent,
                CreatedAt = DateTime.UtcNow
            });
        }

        // Defect #99: the collection alert is handled now. Consume its marker on every staged row for this invoice so the
        // completed task never stays under "Awaiting STARS Task"; a later FOMS push stages a fresh alert.
        var resolvedInvoiceStatus = string.Equals(outcome, "Settled", StringComparison.OrdinalIgnoreCase) ? "Settled" : "Overdue";
        var upperInv = collectionDetail.InvoiceNumber.Trim().ToUpper();
        var stagedAlerts = await _db.FomsClientFinancialStatuses
            .Where(s => s.InvoiceNumber.ToUpper() == upperInv && s.InvoiceStatus == CollectionAlertInvoiceStatus)
            .ToListAsync();
        foreach (var staged in stagedAlerts)
            staged.InvoiceStatus = resolvedInvoiceStatus;

        // Defect #99: persisted FOMS sync result, so a failed callback stays visible after a refresh.
        var syncDetail = collectionDetail;
        syncDetail.FomsSyncStatus = "Pending";

        await _db.SaveChangesAsync();

        async Task<ApiResponseDTO<bool>> RecordSyncResultAsync(bool synced, string message)
        {
            syncDetail.FomsSyncStatus = synced ? "Synced" : "Failed";
            if (synced)
            {
                syncDetail.LastSyncedAt = DateTime.UtcNow;
                syncDetail.LastSyncError = null;
            }
            else
            {
                syncDetail.LastSyncError = message.Length > 500 ? message[..500] : message;
            }

            try
            {
                await _db.SaveChangesAsync();
            }
            catch (Exception saveEx)
            {
                _logger.LogWarning(saveEx, "Failed to save the FOMS sync status of the collection outcome on task {TaskId}", taskId);
            }

            return synced
                ? ApiResponseDTO<bool>.Success(true, message)
                : ApiResponseDTO<bool>.Failure(message, CollectionOutcomeSyncFailedCode);
        }

        // 3. Write Audit Log Event (FR-046)
        try
        {
            await _auditLogService.LogAsync(
                coordinatorId != Guid.Empty ? coordinatorId : null,
                AuditActionType.Update,
                "TaskManagement",
                taskId,
                null,
                isResend
                    ? $"Resent collection outcome '{outcome}' to FOMS for task {task.TaskNumber} (Invoice {collectionDetail.InvoiceNumber})."
                    : $"Recorded collection outcome '{outcome}' for task {task.TaskNumber} (Invoice {collectionDetail.InvoiceNumber}).",
                "FomsIntegration");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write audit log for collection outcome on task {TaskId}", taskId);
        }

        // 4. Dispatch M2M Webhook Callback to FOMS
        var payload = new StarsCollectionOutcomeDTO
        {
            InvoiceNumber = collectionDetail.InvoiceNumber,
            StarsTaskId = task.Id,
            StarsTaskNumber = task.TaskNumber ?? string.Empty,
            Outcome = outcome,
            PromisedPaymentDate = ToUtc(dto.PromisedPaymentDate),
            ActionTaken = actionTaken,
            Notes = dto.Notes?.Trim(),
            CoordinatorId = coordinatorId != Guid.Empty ? coordinatorId : null,
            CoordinatorName = !string.IsNullOrWhiteSpace(coordinatorName) ? coordinatorName : "STARS Coordinator",
            CompletedAt = DateTime.UtcNow
        };

        if (!IsConfigured)
        {
            _logger.LogWarning("Cannot send collection outcome callback for task {TaskId}: FOMS integration not configured", taskId);
            return await RecordSyncResultAsync(false, "FOMS integration is not configured on this server");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(30);

            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/collection-outcome";
            using var req = new HttpRequestMessage(HttpMethod.Post, endpoint)
            {
                Content = JsonContent.Create(payload)
            };
            req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var res = await client.SendAsync(req);
            var responseBody = await res.Content.ReadAsStringAsync();

            if (res.IsSuccessStatusCode)
            {
                _logger.LogInformation("Successfully synced collection outcome to FOMS for invoice {InvoiceNumber}", collectionDetail.InvoiceNumber);
                return await RecordSyncResultAsync(true, "Collection outcome acknowledged by FOMS");
            }

            if (coordinatorId != Guid.Empty)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        coordinatorId,
                        NotificationType.TaskUpdated,
                        "FOMS Collection Sync Failed",
                        $"Collection outcome for {collectionDetail.InvoiceNumber} could not be synced to FOMS (HTTP {(int)res.StatusCode}). Task remains Completed.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogWarning("FOMS returned HTTP {Status} for collection outcome on invoice {InvoiceNumber}: {Body}", (int)res.StatusCode, collectionDetail.InvoiceNumber, responseBody);
            return await RecordSyncResultAsync(false, $"FOMS returned HTTP {(int)res.StatusCode}: {responseBody}");
        }
        catch (Exception ex)
        {
            if (coordinatorId != Guid.Empty)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        coordinatorId,
                        NotificationType.TaskUpdated,
                        "FOMS Collection Sync Failed",
                        $"Collection outcome for {collectionDetail.InvoiceNumber} could not be synced to FOMS: {ex.Message}. Task remains Completed.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogError(ex, "Exception sending collection outcome for invoice {InvoiceNumber}", collectionDetail.InvoiceNumber);
            return await RecordSyncResultAsync(false, $"Failed to contact FOMS: {ex.Message}");
        }
    }

    /// <summary>
    /// Integration 2 / FR-038: pulls live AR from FOMS into <c>FomsClientFinancialStatuses</c> (cooldown-guarded by the
    /// callers). <paramref name="records"/> must be the tracked rows; new rows are appended to it. Failures are logged and
    /// swallowed so STARS keeps serving its cached records; the cooldown is always (re)armed.
    /// </summary>
    private async System.Threading.Tasks.Task SyncLiveAccountsReceivableAsync(List<FomsClientFinancialStatus> records)
    {
        var syncSucceeded = false;
        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(8);
            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/accounts-receivable";
            using var req = new HttpRequestMessage(HttpMethod.Get, endpoint);
            req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var res = await client.SendAsync(req);
            if (res.IsSuccessStatusCode)
            {
                syncSucceeded = true;
                var content = await res.Content.ReadAsStringAsync();
                using var doc = JsonDocument.Parse(content);
                JsonElement arrayEl = default;
                bool hasArray = false;
                if (doc.RootElement.ValueKind == JsonValueKind.Array)
                {
                    arrayEl = doc.RootElement;
                    hasArray = true;
                }
                else if (doc.RootElement.ValueKind == JsonValueKind.Object)
                {
                    foreach (var propName in new[] { "data", "items", "records", "result", "invoices" })
                    {
                        if (doc.RootElement.TryGetProperty(propName, out var inner) && inner.ValueKind == JsonValueKind.Array)
                        {
                            arrayEl = inner;
                            hasArray = true;
                            break;
                        }
                    }
                }

                if (hasArray)
                {
                    var nowUtc = DateTime.UtcNow;
                    var recordByInvoice = records
                        .Where(r => !string.IsNullOrWhiteSpace(r.InvoiceNumber))
                        .GroupBy(r => r.InvoiceNumber, StringComparer.OrdinalIgnoreCase)
                        .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
                    var hasChanges = false;
                    var seenInvoices = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    var skippedRows = 0;

                    foreach (var el in arrayEl.EnumerateArray())
                    {
                        var invNo = el.ValueKind == JsonValueKind.Object && el.TryGetProperty("invoiceNumber", out var pInvNo) && pInvNo.ValueKind == JsonValueKind.String
                            ? pInvNo.GetString()
                            : null;
                        if (string.IsNullOrWhiteSpace(invNo))
                        {
                            skippedRows++;
                            continue;
                        }
                        seenInvoices.Add(invNo.Trim());

                        var clientCode = el.TryGetProperty("clientCode", out var pCode) ? pCode.GetString()
                            : (el.TryGetProperty("clientAccountId", out var pAccId) ? pAccId.GetString() : null);
                        clientCode = string.IsNullOrWhiteSpace(clientCode) ? "CLI-001" : clientCode;
                        var clientName = el.TryGetProperty("clientName", out var pName) ? pName.GetString() ?? "Client" : "Client";

                        // Defect #98 ("remove all test data"): an E2E / probe invoice FOMS still lists is never stored, so it
                        // can't reach STARS totals. It still counts as seen, so it doesn't make the snapshot look incomplete.
                        if (IsTestMockFomsRecord(clientCode, clientName, invNo))
                            continue;

                        var invAmount = el.TryGetProperty("invoiceAmount", out var pAmt) ? pAmt.GetDecimal()
                            : (el.TryGetProperty("totalAmount", out var pTotAmt) ? pTotAmt.GetDecimal() : 0m);
                        var paidAmt = el.TryGetProperty("paidAmount", out var pPaid) ? pPaid.GetDecimal()
                            : (el.TryGetProperty("amountPaid", out var pAmtPaid) ? pAmtPaid.GetDecimal() : 0m);
                        var outBal = el.TryGetProperty("outstandingBalance", out var pBal) ? pBal.GetDecimal() : (invAmount - paidAmt);
                        var status = el.TryGetProperty("status", out var pStat) ? pStat.GetString()
                            : (el.TryGetProperty("currentStatus", out var pCurStat) ? pCurStat.GetString() : null);
                        status = string.IsNullOrWhiteSpace(status) ? "Pending" : status;
                        var paymentStatus = el.TryGetProperty("paymentStatus", out var pPayStat) ? pPayStat.GetString() : null;
                        var dueStatus = el.TryGetProperty("dueStatus", out var pDueStat) ? pDueStat.GetString() : null;
                        var agingBucket = el.TryGetProperty("agingBucket", out var pAging) ? pAging.GetString() : null;

                        if (string.IsNullOrWhiteSpace(paymentStatus))
                        {
                            paymentStatus = outBal <= 0m || string.Equals(status, "Paid", StringComparison.OrdinalIgnoreCase)
                                ? "Paid"
                                : (paidAmt > 0m ? "PartiallyPaid" : "Unpaid");
                        }

                        // Defect #98 (Figure 2): a Paid invoice never carries an open balance in STARS.
                        if (string.Equals(paymentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(status, "Paid", StringComparison.OrdinalIgnoreCase))
                        {
                            outBal = 0m;
                        }

                        DateTime? due = null;
                        var hasDue = el.TryGetProperty("dueDate", out var pDue) || el.TryGetProperty("nextDueDate", out pDue);
                        if (hasDue && pDue.ValueKind == JsonValueKind.String)
                        {
                            if (DateTime.TryParse(pDue.GetString(), out var parsedDue)) due = DateTime.SpecifyKind(parsedDue, DateTimeKind.Utc);
                        }

                        if (!recordByInvoice.TryGetValue(invNo, out var existing))
                        {
                            existing = new FomsClientFinancialStatus
                            {
                                Id = Guid.NewGuid(),
                                ClientAccountId = clientCode,
                                ClientName = clientName,
                                InvoiceNumber = invNo,
                                CurrentStatus = status,
                                PaymentStatus = paymentStatus,
                                DueStatus = dueStatus ?? (string.Equals(status, "Overdue", StringComparison.OrdinalIgnoreCase) ? "Overdue" : "Current"),
                                AgingBucket = agingBucket ?? string.Empty,
                                TotalAmount = invAmount,
                                AmountPaid = paidAmt,
                                OutstandingBalance = outBal,
                                NextDueDate = due,
                                LastUpdatedFromFoms = nowUtc
                            };
                            _db.FomsClientFinancialStatuses.Add(existing);
                            records.Add(existing);
                            recordByInvoice[invNo] = existing;
                            hasChanges = true;
                        }
                        else
                        {
                            // Do not regress a fresher Paid webhook record back to Unpaid/Open
                            var alreadyPaid = string.Equals(existing.CurrentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
                                              string.Equals(existing.PaymentStatus, "Paid", StringComparison.OrdinalIgnoreCase);
                            var incomingPaid = string.Equals(status, "Paid", StringComparison.OrdinalIgnoreCase) ||
                                               string.Equals(paymentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ||
                                               outBal <= 0m;
                            if (alreadyPaid && !incomingPaid)
                            {
                                continue;
                            }

                            var resolvedDueStatus = dueStatus ?? existing.DueStatus;
                            var resolvedAgingBucket = agingBucket ?? existing.AgingBucket;
                            var resolvedStatus = status;
                            var resolvedDue = due;
                            var resolvedInvoiceStatus = existing.InvoiceStatus;

                            // Defect #102: FOMS still lists a pushed overdue invoice as Sent / Pending Endorsement with a
                            // future due date. Keep the staged alert's overdue view (status, due status, due date, aging)
                            // while a balance is open; amounts still follow FOMS. Clear it once the invoice is settled.
                            if (string.Equals(existing.InvoiceStatus, CollectionAlertInvoiceStatus, StringComparison.Ordinal))
                            {
                                if (outBal > 0m && !incomingPaid)
                                {
                                    resolvedStatus = existing.CurrentStatus;
                                    resolvedDueStatus = existing.DueStatus;
                                    resolvedAgingBucket = existing.AgingBucket;
                                    resolvedDue = existing.NextDueDate;
                                }
                                else
                                {
                                    resolvedInvoiceStatus = status;
                                }
                            }

                            if (!string.Equals(existing.ClientAccountId, clientCode, StringComparison.Ordinal) ||
                                !string.Equals(existing.ClientName, clientName, StringComparison.Ordinal) ||
                                !string.Equals(existing.CurrentStatus, resolvedStatus, StringComparison.Ordinal) ||
                                !string.Equals(existing.InvoiceStatus, resolvedInvoiceStatus, StringComparison.Ordinal) ||
                                !string.Equals(existing.PaymentStatus, paymentStatus, StringComparison.Ordinal) ||
                                !string.Equals(existing.DueStatus, resolvedDueStatus, StringComparison.Ordinal) ||
                                !string.Equals(existing.AgingBucket, resolvedAgingBucket, StringComparison.Ordinal) ||
                                existing.TotalAmount != invAmount ||
                                existing.AmountPaid != paidAmt ||
                                existing.OutstandingBalance != outBal ||
                                existing.NextDueDate != resolvedDue)
                            {
                                existing.ClientAccountId = clientCode;
                                existing.ClientName = clientName;
                                existing.CurrentStatus = resolvedStatus;
                                existing.InvoiceStatus = resolvedInvoiceStatus;
                                existing.PaymentStatus = paymentStatus;
                                existing.DueStatus = resolvedDueStatus;
                                existing.AgingBucket = resolvedAgingBucket;
                                existing.TotalAmount = invAmount;
                                existing.AmountPaid = paidAmt;
                                existing.OutstandingBalance = outBal;
                                existing.NextDueDate = resolvedDue;
                                existing.LastUpdatedFromFoms = nowUtc;
                                hasChanges = true;
                            }
                        }
                    }

                    // Defect #98: FOMS's feed is the authoritative AR snapshot. Only when it is provably complete
                    // (declared count present and equal to the rows, no malformed rows, not empty) drop STARS rows FOMS
                    // no longer lists (stale, voided, seeded or test rows), so totals match FOMS TOTAL AR. Staged
                    // non-test collection alerts with an open balance are kept: they await a STARS task. O(N + M).
                    var snapshotComplete = skippedRows == 0
                        && seenInvoices.Count > 0
                        && doc.RootElement.ValueKind == JsonValueKind.Object
                        && doc.RootElement.TryGetProperty("count", out var pCount)
                        && pCount.ValueKind == JsonValueKind.Number
                        && pCount.TryGetInt32(out var declaredCount)
                        && declaredCount == arrayEl.GetArrayLength();
                    if (snapshotComplete)
                    {
                        var stale = records.Where(r =>
                        {
                            if (string.IsNullOrWhiteSpace(r.InvoiceNumber)) return true;
                            if (seenInvoices.Contains(r.InvoiceNumber.Trim())) return false;
                            var isLiveAlert = string.Equals(r.InvoiceStatus, CollectionAlertInvoiceStatus, StringComparison.Ordinal)
                                && r.OutstandingBalance > 0m
                                && !IsTestMockFomsRecord(r.ClientAccountId, r.ClientName, r.InvoiceNumber);
                            return !isLiveAlert;
                        }).ToList();

                        if (stale.Count > 0)
                        {
                            var staleSet = new HashSet<FomsClientFinancialStatus>(stale, ReferenceEqualityComparer.Instance);
                            _db.FomsClientFinancialStatuses.RemoveRange(stale);
                            records.RemoveAll(staleSet.Contains);
                            hasChanges = true;
                            _logger.LogInformation("FOMS AR reconcile removed {Count} STARS financial status row(s) absent from the FOMS snapshot.", stale.Count);
                        }
                    }

                    if (hasChanges)
                    {
                        await _db.SaveChangesAsync();
                    }
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to fetch live accounts-receivable from FOMS; using local cached records.");
        }
        finally
        {
            _cache?.Set(FomsArSyncCooldownKey, true, syncSucceeded ? FomsSyncCooldown : FomsSyncFailureCooldown);
        }
    }

    /// <summary>
    /// Aggregated client balances and invoice metrics for the STARS dashboard (FR-038).
    /// Supports role-based scoping (Coordinators see managed accounts, Managers/API see company-wide).
    /// </summary>
    public async Task<ApiResponseDTO<FomsDashboardFinancialSummaryDTO>> GetDashboardFinancialSummaryAsync(
        Guid? requestingUserId = null, UserRole? role = null, bool includeTestData = false)
    {
        var shouldSyncFoms = IsConfigured && (_cache == null || !_cache.TryGetValue(FomsArSyncCooldownKey, out _));
        var records = shouldSyncFoms
            ? await _db.FomsClientFinancialStatuses.ToListAsync()
            : await _db.FomsClientFinancialStatuses.AsNoTracking().ToListAsync();

        if (shouldSyncFoms)
        {
            await SyncLiveAccountsReceivableAsync(records);

            // Defect #98: delete leftover test rows once per sync window. Totals already exclude them, so a failure
            // here only logs and never breaks the dashboard.
            try
            {
                var purge = await PurgeTestFomsRecordsAsync();
                if (purge.ArRows > 0)
                {
                    var stillTracked = records.Where(r => _db.Entry(r).State != EntityState.Detached).ToList();
                    records.Clear();
                    records.AddRange(stillTracked);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "FOMS test-data cleanup failed; test rows stay hidden from totals.");
            }
        }

        if (!includeTestData)
            records = records.Where(r => !IsTestMockFomsRecord(r.ClientAccountId, r.ClientName, r.InvoiceNumber)).ToList();

        // Defect #98: once FOMS AR rows exist they are the single source of totals (they already mirror FOMS TOTAL AR).
        // Adding TaskFomsInvoiceDetails / TaskFomsCollectionDetails / FOMS-titled tasks on top double-counted
        // (₱9.57M vs FOMS ₱1.23M). The task tables are only a fallback when STARS holds no FOMS AR rows yet;
        // Coordinators still need them to work out which clients they manage.
        var useLiveRecordsOnly = records.Count > 0;
        var needTaskTables = !useLiveRecordsOnly || (role == UserRole.Coordinator && requestingUserId.HasValue);

        var taskInvoices = needTaskTables
            ? await _db.TaskFomsInvoiceDetails.AsNoTracking().ToListAsync()
            : new List<TaskFomsInvoiceDetail>();
        var overdueCollections = needTaskTables
            ? await _db.TaskFomsCollectionDetails.AsNoTracking().ToListAsync()
            : new List<TaskFomsCollectionDetail>();
        var generalFomsTasks = needTaskTables
            ? await _db.Tasks
                .AsNoTracking()
                .Where(t => t.Title.Contains("Endorsement") || t.Title.Contains("Collection") || t.Title.Contains("[FOMS"))
                .Select(t => new FomsTitledTaskRow(t.Id, t.TaskNumber, t.Title, t.Description, t.Status, t.Deadline))
                .ToListAsync()
            : new List<FomsTitledTaskRow>();

        if (!includeTestData)
        {
            taskInvoices = taskInvoices.Where(ti => !IsTestMockFomsRecord(null, ti.ClientName, ti.InvoiceNumber)).ToList();
            overdueCollections = overdueCollections.Where(oc => !IsTestMockFomsRecord(oc.ClientAccountId, oc.ClientName, oc.InvoiceNumber)).ToList();
            generalFomsTasks = generalFomsTasks.Where(gt => !IsTestMockFomsRecord(null, null, null, gt.Title)).ToList();
        }

        // FR-011 / FR-010: Role-Based Scoping for Coordinators
        if (role == UserRole.Coordinator && requestingUserId.HasValue)
        {
            var coordinatorId = requestingUserId.Value;

            var managedTaskIds = await _db.Tasks
                .AsNoTracking()
                .Where(t => t.CreatedById == coordinatorId || t.Assignments.Any(a => a.AssignedUserId == coordinatorId))
                .Select(t => t.Id)
                .ToListAsync();

            var managedTaskSet = new HashSet<Guid>(managedTaskIds);

            var managedClientAccountIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var managedClientNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var managedInvoiceNumbers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            var assignedClients = await _db.FomsClientAccounts
                .AsNoTracking()
                .Where(c => c.AssignedCoordinatorId == coordinatorId)
                .Select(c => new { c.ClientAccountId, c.ClientName })
                .ToListAsync();
            foreach (var ac in assignedClients)
            {
                if (!string.IsNullOrWhiteSpace(ac.ClientAccountId)) managedClientAccountIds.Add(ac.ClientAccountId.Trim());
                if (!string.IsNullOrWhiteSpace(ac.ClientName)) managedClientNames.Add(ac.ClientName.Trim());
            }

            var managedInvoices = taskInvoices.Where(ti => managedTaskSet.Contains(ti.TaskId)).ToList();
            foreach (var inv in managedInvoices)
            {
                if (!string.IsNullOrWhiteSpace(inv.ClientName)) managedClientNames.Add(inv.ClientName.Trim());
                if (!string.IsNullOrWhiteSpace(inv.InvoiceNumber)) managedInvoiceNumbers.Add(inv.InvoiceNumber.Trim());
            }

            var managedCollections = overdueCollections.Where(oc => managedTaskSet.Contains(oc.TaskId)).ToList();
            foreach (var col in managedCollections)
            {
                if (!string.IsNullOrWhiteSpace(col.ClientAccountId)) managedClientAccountIds.Add(col.ClientAccountId.Trim());
                if (!string.IsNullOrWhiteSpace(col.ClientName)) managedClientNames.Add(col.ClientName.Trim());
                if (!string.IsNullOrWhiteSpace(col.InvoiceNumber)) managedInvoiceNumbers.Add(col.InvoiceNumber.Trim());
            }

            var managedGeneral = generalFomsTasks.Where(gt => managedTaskSet.Contains(gt.Id)).ToList();
            foreach (var gt in managedGeneral)
            {
                var titleParts = gt.Title.Split(new[] { " - " }, StringSplitOptions.RemoveEmptyEntries);
                if (titleParts.Length > 1) managedClientNames.Add(titleParts[^1].Trim());

                var desc = gt.Description ?? "";
                var invoiceMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Invoice|invoice):\s*([A-Za-z0-9-]+)");
                var invNo = invoiceMatch.Success ? invoiceMatch.Groups[1].Value.Trim() : (System.Text.RegularExpressions.Regex.Match(gt.Title, @"(?:Invoice|INV-)\s*([A-Za-z0-9-]+)").Groups[1].Value.Trim());
                if (!string.IsNullOrEmpty(invNo)) managedInvoiceNumbers.Add(invNo);
            }

            var assignedElsewhere = await _db.FomsClientAccounts
                .AsNoTracking()
                .Where(c => c.AssignedCoordinatorId != null && c.AssignedCoordinatorId != coordinatorId)
                .Select(c => new { c.ClientAccountId, c.ClientName })
                .ToListAsync();
            var assignedElsewhereAccountIds = new HashSet<string>(
                assignedElsewhere.Where(c => !string.IsNullOrWhiteSpace(c.ClientAccountId)).Select(c => c.ClientAccountId.Trim()),
                StringComparer.OrdinalIgnoreCase);
            var assignedElsewhereNames = new HashSet<string>(
                assignedElsewhere.Where(c => !string.IsNullOrWhiteSpace(c.ClientName)).Select(c => c.ClientName.Trim()),
                StringComparer.OrdinalIgnoreCase);

            bool IsManaged(string? accountId, string? clientName, string? invoiceNo)
            {
                if (!string.IsNullOrWhiteSpace(accountId) && managedClientAccountIds.Contains(accountId.Trim()))
                    return true;
                if (!string.IsNullOrWhiteSpace(clientName) && managedClientNames.Contains(clientName.Trim()))
                    return true;
                if (!string.IsNullOrWhiteSpace(invoiceNo) && managedInvoiceNumbers.Contains(invoiceNo.Trim()))
                    return true;

                // Allow Coordinators to see newly synced FOMS payment/AR records for unassigned clients
                var isAssignedElsewhere =
                    (!string.IsNullOrWhiteSpace(accountId) && assignedElsewhereAccountIds.Contains(accountId.Trim())) ||
                    (!string.IsNullOrWhiteSpace(clientName) && assignedElsewhereNames.Contains(clientName.Trim()));
                return !isAssignedElsewhere;
            }

            records = records.Where(r => IsManaged(r.ClientAccountId, r.ClientName, r.InvoiceNumber)).ToList();
            taskInvoices = taskInvoices.Where(ti => managedTaskSet.Contains(ti.TaskId) || IsManaged(null, ti.ClientName, ti.InvoiceNumber)).ToList();
            overdueCollections = overdueCollections.Where(oc => managedTaskSet.Contains(oc.TaskId) || IsManaged(oc.ClientAccountId, oc.ClientName, oc.InvoiceNumber)).ToList();
            generalFomsTasks = managedGeneral;
        }

        if (useLiveRecordsOnly)
        {
            taskInvoices = new List<TaskFomsInvoiceDetail>();
            overdueCollections = new List<TaskFomsCollectionDetail>();
            generalFomsTasks = new List<FomsTitledTaskRow>();
        }

        var clientMap = new Dictionary<string, FomsClientFinancialSummaryItemDTO>(StringComparer.OrdinalIgnoreCase);
        var clientByName = new Dictionary<string, FomsClientFinancialSummaryItemDTO>(StringComparer.OrdinalIgnoreCase);
        var clientByAccountId = new Dictionary<string, FomsClientFinancialSummaryItemDTO>(StringComparer.OrdinalIgnoreCase);
        var recordInvoiceSet = new HashSet<string>(
            records.Where(r => !string.IsNullOrWhiteSpace(r.InvoiceNumber)).Select(r => r.InvoiceNumber),
            StringComparer.OrdinalIgnoreCase);
        var trackedTaskIds = new HashSet<Guid>(
            taskInvoices.Select(ti => ti.TaskId).Concat(overdueCollections.Select(oc => oc.TaskId)));

        // Incorporate records from FomsClientFinancialStatuses
        foreach (var r in records)
        {
            var key = !string.IsNullOrWhiteSpace(r.ClientAccountId) ? r.ClientAccountId : r.ClientName;
            if (string.IsNullOrWhiteSpace(key)) continue;

            if (!clientMap.TryGetValue(key, out var item))
            {
                item = new FomsClientFinancialSummaryItemDTO
                {
                    ClientAccountId = r.ClientAccountId,
                    ClientName = r.ClientName,
                    OutstandingBalance = 0,
                    OverdueInvoicesCount = 0,
                    LatestStatus = r.CurrentStatus ?? "Current",
                    NextDueDate = r.NextDueDate
                };
                clientMap[key] = item;
                if (!string.IsNullOrWhiteSpace(r.ClientName)) clientByName.TryAdd(r.ClientName, item);
                if (!string.IsNullOrWhiteSpace(r.ClientAccountId)) clientByAccountId.TryAdd(r.ClientAccountId, item);
            }

            item.OutstandingBalance += r.OutstandingBalance;
            if (string.Equals(r.CurrentStatus, "Overdue", StringComparison.OrdinalIgnoreCase) ||
                (string.Equals(r.DueStatus, "Overdue", StringComparison.OrdinalIgnoreCase) && r.OutstandingBalance > 0))
            {
                item.OverdueInvoicesCount++;
                item.LatestStatus = "Overdue";
            }
            if (r.NextDueDate.HasValue && (!item.NextDueDate.HasValue || r.NextDueDate < item.NextDueDate))
            {
                item.NextDueDate = r.NextDueDate;
            }
        }

        // Incorporate task invoices from TaskFomsInvoiceDetails
        foreach (var inv in taskInvoices)
        {
            var key = inv.ClientName;
            if (string.IsNullOrWhiteSpace(key)) continue;

            var isOverdue = inv.DueDate.HasValue && inv.DueDate.Value < DateTime.UtcNow && inv.EndorsementStatus != "Completed";
            var balance = inv.EndorsementStatus == "Completed" ? 0m : inv.InvoiceAmount;

            if (!clientByName.TryGetValue(inv.ClientName, out var item) && !clientMap.TryGetValue(key, out item))
            {
                item = new FomsClientFinancialSummaryItemDTO
                {
                    ClientAccountId = $"CLI-{inv.InvoiceNumber}",
                    ClientName = inv.ClientName,
                    OutstandingBalance = 0,
                    OverdueInvoicesCount = 0,
                    LatestStatus = isOverdue ? "Overdue" : "Pending",
                    NextDueDate = inv.DueDate
                };
                clientMap[key] = item;
                clientByName.TryAdd(inv.ClientName, item);
            }

            if (!recordInvoiceSet.Contains(inv.InvoiceNumber))
            {
                item.OutstandingBalance += balance;
                if (isOverdue)
                {
                    item.OverdueInvoicesCount++;
                    item.LatestStatus = "Overdue";
                }
            }
        }

        // Incorporate overdue collections from TaskFomsCollectionDetails
        foreach (var col in overdueCollections)
        {
            var key = !string.IsNullOrWhiteSpace(col.ClientAccountId) ? col.ClientAccountId : col.ClientName;
            if (string.IsNullOrWhiteSpace(key)) continue;

            FomsClientFinancialSummaryItemDTO? item = null;
            if (!string.IsNullOrWhiteSpace(col.ClientAccountId))
                clientByAccountId.TryGetValue(col.ClientAccountId, out item);
            if (item == null && !string.IsNullOrWhiteSpace(col.ClientName))
                clientByName.TryGetValue(col.ClientName, out item);
            if (item == null)
                clientMap.TryGetValue(key, out item);

            if (item == null)
            {
                item = new FomsClientFinancialSummaryItemDTO
                {
                    ClientAccountId = col.ClientAccountId,
                    ClientName = col.ClientName,
                    OutstandingBalance = 0,
                    OverdueInvoicesCount = 0,
                    LatestStatus = "Overdue",
                    NextDueDate = col.DueDate
                };
                clientMap[key] = item;
                if (!string.IsNullOrWhiteSpace(col.ClientName)) clientByName.TryAdd(col.ClientName, item);
                if (!string.IsNullOrWhiteSpace(col.ClientAccountId)) clientByAccountId.TryAdd(col.ClientAccountId, item);
            }

            if (!recordInvoiceSet.Contains(col.InvoiceNumber))
            {
                item.OutstandingBalance += col.AmountDue;
                item.OverdueInvoicesCount++;
                item.LatestStatus = "Overdue";
            }
        }

        // Incorporate general tasks matching Endorsement or Collection Follow-up
        foreach (var gt in generalFomsTasks)
        {
            if (trackedTaskIds.Contains(gt.Id))
                continue;

            var desc = gt.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Invoice|invoice):\s*([A-Za-z0-9-]+)");
            var invoiceNo = invoiceMatch.Success ? invoiceMatch.Groups[1].Value.Trim() : (System.Text.RegularExpressions.Regex.Match(gt.Title, @"(?:Invoice|INV-)\s*([A-Za-z0-9-]+)").Groups[1].Value.Trim());
            if (string.IsNullOrEmpty(invoiceNo)) invoiceNo = $"INV-{gt.TaskNumber}";

            var titleParts = gt.Title.Split(new[] { " - " }, StringSplitOptions.RemoveEmptyEntries);
            var clientName = titleParts.Length > 1 ? titleParts[^1].Trim() : "Client Enterprise";

            var amtMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Amount\s*Due|Amount):\s*(?:PHP|₱)?\s*([0-9,]+(?:\.[0-9]+)?)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var amount = amtMatch.Success && decimal.TryParse(amtMatch.Groups[1].Value.Replace(",", ""), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var parsedAmt)
                ? parsedAmt
                : 0m;

            var isCompleted = gt.Status == Models.Enums.TaskStatus.Completed;
            var isOverdue = !isCompleted && gt.Deadline < DateTime.UtcNow;

            if (!clientByName.TryGetValue(clientName, out var item) && !clientMap.TryGetValue(clientName, out item))
            {
                item = new FomsClientFinancialSummaryItemDTO
                {
                    ClientAccountId = $"CLI-{invoiceNo}",
                    ClientName = clientName,
                    OutstandingBalance = 0,
                    OverdueInvoicesCount = 0,
                    LatestStatus = isCompleted ? "Paid" : (isOverdue ? "Overdue" : "Pending"),
                    NextDueDate = gt.Deadline
                };
                clientMap[clientName] = item;
                clientByName.TryAdd(clientName, item);
            }

            if (!isCompleted)
            {
                item.OutstandingBalance += amount;
                if (isOverdue)
                {
                    item.OverdueInvoicesCount++;
                    item.LatestStatus = "Overdue";
                }
            }
        }

        var topClients = clientMap.Values
            .OrderByDescending(c => c.OutstandingBalance)
            .ToList();

        var totalOutstanding = 0m;
        var totalOverdue = 0m;
        var overdueCount = 0;
        var paidCount = 0;
        var dueSoonCount = 0;
        var disputedCount = 0;
        var pendingCount = 0;

        foreach (var r in records)
        {
            totalOutstanding += r.OutstandingBalance;
            var cur = r.CurrentStatus ?? string.Empty;
            var pay = r.PaymentStatus ?? string.Empty;
            var due = r.DueStatus ?? string.Empty;

            if (string.Equals(cur, "Paid", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(pay, "Paid", StringComparison.OrdinalIgnoreCase))
            {
                paidCount++;
            }
            else if (string.Equals(cur, "Disputed", StringComparison.OrdinalIgnoreCase))
            {
                disputedCount++;
            }
            else if (string.Equals(cur, "Overdue", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(due, "Overdue", StringComparison.OrdinalIgnoreCase))
            {
                totalOverdue += r.OutstandingBalance;
                overdueCount++;
            }
            else if (string.Equals(due, "DueSoon", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(due, "Due Soon", StringComparison.OrdinalIgnoreCase))
            {
                dueSoonCount++;
                pendingCount++;
            }
            else if (string.Equals(cur, "Sent", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(cur, "Approved", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(cur, "Open", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(cur, "Pending", StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(cur, "Unpaid", StringComparison.OrdinalIgnoreCase))
            {
                pendingCount++;
            }
        }

        // Add task invoices not in records
        foreach (var inv in taskInvoices)
        {
            if (recordInvoiceSet.Contains(inv.InvoiceNumber))
                continue;

            var isOverdue = inv.DueDate.HasValue && inv.DueDate.Value < DateTime.UtcNow && inv.EndorsementStatus != "Completed";
            var balance = inv.EndorsementStatus == "Completed" ? 0m : inv.InvoiceAmount;

            totalOutstanding += balance;
            if (isOverdue)
            {
                totalOverdue += balance;
                overdueCount++;
            }
            else if (inv.EndorsementStatus == "Completed")
            {
                paidCount++;
            }
            else
            {
                pendingCount++;
            }
        }

        // Add overdue collections not in records
        foreach (var col in overdueCollections)
        {
            if (recordInvoiceSet.Contains(col.InvoiceNumber))
                continue;

            totalOutstanding += col.AmountDue;
            totalOverdue += col.AmountDue;
            overdueCount++;
        }

        // Add general tasks not in records or taskInvoices/overdueCollections
        foreach (var gt in generalFomsTasks)
        {
            if (trackedTaskIds.Contains(gt.Id))
                continue;

            var desc = gt.Description ?? "";
            var amtMatch = System.Text.RegularExpressions.Regex.Match(desc, @"(?:Amount\s*Due|Amount):\s*(?:PHP|₱)?\s*([0-9,]+(?:\.[0-9]+)?)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            var amount = amtMatch.Success && decimal.TryParse(amtMatch.Groups[1].Value.Replace(",", ""), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out var parsedAmt)
                ? parsedAmt
                : 0m;

            var isCompleted = gt.Status == Models.Enums.TaskStatus.Completed;
            var isOverdue = !isCompleted && gt.Deadline < DateTime.UtcNow;

            if (isCompleted)
            {
                paidCount++;
            }
            else
            {
                totalOutstanding += amount;
                if (isOverdue)
                {
                    totalOverdue += amount;
                    overdueCount++;
                }
                else
                {
                    pendingCount++;
                }
            }
        }

        var recentInvoices = records
            .OrderByDescending(r => r.LastUpdatedFromFoms)
            .Take(100)
            .Select(r => new FomsRecentInvoiceItemDTO
            {
                InvoiceNumber = r.InvoiceNumber,
                ClientAccountId = r.ClientAccountId,
                ClientName = r.ClientName,
                InvoiceStatus = r.CurrentStatus,
                PaymentStatus = string.IsNullOrWhiteSpace(r.PaymentStatus)
                    ? (string.Equals(r.CurrentStatus, "Paid", StringComparison.OrdinalIgnoreCase) ? "Paid" : "Unpaid")
                    : r.PaymentStatus,
                DueStatus = r.DueStatus ?? string.Empty,
                AgingBucket = r.AgingBucket ?? string.Empty,
                OutstandingBalance = r.OutstandingBalance,
                TotalAmount = r.TotalAmount,
                DueDate = r.NextDueDate,
                Timestamp = r.LastUpdatedFromFoms
            })
            .ToList();

        var totalInvoices = Math.Max(records.Count, overdueCount + paidCount + pendingCount + disputedCount);

        var summary = new FomsDashboardFinancialSummaryDTO
        {
            TotalOutstandingBalance = totalOutstanding,
            TotalOverdueBalance = totalOverdue,
            TotalInvoicesTracked = totalInvoices,
            OverdueInvoicesCount = overdueCount,
            PaidInvoicesCount = paidCount,
            PendingInvoicesCount = pendingCount,
            DisputedInvoicesCount = disputedCount,
            DueSoonInvoicesCount = dueSoonCount,
            TopOutstandingClients = topClients,
            RecentInvoices = recentInvoices,
            LastUpdatedAt = DateTime.UtcNow
        };

        return ApiResponseDTO<FomsDashboardFinancialSummaryDTO>.Success(summary);
    }

    /// <summary>
    /// Paged list of individual FOMS invoice payment records (Integration 2) for the STARS Payments table.
    /// Coordinators see synced FOMS payments except for clients explicitly assigned to a different Coordinator
    /// (legacy data), matching the dashboard summary.
    /// </summary>
    public async Task<ApiResponseDTO<FomsPaymentListResultDTO>> GetPaymentsAsync(
        Guid? requestingUserId, UserRole? role, int page, int pageSize, string? status, string? search, bool includeTestData = false)
    {
        page = Math.Max(1, page);
        pageSize = Math.Clamp(pageSize, 1, 100);

        // Defect #98: same cooldown-guarded live pull as the dashboard, so a cold cache never serves stale payments.
        if (IsConfigured && (_cache == null || !_cache.TryGetValue(FomsArSyncCooldownKey, out _)))
        {
            var trackedRecords = await _db.FomsClientFinancialStatuses.ToListAsync();
            await SyncLiveAccountsReceivableAsync(trackedRecords);
        }

        var query = _db.FomsClientFinancialStatuses.AsNoTracking().AsQueryable();

        if (!includeTestData)
        {
            query = ExcludeTestFinancialStatuses(query);
        }

        if (role == UserRole.Coordinator && requestingUserId.HasValue)
        {
            var assignedElsewhere = await _db.FomsClientAccounts.AsNoTracking()
                .Where(c => c.AssignedCoordinatorId != null && c.AssignedCoordinatorId != requestingUserId.Value)
                .Select(c => c.ClientAccountId.ToUpper())
                .ToListAsync();
            if (assignedElsewhere.Count > 0)
                query = query.Where(r => !assignedElsewhere.Contains(r.ClientAccountId.ToUpper()));
        }

        if (!string.IsNullOrWhiteSpace(status))
        {
            var st = status.Trim().ToLower();
            query = st switch
            {
                "paid" => query.Where(r => (r.PaymentStatus != null && r.PaymentStatus.ToLower() == "paid") || r.CurrentStatus.ToLower() == "paid"),
                "overdue" => query.Where(r => r.CurrentStatus.ToLower() == "overdue" || (r.DueStatus != null && r.DueStatus.ToLower() == "overdue")),
                _ => query.Where(r => (r.PaymentStatus != null && r.PaymentStatus.ToLower() == st) || r.CurrentStatus.ToLower() == st)
            };
        }

        if (!string.IsNullOrWhiteSpace(search))
        {
            var term = search.Trim().ToLower();
            query = query.Where(r => r.InvoiceNumber.ToLower().Contains(term) ||
                                     r.ClientName.ToLower().Contains(term) ||
                                     r.ClientAccountId.ToLower().Contains(term));
        }

        var total = await query.CountAsync();
        var items = await query
            .OrderByDescending(r => r.LastUpdatedFromFoms)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .Select(r => new FomsPaymentListItemDTO
            {
                InvoiceNumber = r.InvoiceNumber,
                ClientAccountId = r.ClientAccountId,
                ClientName = r.ClientName,
                TotalAmount = r.TotalAmount,
                AmountPaid = r.AmountPaid,
                OutstandingBalance = r.OutstandingBalance,
                PaymentStatus = r.PaymentStatus ?? r.CurrentStatus,
                DueStatus = r.DueStatus ?? string.Empty,
                CurrentStatus = r.CurrentStatus,
                DueDate = r.NextDueDate,
                LastPaymentDate = r.LastPaymentDate,
                LastUpdatedAt = r.LastUpdatedFromFoms
            })
            .ToListAsync();

        return ApiResponseDTO<FomsPaymentListResultDTO>.Success(new FomsPaymentListResultDTO
        {
            Items = items,
            Total = total,
            Page = page,
            PageSize = pageSize
        });
    }

    public async Task<ApiResponseDTO<TaskFomsInvoiceDetail>> GetEndorsementDetailAsync(Guid taskId)
    {
        var detail = await _db.TaskFomsInvoiceDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        if (detail == null)
            return ApiResponseDTO<TaskFomsInvoiceDetail>.Failure("Endorsement details not found");

        return ApiResponseDTO<TaskFomsInvoiceDetail>.Success(detail);
    }

    public async Task<ApiResponseDTO<TaskFomsInvoiceDetail>> SubmitSignedEndorsementAsync(
        Guid taskId, SubmitSignedEndorsementDTO dto, Guid userId)
    {
        var detail = await _db.TaskFomsInvoiceDetails.FirstOrDefaultAsync(d => d.TaskId == taskId);

        if (detail == null)
        {
            var task = await _db.Tasks.FindAsync(taskId);
            var title = task?.Title ?? "";
            var desc = task?.Description ?? "";
            var invoiceMatch = System.Text.RegularExpressions.Regex.Match($"{title} {desc}", @"(?:Invoice|invoice)[:\s]+([A-Za-z0-9-]+)");
            if (invoiceMatch.Success)
            {
                var invNo = invoiceMatch.Groups[1].Value.Trim();
                detail = await _db.TaskFomsInvoiceDetails.FirstOrDefaultAsync(d => d.InvoiceNumber == invNo);
                if (detail != null)
                {
                    detail.TaskId = taskId;
                }
                else
                {
                    detail = new TaskFomsInvoiceDetail
                    {
                        TaskId = taskId,
                        InvoiceNumber = invNo,
                        ClientName = title.Replace("[FOMS Endorsement]", "").Trim(),
                        EndorsementStatus = "PendingEndorsement",
                        CreatedAt = DateTime.UtcNow,
                        UpdatedAt = DateTime.UtcNow
                    };
                    _db.TaskFomsInvoiceDetails.Add(detail);
                }
            }
        }

        if (detail == null)
            return ApiResponseDTO<TaskFomsInvoiceDetail>.Failure("Endorsement details not found for task");

        detail.ActualReceivedDate = dto.ActualReceivedDate;
        if (!string.IsNullOrWhiteSpace(dto.SignedCopyUrl) && !IsPlaceholderBlobUrl(dto.SignedCopyUrl))
            detail.SignedReceivingCopyUrl = dto.SignedCopyUrl.Trim();
        else if (IsPlaceholderBlobUrl(detail.SignedReceivingCopyUrl))
            detail.SignedReceivingCopyUrl = null;
        if (!string.IsNullOrWhiteSpace(dto.DeliveryRemarks))
            detail.DeliveryRemarks = dto.DeliveryRemarks.Trim();

        // Defect 91: evidence is saved now; FOMS is only notified once the Coordinator approves (task Completed).
        var isApproved = await _db.Tasks.AsNoTracking()
            .AnyAsync(t => t.Id == taskId && t.Status == Models.Enums.TaskStatus.Completed);
        if (!isApproved)
            detail.EndorsementStatus = "PendingReview";
        detail.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            userId,
            AuditActionType.Update,
            "TaskFomsInvoiceDetail",
            detail.Id,
            null,
            $"Submitted signed endorsement copy for invoice {detail.InvoiceNumber}",
            "FomsIntegration");

        if (!isApproved)
            return ApiResponseDTO<TaskFomsInvoiceDetail>.Success(detail,
                "Signed endorsement copy saved. Awaiting Coordinator approval before forwarding to FOMS.");

        // Already-approved task (evidence update / resend): forward to FOMS immediately.
        try
        {
            await SendInvoiceEndorsementCompletionAsync(taskId, userId, dto);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to send endorsement completion callback to FOMS for task {TaskId}", taskId);
        }

        return ApiResponseDTO<TaskFomsInvoiceDetail>.Success(detail, "Signed endorsement recorded and forwarded to FOMS.");
    }

    public async Task<ApiResponseDTO<bool>> ProvisionUserAsync(
        string employeeId,
        string username,
        string? fullName,
        string? email,
        string? password,
        string? role,
        string? phone,
        decimal? salaryRate = null,
        DateTime? dateHired = null,
        string? status = "Active")
    {
        if (!IsConfigured)
        {
            _logger.LogWarning("FOMS integration is not configured, skipping user dispatch for {EmployeeId}", employeeId);
            return ApiResponseDTO<bool>.Failure("FOMS integration is not configured");
        }

        var payload = new
        {
            employeeId,
            username = string.IsNullOrWhiteSpace(username) ? employeeId : username,
            fullName,
            email,
            password,
            role = string.IsNullOrWhiteSpace(role) ? "Accountant" : role,
            phone,
            salaryRate,
            dateHired,
            status = string.IsNullOrWhiteSpace(status) ? "Active" : status
        };

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/provision-user")
            {
                Content = JsonContent.Create(payload)
            };
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            var responseBody = await response.Content.ReadAsStringAsync();

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("FOMS user provision failed for {EmployeeId}: {Status} {Body}", employeeId, (int)response.StatusCode, Truncate(responseBody));
                return ApiResponseDTO<bool>.Failure($"FOMS provision failed: {(int)response.StatusCode}");
            }

            _logger.LogInformation("Successfully provisioned user {EmployeeId} to FOMS", employeeId);
            return ApiResponseDTO<bool>.Success(true, "User provisioned to FOMS successfully");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Exception while provisioning user {EmployeeId} to FOMS", employeeId);
            return ApiResponseDTO<bool>.Failure($"FOMS provision error: {ex.Message}");
        }
    }

    public async Task<ApiResponseDTO<bool>> CheckUserExistsInFomsAsync(string? email, string? employeeId = null)
    {
        if (!IsConfigured)
        {
            return ApiResponseDTO<bool>.Success(false, "FOMS integration is not configured");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(10);

            var query = new List<string>();
            if (!string.IsNullOrWhiteSpace(email)) query.Add($"email={Uri.EscapeDataString(email.Trim())}");
            if (!string.IsNullOrWhiteSpace(employeeId)) query.Add($"employeeId={Uri.EscapeDataString(employeeId.Trim())}");
            var queryString = string.Join("&", query);

            using var request = new HttpRequestMessage(
                HttpMethod.Get, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/check-user-exists?{queryString}");
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("FOMS check-user-exists returned {Status}", (int)response.StatusCode);
                return ApiResponseDTO<bool>.Success(false, "FOMS check skipped");
            }

            var json = await response.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
            if (json.TryGetProperty("exists", out var existsProp) && existsProp.GetBoolean())
            {
                var matched = json.TryGetProperty("matchedBy", out var m) ? m.GetString() : "email";
                return ApiResponseDTO<bool>.Success(true, $"Account already exists in FOMS (matched by {matched}).");
            }

            return ApiResponseDTO<bool>.Success(false, "Available");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to query FOMS for user uniqueness check");
            return ApiResponseDTO<bool>.Success(false, $"FOMS check error: {ex.Message}");
        }
    }

    public async Task<ApiResponseDTO<bool>> SyncPasswordAsync(string employeeId, string newPassword)
    {
        if (!IsConfigured)
        {
            _logger.LogWarning("FOMS integration is not configured, skipping password sync for {EmployeeId}", employeeId);
            return ApiResponseDTO<bool>.Failure("FOMS integration is not configured");
        }

        var payload = new
        {
            employeeId = employeeId.Trim(),
            newPassword
        };

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/sync-password")
            {
                Content = JsonContent.Create(payload)
            };
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            var responseBody = await response.Content.ReadAsStringAsync();

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("FOMS password sync failed for {EmployeeId}: {Status} {Body}", employeeId, (int)response.StatusCode, Truncate(responseBody));
                return ApiResponseDTO<bool>.Failure($"FOMS password sync failed: {(int)response.StatusCode}");
            }

            _logger.LogInformation("Successfully synchronized password to FOMS for employee {EmployeeId}", employeeId);
            return ApiResponseDTO<bool>.Success(true, "Password synchronized to FOMS successfully");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Exception while synchronizing password for {EmployeeId} to FOMS", employeeId);
            return ApiResponseDTO<bool>.Failure($"FOMS password sync error: {ex.Message}");
        }
    }

    // ─── Integration 4: Client Account Sync Implementation ──────────────────────

    /// <summary>
    /// Integration 4 (FOMS → STARS): Processes real-time client account synchronization webhook.
    /// Idempotent upsert matching on ClientAccountId. Resolves AccountHandler and dispatches alerts for unmatched handlers or invalid payloads.
    /// </summary>
    public async Task<ApiResponseDTO<FomsClientAccountResponseDTO>> ProcessClientSyncWebhookAsync(FomsClientSyncDTO dto)
    {
        if (dto == null || string.IsNullOrWhiteSpace(dto.ClientAccountId) || string.IsNullOrWhiteSpace(dto.ClientName))
        {
            var errorMsg = "ClientAccountId and ClientName are required.";

            // FR-046: Audit log for rejected malformed payload
            try
            {
                await _auditLogService.LogAsync(
                    null,
                    AuditActionType.Create,
                    "FomsClientAccount",
                    Guid.Empty,
                    null,
                    $"Rejected malformed client sync payload from FOMS: {errorMsg}",
                    "FomsIntegration");
            }
            catch (Exception logEx)
            {
                _logger.LogWarning(logEx, "Failed to write audit log for malformed client sync payload");
            }

            // FR-033: Dispatches in-app notification alert to the STARS Manager
            await NotifyManagersAsync(
                "Client Sync Payload Rejected",
                $"FOMS client sync rejected due to validation failure: {errorMsg}");

            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure(errorMsg);
        }

        var cleanAccountId = NormalizeClientAccountId(dto.ClientAccountId);
        var client = await _db.FomsClientAccounts
            .Include(c => c.AssignedCoordinator)
            .Include(c => c.AccountHandlerUser)
            .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == cleanAccountId);

        bool isNew = (client == null);

        // Account Handler matching against STARS employee registry
        Guid? matchedUserId = null;
        string? empNo = string.IsNullOrWhiteSpace(dto.AccountHandler) ? null : dto.AccountHandler.Trim();

        if (!string.IsNullOrWhiteSpace(empNo))
        {
            var matchedHandlerId = await _db.Users
                .AsNoTracking()
                .Where(u => u.EmployeeNumber.ToLower() == empNo.ToLower())
                .Select(u => (Guid?)u.Id)
                .FirstOrDefaultAsync();
            if (matchedHandlerId.HasValue)
            {
                matchedUserId = matchedHandlerId.Value;
            }
            else
            {
                matchedUserId = null;
                _logger.LogWarning("Account handler employee number {EmpNo} not found in STARS for client {ClientAccountId}", empNo, cleanAccountId);

                // FR-033: Dispatches in-app notification alert to STARS Manager
                await NotifyManagersAsync(
                    "Unmatched FOMS Account Handler",
                    $"Client account '{cleanAccountId}' ({dto.ClientName.Trim()}) was synchronized with Account Handler '{empNo}', but no matching employee was found in STARS.");
            }
        }

        var now = DateTime.UtcNow;
        var syncTimestamp = ToUtc(dto.LastUpdatedTimestamp) ?? now;
        var status = !string.IsNullOrWhiteSpace(dto.Status) ? dto.Status.Trim() : "Active";

        if (isNew)
        {
            client = new FomsClientAccount
            {
                Id = Guid.NewGuid(),
                ClientAccountId = cleanAccountId,
                ClientName = dto.ClientName.Trim(),
                ContactPerson = dto.ContactPerson?.Trim(),
                ContactNumber = dto.ContactNumber?.Trim(),
                Email = dto.Email?.Trim(),
                Address = dto.Address?.Trim(),
                TinId = dto.TinId?.Trim(),
                AccountHandlerEmployeeNumber = empNo,
                AccountHandlerUserId = matchedUserId,
                Status = status,
                AssignedCoordinatorId = null, // Newly synchronized client accounts appear in STARS as unassigned
                LastSyncedAt = syncTimestamp,
                CreatedAt = now,
                UpdatedAt = now
            };
            _db.FomsClientAccounts.Add(client);
        }
        else
        {
            ApplyClientSyncUpdate(client, dto, empNo, matchedUserId, status, syncTimestamp, now);
        }

        try
        {
            await _db.SaveChangesAsync();
        }
        catch (DbUpdateException ex) when (isNew)
        {
            // Concurrent first sync of the same client: the unique index rejected the insert.
            // Re-read the winning row and apply this payload as an idempotent update.
            _logger.LogWarning(ex, "Concurrent insert for client {ClientAccountId}; retrying as update", cleanAccountId);
            _db.Entry(client!).State = EntityState.Detached;
            client = await _db.FomsClientAccounts
                .Include(c => c.AssignedCoordinator)
                .Include(c => c.AccountHandlerUser)
                .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == cleanAccountId);
            if (client == null) throw;
            isNew = false;
            ApplyClientSyncUpdate(client, dto, empNo, matchedUserId, status, syncTimestamp, now);
            await _db.SaveChangesAsync();
        }

        // Defect #92: the next client list load must re-pull FOMS instead of waiting out a stale cooldown.
        _cache?.Remove(FomsClientsSyncCooldownKey);

        // FR-046: Audit log record
        try
        {
            await _auditLogService.LogAsync(
                null,
                isNew ? AuditActionType.Create : AuditActionType.Update,
                "FomsClientAccount",
                client.Id,
                null,
                $"{(isNew ? "Created" : "Updated")} client account {client.ClientAccountId} ({client.ClientName}) via FOMS sync.",
                "FomsIntegration");
        }
        catch (Exception logEx)
        {
            _logger.LogWarning(logEx, "Failed to write audit log for client sync {ClientAccountId}", client.ClientAccountId);
        }

        var responseDto = await MapClientAccountResponseAsync(client);
        return ApiResponseDTO<FomsClientAccountResponseDTO>.Success(responseDto, $"Client account {client.ClientAccountId} synchronized successfully.");
    }

    /// <summary>Canonical form of a client account id (trimmed, upper-case) so case variants map to one row.</summary>
    private static string NormalizeClientAccountId(string id) => id.Trim().ToUpperInvariant();

    /// <summary>
    /// Defect #100: after a full FOMS client list, drops every STARS client row FOMS does not return (superseded ids,
    /// legacy E2E / test rows, seeded rows) plus case-duplicates, so STARS Total / Active / Inactive match FOMS 1:1
    /// (QA Dec 21: 169 = 166 Active + 3 Inactive). FOMS now sends its Inactive / archived clients as Inactive, so an
    /// absent id really is not a FOMS client. <paramref name="kept"/> maps each normalized id to the row that stays.
    /// </summary>
    private int RemoveStaleClientAccounts(
        List<FomsClientAccount> existing, IReadOnlyDictionary<string, FomsClientAccount> kept, HashSet<string> authoritativeIds)
    {
        var stale = existing.Where(c =>
        {
            if (string.IsNullOrWhiteSpace(c.ClientAccountId)) return true;
            var key = NormalizeClientAccountId(c.ClientAccountId);
            if (!authoritativeIds.Contains(key)) return true;
            return kept.TryGetValue(key, out var keeper) && !ReferenceEquals(keeper, c);
        }).ToList();

        if (stale.Count > 0)
            _db.FomsClientAccounts.RemoveRange(stale);
        return stale.Count;
    }

    /// <summary>Applies a FOMS sync payload to an existing client; blank optional fields never erase stored values.</summary>
    private void ApplyClientSyncUpdate(FomsClientAccount client, FomsClientSyncDTO dto, string? empNo, Guid? matchedUserId,
        string status, DateTime syncTimestamp, DateTime now)
    {
        var newName = dto.ClientName.Trim();
        if (!string.Equals(client.ClientName, newName, StringComparison.OrdinalIgnoreCase))
            _logger.LogWarning("FOMS sync changed name of client {ClientAccountId} from '{Old}' to '{New}'", client.ClientAccountId, client.ClientName, newName);
        client.ClientName = newName;
        if (!string.IsNullOrWhiteSpace(dto.ContactPerson)) client.ContactPerson = dto.ContactPerson.Trim();
        if (!string.IsNullOrWhiteSpace(dto.ContactNumber)) client.ContactNumber = dto.ContactNumber.Trim();
        if (!string.IsNullOrWhiteSpace(dto.Email)) client.Email = dto.Email.Trim();
        if (!string.IsNullOrWhiteSpace(dto.Address)) client.Address = dto.Address.Trim();
        if (!string.IsNullOrWhiteSpace(dto.TinId)) client.TinId = dto.TinId.Trim();
        if (empNo != null)
        {
            client.AccountHandlerEmployeeNumber = empNo;
            client.AccountHandlerUserId = matchedUserId;
        }
        client.Status = status;
        // Preserves existing AssignedCoordinatorId
        client.LastSyncedAt = syncTimestamp;
        client.UpdatedAt = now;
    }

    /// <summary>
    /// Integration 4 (FOMS → STARS): Processes bulk client account synchronization webhook (full load).
    /// </summary>
    public async Task<ApiResponseDTO<int>> ProcessClientBatchSyncWebhookAsync(FomsClientBatchSyncDTO dto)
    {
        if (dto?.Clients == null || dto.Clients.Count == 0)
            return ApiResponseDTO<int>.Failure("No client records provided in batch.");

        var validClients = dto.Clients
            .Where(c => c != null && !string.IsNullOrWhiteSpace(c.ClientAccountId) && !string.IsNullOrWhiteSpace(c.ClientName))
            .ToList();

        if (validClients.Count == 0)
            return ApiResponseDTO<int>.Success(0, "Batch synchronization completed. 0 of 0 client accounts synchronized.");

        var accountIds = validClients
            .Select(c => NormalizeClientAccountId(c.ClientAccountId))
            .Distinct()
            .ToList();

        // Defect #100: load every stored client so rows missing from this authoritative batch can be reconciled.
        var allExisting = await _db.FomsClientAccounts.ToListAsync();
        var existingAccounts = allExisting
            .Where(c => !string.IsNullOrWhiteSpace(c.ClientAccountId))
            .GroupBy(c => NormalizeClientAccountId(c.ClientAccountId), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var empNumbers = validClients
            .Where(c => !string.IsNullOrWhiteSpace(c.AccountHandler))
            .Select(c => c.AccountHandler!.Trim().ToLower())
            .Distinct()
            .ToList();

        var handlerUsers = empNumbers.Count > 0
            ? await _db.Users
                .AsNoTracking()
                .Where(u => empNumbers.Contains(u.EmployeeNumber.ToLower()))
                .Select(u => new { u.Id, EmpNo = u.EmployeeNumber.ToLower() })
                .ToDictionaryAsync(u => u.EmpNo, u => u.Id)
            : new Dictionary<string, Guid>();

        var now = DateTime.UtcNow;
        int syncedCount = 0;

        foreach (var clientDto in validClients)
        {
            var cleanAccountId = NormalizeClientAccountId(clientDto.ClientAccountId);
            var empNo = string.IsNullOrWhiteSpace(clientDto.AccountHandler) ? null : clientDto.AccountHandler.Trim();
            Guid? matchedUserId = empNo != null && handlerUsers.TryGetValue(empNo.ToLower(), out var uid) ? uid : null;
            var syncTimestamp = ToUtc(clientDto.LastUpdatedTimestamp) ?? now;
            var status = !string.IsNullOrWhiteSpace(clientDto.Status) ? clientDto.Status.Trim() : "Active";

            if (!existingAccounts.TryGetValue(cleanAccountId, out var client))
            {
                client = new FomsClientAccount
                {
                    Id = Guid.NewGuid(),
                    ClientAccountId = cleanAccountId,
                    ClientName = clientDto.ClientName.Trim(),
                    ContactPerson = clientDto.ContactPerson?.Trim(),
                    ContactNumber = clientDto.ContactNumber?.Trim(),
                    Email = clientDto.Email?.Trim(),
                    Address = clientDto.Address?.Trim(),
                    TinId = clientDto.TinId?.Trim(),
                    AccountHandlerEmployeeNumber = empNo,
                    AccountHandlerUserId = matchedUserId,
                    Status = status,
                    AssignedCoordinatorId = null,
                    LastSyncedAt = syncTimestamp,
                    CreatedAt = now,
                    UpdatedAt = now
                };
                _db.FomsClientAccounts.Add(client);
                existingAccounts[cleanAccountId] = client;
            }
            else
            {
                ApplyClientSyncUpdate(client, clientDto, empNo, matchedUserId, status, syncTimestamp, now);
            }

            syncedCount++;
        }

        // A batch with malformed rows is not provably complete: upsert it, but never delete on its basis.
        var removedStale = validClients.Count == dto.Clients.Count
            ? RemoveStaleClientAccounts(allExisting, existingAccounts, new HashSet<string>(accountIds, StringComparer.OrdinalIgnoreCase))
            : 0;

        await _db.SaveChangesAsync();
        _cache?.Remove(FomsClientsSyncCooldownKey);
        if (removedStale > 0)
            _logger.LogInformation("FOMS batch client sync removed {Count} stale client account(s) absent from FOMS.", removedStale);

        try
        {
            await _auditLogService.LogAsync(
                null,
                AuditActionType.Update,
                "FomsClientAccount",
                Guid.Empty,
                null,
                $"Batch synchronized {syncedCount} of {dto.Clients.Count} client accounts via FOMS sync.",
                "FomsIntegration");
        }
        catch (Exception logEx)
        {
            _logger.LogWarning(logEx, "Failed to write summary audit log for batch client sync");
        }

        return ApiResponseDTO<int>.Success(syncedCount, $"Batch synchronization completed. {syncedCount} of {dto.Clients.Count} client accounts synchronized.");
    }

    /// <summary>
    /// Integration 4 (STARS Internal): Manager assigns a Coordinator to manage a synchronized client account (FR-011).
    /// </summary>
    public async Task<ApiResponseDTO<FomsClientAccountResponseDTO>> AssignClientCoordinatorAsync(string clientAccountId, Guid coordinatorId, Guid managerUserId)
    {
        if (string.IsNullOrWhiteSpace(clientAccountId))
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure("ClientAccountId is required.");

        var client = await _db.FomsClientAccounts
            .Include(c => c.AssignedCoordinator)
            .Include(c => c.AccountHandlerUser)
            .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == clientAccountId.Trim().ToUpper());

        if (client == null)
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure($"Client account '{clientAccountId}' not found.");

        // No silent fallback: the id must belong to an existing, active Coordinator.
        var coordinator = await _db.Users.FindAsync(coordinatorId);
        if (coordinator == null)
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure("Coordinator not found.");
        if (coordinator.Role != UserRole.Coordinator)
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure("Selected user is not a Coordinator.");
        if (!coordinator.IsActive || coordinator.IsDeactivated)
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure("Selected Coordinator is not active.");

        coordinatorId = coordinator.Id;
        client.AssignedCoordinatorId = coordinatorId;
        client.AssignedCoordinator = coordinator;
        client.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        // FR-046: Audit log
        try
        {
            var coordName = (!string.IsNullOrWhiteSpace(coordinator.FirstName) || !string.IsNullOrWhiteSpace(coordinator.LastName))
                ? $"{coordinator.FirstName} {coordinator.LastName}".Trim()
                : coordinator.Username;

            await _auditLogService.LogAsync(
                managerUserId,
                AuditActionType.Update,
                "FomsClientAccount",
                client.Id,
                null,
                $"Assigned coordinator {coordName} ({coordinator.EmployeeNumber}) to client {client.ClientAccountId}.",
                "FomsIntegration");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write audit log for coordinator assignment on {ClientAccountId}", client.ClientAccountId);
        }

        // FR-033: In-app notification to the assigned Coordinator
        try
        {
            await _notificationService.SendNotificationAsync(
                coordinatorId,
                NotificationType.TaskAssigned,
                "Client Account Assigned",
                $"You have been assigned as managing Coordinator for client {client.ClientAccountId} ({client.ClientName}).",
                null);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to send assignment notification to coordinator {CoordinatorId}", coordinatorId);
        }

        var responseDto = await MapClientAccountResponseAsync(client);
        return ApiResponseDTO<FomsClientAccountResponseDTO>.Success(responseDto, "Coordinator assigned successfully.");
    }

    /// <summary>
    /// Integration 4 (STARS Internal): Retrieves client accounts with role-based scoping (Manager sees all, Coordinator sees assigned).
    /// </summary>
    public async Task<ApiResponseDTO<List<FomsClientAccountResponseDTO>>> GetClientAccountsAsync(UserRole role, Guid? userId, bool includeTestData = false, bool forceSync = false)
    {
        var shouldSyncFoms = IsConfigured && (forceSync || _cache == null || !_cache.TryGetValue(FomsClientsSyncCooldownKey, out _));
        if (shouldSyncFoms)
        {
            var syncSucceeded = false;
            try
            {
                var httpClient = _http.CreateClient(HttpClientName);
                httpClient.Timeout = TimeSpan.FromSeconds(8);
                var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/clients?pageSize=1000";
                using var req = new HttpRequestMessage(HttpMethod.Get, endpoint);
                req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

                var res = await httpClient.SendAsync(req);
                if (res.IsSuccessStatusCode)
                {
                    syncSucceeded = true;
                    var content = await res.Content.ReadAsStringAsync();
                    using var doc = JsonDocument.Parse(content);
                    JsonElement arrayEl = default;
                    bool hasArray = false;
                    if (doc.RootElement.ValueKind == JsonValueKind.Array)
                    {
                        arrayEl = doc.RootElement;
                        hasArray = true;
                    }
                    else if (doc.RootElement.ValueKind == JsonValueKind.Object)
                    {
                        foreach (var propName in new[] { "data", "items", "records", "result", "clients" })
                        {
                            if (doc.RootElement.TryGetProperty(propName, out var inner) && inner.ValueKind == JsonValueKind.Array)
                            {
                                arrayEl = inner;
                                hasArray = true;
                                break;
                            }
                        }
                    }

                    if (hasArray)
                    {
                        var existingClients = await _db.FomsClientAccounts.ToListAsync();
                        var existingByAccountId = existingClients
                            .Where(c => !string.IsNullOrWhiteSpace(c.ClientAccountId))
                            .GroupBy(c => NormalizeClientAccountId(c.ClientAccountId), StringComparer.OrdinalIgnoreCase)
                            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

                        var usersByEmpNo = await _db.Users
                            .AsNoTracking()
                            .Where(u => !string.IsNullOrWhiteSpace(u.EmployeeNumber))
                            .Select(u => new { u.Id, u.EmployeeNumber })
                            .ToListAsync();
                        var userMap = usersByEmpNo
                            .GroupBy(u => u.EmployeeNumber.Trim(), StringComparer.OrdinalIgnoreCase)
                            .ToDictionary(g => g.Key, g => g.First().Id, StringComparer.OrdinalIgnoreCase);

                        var nowUtc = DateTime.UtcNow;
                        var hasChanges = false;
                        var seenIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                        var skippedRows = 0;

                        // Defect 92: FOMS GET /api/integration/stars/clients returns FomsClientSyncDto rows (camelCase);
                        // read values defensively so one malformed row cannot abort the whole pull.
                        static string? Str(JsonElement e, string name) =>
                            e.TryGetProperty(name, out var p) && p.ValueKind is JsonValueKind.String or JsonValueKind.Number
                                ? (p.ValueKind == JsonValueKind.String ? p.GetString() : p.GetRawText())
                                : null;

                        foreach (var el in arrayEl.EnumerateArray())
                        {
                            if (el.ValueKind != JsonValueKind.Object)
                            {
                                skippedRows++;
                                continue;
                            }

                            var rawAccId = Str(el, "clientAccountId") ?? Str(el, "clientCode") ?? Str(el, "id");
                            var rawName = Str(el, "clientName") ?? Str(el, "name");

                            if (string.IsNullOrWhiteSpace(rawAccId) || string.IsNullOrWhiteSpace(rawName))
                            {
                                skippedRows++;
                                continue;
                            }

                            var cleanId = NormalizeClientAccountId(rawAccId);
                            seenIds.Add(cleanId);
                            var contactPerson = el.TryGetProperty("contactPerson", out var pCp) && pCp.ValueKind == JsonValueKind.String ? pCp.GetString() : null;
                            var contactNumber = el.TryGetProperty("contactNumber", out var pCn) && pCn.ValueKind == JsonValueKind.String ? pCn.GetString() : null;
                            var email = el.TryGetProperty("email", out var pEm) && pEm.ValueKind == JsonValueKind.String ? pEm.GetString() : null;
                            var address = el.TryGetProperty("address", out var pAddr) && pAddr.ValueKind == JsonValueKind.String ? pAddr.GetString() : null;
                            var tinId = Str(el, "tinId") ?? Str(el, "tin") ?? Str(el, "tinNumber") ?? Str(el, "taxId");
                            var handlerEmp = el.TryGetProperty("accountHandler", out var pAh) && pAh.ValueKind == JsonValueKind.String
                                ? pAh.GetString()?.Trim()
                                : (el.TryGetProperty("accountHandlerEmployeeNumber", out var pAh2) && pAh2.ValueKind == JsonValueKind.String ? pAh2.GetString()?.Trim() : null);
                            var status = el.TryGetProperty("status", out var pSt) && pSt.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(pSt.GetString())
                                ? pSt.GetString()!.Trim()
                                : "Active";

                            DateTime? lastUpdated = null;
                            if (el.TryGetProperty("lastUpdatedTimestamp", out var pLu) && pLu.ValueKind == JsonValueKind.String && DateTime.TryParse(pLu.GetString(), out var parsedLu))
                                lastUpdated = ToUtc(parsedLu);
                            else if (el.TryGetProperty("updatedAt", out var pUa) && pUa.ValueKind == JsonValueKind.String && DateTime.TryParse(pUa.GetString(), out var parsedUa))
                                lastUpdated = ToUtc(parsedUa);

                            Guid? matchedHandlerId = !string.IsNullOrWhiteSpace(handlerEmp) && userMap.TryGetValue(handlerEmp, out var uid)
                                ? uid
                                : null;

                            var syncDto = new FomsClientSyncDTO
                            {
                                ClientAccountId = cleanId,
                                ClientName = rawName.Trim(),
                                ContactPerson = contactPerson,
                                ContactNumber = contactNumber,
                                Email = email,
                                Address = address,
                                TinId = tinId?.Trim(),
                                AccountHandler = handlerEmp,
                                Status = status,
                                LastUpdatedTimestamp = lastUpdated
                            };

                            if (existingByAccountId.TryGetValue(cleanId, out var existing))
                            {
                                ApplyClientSyncUpdate(existing, syncDto, handlerEmp, matchedHandlerId, status, lastUpdated ?? nowUtc, nowUtc);
                                hasChanges = true;
                            }
                            else
                            {
                                var created = new FomsClientAccount
                                {
                                    Id = Guid.NewGuid(),
                                    ClientAccountId = cleanId,
                                    ClientName = rawName.Trim(),
                                    ContactPerson = contactPerson?.Trim(),
                                    ContactNumber = contactNumber?.Trim(),
                                    Email = email?.Trim(),
                                    Address = address?.Trim(),
                                    TinId = tinId?.Trim(),
                                    AccountHandlerEmployeeNumber = handlerEmp,
                                    AccountHandlerUserId = matchedHandlerId,
                                    Status = status,
                                    AssignedCoordinatorId = null,
                                    LastSyncedAt = lastUpdated ?? nowUtc,
                                    CreatedAt = nowUtc,
                                    UpdatedAt = nowUtc
                                };
                                _db.FomsClientAccounts.Add(created);
                                existingByAccountId[cleanId] = created;
                                hasChanges = true;
                            }
                        }

                        // Defect #100: FOMS is the only source of client accounts. The old backfill from
                        // FomsClientFinancialStatuses invented "Active" clients (169 -> 187); it is gone. When FOMS returned
                        // its complete list (declared count matches, no malformed rows), drop rows FOMS no longer has.
                        var listComplete = skippedRows == 0
                            && !(doc.RootElement.ValueKind == JsonValueKind.Object
                                 && doc.RootElement.TryGetProperty("count", out var pCount)
                                 && pCount.ValueKind == JsonValueKind.Number
                                 && pCount.TryGetInt32(out var declaredCount)
                                 && declaredCount != arrayEl.GetArrayLength());
                        if (listComplete && seenIds.Count > 0
                            && RemoveStaleClientAccounts(existingClients, existingByAccountId, seenIds) > 0)
                        {
                            hasChanges = true;
                        }

                        if (hasChanges)
                        {
                            await _db.SaveChangesAsync();
                        }
                    }
                }
                else
                {
                    _logger.LogWarning("FOMS client accounts pull returned status {StatusCode}", (int)res.StatusCode);
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to pull live client accounts from FOMS; falling back to local cache.");
            }
            finally
            {
                _cache?.Set(FomsClientsSyncCooldownKey, true, syncSucceeded ? FomsSyncCooldown : FomsSyncFailureCooldown);
            }
        }

        var query = _db.FomsClientAccounts.AsNoTracking();

        if (!includeTestData)
        {
            foreach (var marker in TestRecordContainsMarkers)
            {
                var m = marker.ToUpperInvariant();
                query = query.Where(c => !c.ClientName.ToUpper().Contains(m) && !c.ClientAccountId.ToUpper().Contains(m));
            }
            foreach (var prefix in TestRecordPrefixes)
            {
                var p = prefix.ToUpperInvariant();
                query = query.Where(c => !c.ClientName.Trim().ToUpper().StartsWith(p) && !c.ClientAccountId.Trim().ToUpper().StartsWith(p));
            }
        }

        // Defect #100: client accounts are synchronized FOMS reference data (the Account Handler comes from FOMS),
        // so every role that can open Client Management sees the full synchronized list.

        var resultList = await query
            .OrderBy(c => c.ClientName)
            .Select(c => new FomsClientAccountResponseDTO
            {
                Id = c.Id,
                ClientAccountId = c.ClientAccountId,
                ClientName = c.ClientName,
                ContactPerson = c.ContactPerson,
                ContactNumber = c.ContactNumber,
                Email = c.Email,
                Address = c.Address,
                TinId = c.TinId,
                AccountHandlerEmployeeNumber = c.AccountHandlerEmployeeNumber,
                AccountHandlerUserId = c.AccountHandlerUserId,
                // No STARS user match -> show the raw FOMS handler value instead of nothing.
                AccountHandlerName = c.AccountHandlerUser != null
                    ? ((!string.IsNullOrWhiteSpace(c.AccountHandlerUser.FirstName) || !string.IsNullOrWhiteSpace(c.AccountHandlerUser.LastName))
                        ? (c.AccountHandlerUser.FirstName + " " + c.AccountHandlerUser.LastName).Trim()
                        : c.AccountHandlerUser.Username)
                    : c.AccountHandlerEmployeeNumber,
                Status = c.Status,
                AssignedCoordinatorId = c.AssignedCoordinatorId,
                AssignedCoordinatorName = c.AssignedCoordinator != null
                    ? ((!string.IsNullOrWhiteSpace(c.AssignedCoordinator.FirstName) || !string.IsNullOrWhiteSpace(c.AssignedCoordinator.LastName))
                        ? (c.AssignedCoordinator.FirstName + " " + c.AssignedCoordinator.LastName).Trim()
                        : c.AssignedCoordinator.Username)
                    : null,
                LastSyncedAt = c.LastSyncedAt,
                CreatedAt = c.CreatedAt,
                UpdatedAt = c.UpdatedAt
            })
            .ToListAsync();

        return ApiResponseDTO<List<FomsClientAccountResponseDTO>>.Success(resultList);
    }

    /// <summary>
    /// Integration 4 (STARS Internal): Retrieves a single client account with role-based scoping.
    /// </summary>
    public async Task<ApiResponseDTO<FomsClientAccountResponseDTO>> GetClientAccountByIdAsync(string clientAccountId, UserRole role, Guid? userId)
    {
        if (string.IsNullOrWhiteSpace(clientAccountId))
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure("ClientAccountId is required.");

        var client = await _db.FomsClientAccounts
            .Include(c => c.AccountHandlerUser)
            .Include(c => c.AssignedCoordinator)
            .FirstOrDefaultAsync(c => c.ClientAccountId.ToUpper() == clientAccountId.Trim().ToUpper());

        if (client == null)
            return ApiResponseDTO<FomsClientAccountResponseDTO>.Failure($"Client account '{clientAccountId}' not found.");

        // Defect #100: synchronized FOMS clients are visible to Coordinators (no AssignedCoordinatorId gate).
        var result = await MapClientAccountResponseAsync(client);
        return ApiResponseDTO<FomsClientAccountResponseDTO>.Success(result);
    }

    private async System.Threading.Tasks.Task NotifyManagersAsync(string title, string message)
    {
        try
        {
            var managers = await _db.Users
                .Where(u => u.Role == UserRole.Manager && u.IsActive && !u.IsDeactivated)
                .ToListAsync();

            if (managers.Count == 0)
            {
                managers = await _db.Users
                    .Where(u => u.Role == UserRole.Manager)
                    .ToListAsync();
            }

            foreach (var manager in managers)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        manager.Id,
                        NotificationType.TaskUpdated,
                        title,
                        message,
                        null);
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed to send notification to manager {ManagerId}", manager.Id);
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to query managers for notification: {Title}", title);
        }
    }

    private async Task<FomsClientAccountResponseDTO> MapClientAccountResponseAsync(FomsClientAccount client)
    {
        string? handlerName = null;
        if (client.AccountHandlerUserId.HasValue)
        {
            var handler = client.AccountHandlerUser ?? await _db.Users.FindAsync(client.AccountHandlerUserId.Value);
            if (handler != null)
            {
                handlerName = (!string.IsNullOrWhiteSpace(handler.FirstName) || !string.IsNullOrWhiteSpace(handler.LastName))
                    ? $"{handler.FirstName} {handler.LastName}".Trim()
                    : handler.Username;
            }
        }

        string? coordinatorName = null;
        if (client.AssignedCoordinatorId.HasValue)
        {
            var coord = client.AssignedCoordinator ?? await _db.Users.FindAsync(client.AssignedCoordinatorId.Value);
            if (coord != null)
            {
                coordinatorName = (!string.IsNullOrWhiteSpace(coord.FirstName) || !string.IsNullOrWhiteSpace(coord.LastName))
                    ? $"{coord.FirstName} {coord.LastName}".Trim()
                    : coord.Username;
            }
        }

        return new FomsClientAccountResponseDTO
        {
            Id = client.Id,
            ClientAccountId = client.ClientAccountId,
            ClientName = client.ClientName,
            ContactPerson = client.ContactPerson,
            ContactNumber = client.ContactNumber,
            Email = client.Email,
            Address = client.Address,
            TinId = client.TinId,
            AccountHandlerEmployeeNumber = client.AccountHandlerEmployeeNumber,
            AccountHandlerUserId = client.AccountHandlerUserId,
            AccountHandlerName = handlerName ?? client.AccountHandlerEmployeeNumber,
            Status = client.Status,
            AssignedCoordinatorId = client.AssignedCoordinatorId,
            AssignedCoordinatorName = coordinatorName,
            LastSyncedAt = client.LastSyncedAt,
            CreatedAt = client.CreatedAt,
            UpdatedAt = client.UpdatedAt
        };
    }

    // ═════════════════════════════════════════════════════════════════════════════
    // INTEGRATION 5: FOMS Late/Invalid Liquidation -> STARS Liquidation Correction Task
    // ═════════════════════════════════════════════════════════════════════════════

    /// <summary>
    /// Integration 5 (FOMS → STARS): Late/Invalid liquidation flagged in FOMS triggers a Liquidation Correction task in STARS.
    /// Idempotent based on RequestId per FR-044 / FR-035.
    /// </summary>
    public async Task<ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>> CreateLiquidationCorrectionTaskAsync(FomsLiquidationCorrectionRequestDTO dto)
    {
        if (dto == null)
            return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Failure("Liquidation correction request payload is required");

        if (string.IsNullOrWhiteSpace(dto.RequestId))
            return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Failure("RequestId is required");

        if (string.IsNullOrWhiteSpace(dto.Requester))
            return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Failure("Requester name is required");

        if (string.IsNullOrWhiteSpace(dto.CorrectionReason))
            return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Failure("CorrectionReason is required");

        // Idempotency (FR-044, FR-035): Check if an active liquidation correction task exists for this RequestId
        var existingActive = await _db.TaskFomsLiquidationDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.RequestId == dto.RequestId.Trim() &&
                                      d.Task != null &&
                                      d.Task.Status != Models.Enums.TaskStatus.Completed &&
                                      d.Task.Status != Models.Enums.TaskStatus.Cancelled);

        if (existingActive != null && existingActive.Task != null)
        {
            var authorId = existingActive.Task.CreatedById != Guid.Empty
                ? existingActive.Task.CreatedById
                : (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync());

            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = existingActive.TaskId,
                AuthorId = authorId,
                Content = $"[FOMS Liquidation Correction Alert] Updated correction notification received for {dto.RequestId.Trim()} ({dto.LiquidationStatus}: {dto.CorrectionReason}). Existing open task retained per FR-044.",
                CreatedAt = DateTime.UtcNow
            });
            await _db.SaveChangesAsync();

            return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Success(new FomsLiquidationCorrectionResponseDTO
            {
                IsSuccess = true,
                StarsTaskId = existingActive.TaskId,
                StarsTaskNumber = existingActive.Task.TaskNumber,
                RequestId = existingActive.RequestId,
                Status = existingActive.Task.Status.ToString(),
                AssignedTo = "Assigned Coordinator",
                Message = "Active liquidation correction task already exists in STARS; duplicate remark appended (FR-044)."
            });
        }

        // Determine Priority: honor explicit dto.Priority if valid, else Urgent if Rejected/overdue, otherwise High
        PriorityLevel priority;
        if (!string.IsNullOrWhiteSpace(dto.Priority) && Enum.TryParse<PriorityLevel>(dto.Priority.Trim(), true, out var parsedPriority))
        {
            priority = parsedPriority;
        }
        else
        {
            var isUrgent = string.Equals(dto.LiquidationStatus?.Trim(), "Rejected", StringComparison.OrdinalIgnoreCase) ||
                           (dto.DueDate.HasValue && dto.DueDate.Value < DateTime.UtcNow);
            priority = isUrgent ? PriorityLevel.Urgent : PriorityLevel.High;
        }

        var defaultCreatorId = await _db.Users
            .Where(u => u.Role == UserRole.Manager || u.Role == UserRole.Coordinator)
            .Select(u => u.Id)
            .FirstOrDefaultAsync();

        if (defaultCreatorId == Guid.Empty)
            defaultCreatorId = await _db.Users.Select(u => u.Id).FirstOrDefaultAsync();

        var taskNumber = TaskNumberGenerator.Generate(8);
        var now = DateTime.UtcNow;
        var effectiveDueDate = ToUtc(dto.DueDate) ?? now.AddDays(2);
        var effectiveAmount = dto.Amount ?? dto.TotalLiquidatedAmount;
        var effectiveVoucher = !string.IsNullOrWhiteSpace(dto.VoucherReference) ? dto.VoucherReference.Trim() : (!string.IsNullOrWhiteSpace(dto.DeliveryReference) ? dto.DeliveryReference.Trim() : dto.RequestId.Trim());
        // Purpose (category) and ExpenseSummary (line items) are kept distinct (Defect #84).
        var effectivePurpose = string.IsNullOrWhiteSpace(dto.Purpose) ? null : dto.Purpose.Trim();
        var effectiveExpenseSummary = string.IsNullOrWhiteSpace(dto.ExpenseSummary) ? null : dto.ExpenseSummary.Trim();
        var effectiveNotes = !string.IsNullOrWhiteSpace(dto.SupportingNotes) ? dto.SupportingNotes.Trim() : dto.Remarks?.Trim();

        var task = new Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = taskNumber,
            Title = $"[Liquidation Correction] {dto.RequestId.Trim()} - {dto.Requester.Trim()}",
            Description = $"Automated liquidation correction routed from FOMS.\n" +
                          $"Request ID: {dto.RequestId.Trim()}\n" +
                          $"Voucher / Trip Reference: {effectiveVoucher}\n" +
                          (dto.LiquidationId.HasValue ? $"Liquidation ID: {dto.LiquidationId.Value}\n" : "") +
                          $"Requester: {dto.Requester.Trim()}" + (!string.IsNullOrWhiteSpace(dto.RequesterEmployeeId) ? $" ({dto.RequesterEmployeeId.Trim()})\n" : "\n") +
                          (!string.IsNullOrWhiteSpace(dto.DeliveryReference) ? $"Delivery/Trip Reference: {dto.DeliveryReference.Trim()}\n" : "") +
                          $"Status: {dto.LiquidationStatus.Trim()}\n" +
                          $"Correction Reason: {dto.CorrectionReason.Trim()}\n" +
                          (effectiveAmount.HasValue ? $"Total Liquidated Amount: ₱{effectiveAmount.Value:N2}\n" : "") +
                          (dto.LeftoverCashReturned.HasValue ? $"Leftover Cash Returned: ₱{dto.LeftoverCashReturned.Value:N2}\n" : "") +
                          (dto.ReimbursementDue.HasValue ? $"Reimbursement Due: ₱{dto.ReimbursementDue.Value:N2}\n" : "") +
                          (effectivePurpose != null ? $"Purpose: {effectivePurpose}\n" : "") +
                          (effectiveExpenseSummary != null ? $"Expense Summary: {effectiveExpenseSummary}\n" : "") +
                          $"Due Date: {(dto.DueDate.HasValue ? dto.DueDate.Value.ToString("yyyy-MM-dd") : "N/A")}\n" +
                          $"Supporting Notes / Receipt Remarks: {effectiveNotes ?? "Please collect corrected receipts and resolve discrepancy with requester."}",
            PriorityLevel = priority,
            Status = Models.Enums.TaskStatus.NotStarted,
            Classification = TaskClassification.SpecialTask,
            Deadline = effectiveDueDate,
            CreatedById = defaultCreatorId,
            CreatedAt = now,
            UpdatedAt = now
        };

        _db.Tasks.Add(task);

        var detail = new TaskFomsLiquidationDetail
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            RequestId = dto.RequestId.Trim(),
            LiquidationId = dto.LiquidationId,
            Requester = dto.Requester.Trim(),
            RequesterEmployeeId = dto.RequesterEmployeeId?.Trim(),
            DeliveryReference = dto.DeliveryReference?.Trim(),
            LiquidationStatus = dto.LiquidationStatus.Trim(),
            CorrectionReason = dto.CorrectionReason.Trim(),
            DueDate = ToUtc(dto.DueDate),
            Amount = effectiveAmount,
            VoucherReference = effectiveVoucher,
            LeftoverCashReturned = dto.LeftoverCashReturned,
            ReimbursementDue = dto.ReimbursementDue,
            Purpose = effectivePurpose,
            ExpenseSummary = effectiveExpenseSummary,
            SupportingNotes = effectiveNotes,
            Priority = priority.ToString(),
            CorrectionStatus = "AwaitingTask",
            FomsSyncStatus = "Pending",
            CreatedAt = now,
            UpdatedAt = now
        };

        _db.TaskFomsLiquidationDetails.Add(detail);

        string? assignedName = "Awaiting Coordinator Assignment";

        // Notify Managers (FR-033)
        await NotifyManagersAsync(
            "Liquidation Correction Task Created",
            $"Liquidation correction task for {dto.RequestId.Trim()} ({dto.Requester.Trim()}) created with priority {priority}.");

        await _db.SaveChangesAsync();

        // Audit Log (FR-046)
        try
        {
            await _auditLogService.LogAsync(
                defaultCreatorId != Guid.Empty ? defaultCreatorId : null,
                AuditActionType.Create,
                "TaskManagement",
                task.Id,
                null,
                $"Created liquidation correction task for {dto.RequestId.Trim()} assigned to {assignedName ?? "Unassigned"}.",
                "TaskManagement");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to write audit log for task {TaskId}", task.Id);
        }

        return ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>.Success(new FomsLiquidationCorrectionResponseDTO
        {
            IsSuccess = true,
            StarsTaskId = task.Id,
            StarsTaskNumber = task.TaskNumber,
            RequestId = detail.RequestId,
            Status = task.Status.ToString(),
            AssignedTo = assignedName ?? "Optimal Coordinator",
            Message = "Liquidation correction task created and routed successfully."
        });
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Coordinator or Assignee attaches corrected receipt and resolution remarks.
    /// Progresses task from InProgress to PendingReview.
    /// </summary>
    public async Task<ApiResponseDTO<TaskFomsLiquidationDetail>> SubmitLiquidationCorrectionAsync(
        Guid taskId, SubmitLiquidationCorrectionDTO dto, Guid coordinatorUserId)
    {
        if (dto == null)
            return ApiResponseDTO<TaskFomsLiquidationDetail>.Failure("Submission details are required");

        if (string.IsNullOrWhiteSpace(dto.CorrectedReceiptsUrl))
            return ApiResponseDTO<TaskFomsLiquidationDetail>.Failure("CorrectedReceiptsUrl is required");
        var correctedUrl = dto.CorrectedReceiptsUrl.Trim();

        var detail = await _db.TaskFomsLiquidationDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        if (detail == null)
            return ApiResponseDTO<TaskFomsLiquidationDetail>.Failure("Liquidation correction detail not found for this task");

        var submittedRemarks = dto.EffectiveRemarks;
        detail.CorrectedReceiptsUrl = correctedUrl;
        if (!string.IsNullOrWhiteSpace(submittedRemarks))
            detail.ResolutionRemarks = submittedRemarks;

        detail.CorrectionStatus = "Corrected";
        detail.UpdatedAt = DateTime.UtcNow;

        if (detail.Task != null && detail.Task.Status == Models.Enums.TaskStatus.InProgress)
        {
            detail.Task.Status = Models.Enums.TaskStatus.DonePendingReview;
            detail.Task.UpdatedAt = DateTime.UtcNow;
        }

        // Add task comment documenting receipt submission (FR-018)
        _db.TaskComments.Add(new TaskComment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            AuthorId = coordinatorUserId != Guid.Empty ? coordinatorUserId : (detail.Task?.CreatedById ?? Guid.Empty),
            Content = $"[Liquidation Correction Submitted] Corrected receipts attached: {correctedUrl}." +
                      (!string.IsNullOrWhiteSpace(submittedRemarks) ? $" Remarks: {submittedRemarks}" : ""),
            CreatedAt = DateTime.UtcNow
        });

        await _db.SaveChangesAsync();

        return ApiResponseDTO<TaskFomsLiquidationDetail>.Success(detail, "Corrected receipts attached successfully.");
    }

    /// <summary>
    /// Integration 5 (STARS → FOMS): Sends completion callback with corrected receipt reference to FOMS.
    /// Automatically triggered when task is marked Completed (or manually).
    /// </summary>
    public async Task<ApiResponseDTO<bool>> SendLiquidationCorrectionCallbackAsync(
        Guid taskId, Guid? reviewerId = null, SubmitLiquidationCorrectionDTO? explicitSubmission = null)
    {
        var detail = await _db.TaskFomsLiquidationDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        var task = detail?.Task ?? await _db.Tasks.FindAsync(taskId);

        if (detail == null && task != null)
        {
            var title = task.Title ?? "";
            var desc = task.Description ?? "";
            var match = System.Text.RegularExpressions.Regex.Match($"{title} {desc}", @"(?:Request ID|LIQ|REQ-LIQ)[:\s]+([A-Za-z0-9-]+)");
            if (match.Success)
            {
                var reqId = match.Groups[1].Value.Trim();
                detail = await _db.TaskFomsLiquidationDetails.FirstOrDefaultAsync(d => d.RequestId == reqId);
                if (detail != null)
                {
                    detail.TaskId = taskId;
                }
            }
        }

        if (detail == null)
            return ApiResponseDTO<bool>.Failure("No FOMS liquidation correction linked to this task");

        if (task == null)
            return ApiResponseDTO<bool>.Failure("Task not found");

        if (explicitSubmission != null)
        {
            if (!string.IsNullOrWhiteSpace(explicitSubmission.CorrectedReceiptsUrl))
                detail.CorrectedReceiptsUrl = explicitSubmission.CorrectedReceiptsUrl.Trim();
            if (!string.IsNullOrWhiteSpace(explicitSubmission.EffectiveRemarks))
                detail.ResolutionRemarks = explicitSubmission.EffectiveRemarks;
            detail.CorrectionStatus = "Corrected";
        }

        if (string.IsNullOrWhiteSpace(detail.CorrectedReceiptsUrl)
            || !detail.CorrectedReceiptsUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase))
        {
            var latestAttachment = await GetLatestTaskOrCommentAttachmentAsync(taskId);
            if (latestAttachment.HasValue)
            {
                detail.CorrectedReceiptsUrl = BuildSignedAttachmentUrl(latestAttachment.Value.Id, latestAttachment.Value.FileName);
            }
        }

        if (string.IsNullOrWhiteSpace(detail.CorrectedReceiptsUrl))
            return ApiResponseDTO<bool>.Failure("No corrected receipts found. Attach the corrected receipt file to this task (or provide a receipt URL) before sending to FOMS.");

        // FSM Progression: Complete task (FR-022, FR-024)
        task.Status = Models.Enums.TaskStatus.Completed;
        task.UpdatedAt = DateTime.UtcNow;

        var reviewer = reviewerId.HasValue ? await _db.Users.FindAsync(reviewerId.Value) : null;
        var completedByName = reviewer != null
            ? $"{reviewer.FirstName} {reviewer.LastName}".Trim()
            : "Operations Coordinator";

        // Defect #101: forward what the user actually wrote. Order: resolution remarks -> latest user-authored
        // task comment (system comments all start with "[") -> generic fallback.
        var callbackRemarks = detail.ResolutionRemarks;
        if (string.IsNullOrWhiteSpace(callbackRemarks))
        {
            callbackRemarks = await _db.TaskComments
                .AsNoTracking()
                .Where(c => c.TaskId == taskId && !c.Content.StartsWith("["))
                .OrderByDescending(c => c.CreatedAt)
                .Select(c => c.Content)
                .FirstOrDefaultAsync();
        }
        callbackRemarks = string.IsNullOrWhiteSpace(callbackRemarks)
            ? $"Liquidation correction verified and completed in STARS by {completedByName}"
            : callbackRemarks.Trim();
        if (callbackRemarks.Length > 1000) callbackRemarks = callbackRemarks[..1000];

        var payload = new StarsLiquidationCorrectionCallbackDTO
        {
            RequestId = detail.RequestId,
            LiquidationId = detail.LiquidationId,
            StarsTaskId = task.Id,
            StarsTaskNumber = task.TaskNumber ?? string.Empty,
            CorrectedReceiptsReference = detail.CorrectedReceiptsUrl,
            Remarks = callbackRemarks,
            CompletionDate = DateTime.UtcNow,
            CoordinatorId = reviewerId,
            Status = "Completed"
        };

        if (!IsConfigured)
        {
            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = "FOMS integration is not configured (missing BaseUrl or OutboundApiKey)";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Liquidation Sync Failed",
                        $"Liquidation correction callback for {detail.RequestId} could not be synced to FOMS. Task remains Completed. Please retry when FOMS is available.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogWarning("Cannot send liquidation callback for task {TaskId}: FOMS integration not configured", taskId);
            return ApiResponseDTO<bool>.Failure("FOMS integration is not configured on this server");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(30);

            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/liquidation-correction-callback";
            using var req = new HttpRequestMessage(HttpMethod.Post, endpoint)
            {
                Content = JsonContent.Create(payload)
            };
            req.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);
            req.Headers.Add("Idempotency-Key", $"STARS-LIQ-{detail.RequestId}-{task.Id}");

            var res = await client.SendAsync(req);
            var responseBody = await res.Content.ReadAsStringAsync();

            if (res.IsSuccessStatusCode)
            {
                // Defect 93: FOMS acknowledged the correction, so close it out in STARS (drops off Active Tasks).
                task.IsApproved = true;
                detail.LiquidationStatus = "Completed";
                detail.CorrectionStatus = "Completed";
                detail.FomsSyncStatus = "CallbackSuccess";
                detail.LastSyncedAt = DateTime.UtcNow;
                detail.LastSyncError = null;
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();

                _logger.LogInformation("Successfully synced liquidation correction callback to FOMS for request {RequestId}", detail.RequestId);
                return ApiResponseDTO<bool>.Success(true, "Liquidation correction callback acknowledged by FOMS");
            }

            var fomsReason = ExtractFomsErrorMessage(responseBody);
            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = $"FOMS returned HTTP {(int)res.StatusCode}: {fomsReason}";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Liquidation Sync Failed",
                        $"Liquidation correction callback for {detail.RequestId} could not be synced to FOMS (HTTP {(int)res.StatusCode}). Task remains Completed.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogWarning("FOMS returned HTTP {Status} for liquidation callback on request {RequestId}: {Body}", (int)res.StatusCode, detail.RequestId, responseBody);
            return ApiResponseDTO<bool>.Failure($"FOMS rejected the liquidation callback (HTTP {(int)res.StatusCode}): {fomsReason}");
        }
        catch (Exception ex)
        {
            detail.FomsSyncStatus = "Failed";
            detail.LastSyncError = ex.Message;
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();

            if (reviewerId.HasValue)
            {
                try
                {
                    await _notificationService.SendNotificationAsync(
                        reviewerId.Value,
                        NotificationType.TaskUpdated,
                        "FOMS Liquidation Sync Failed",
                        $"Liquidation correction callback for {detail.RequestId} could not be synced to FOMS: {ex.Message}. Task remains Completed.",
                        taskId);
                }
                catch (Exception notifEx)
                {
                    _logger.LogWarning(notifEx, "Failed to send sync failure notification for task {TaskId}", taskId);
                }
            }

            _logger.LogError(ex, "Exception sending liquidation callback for request {RequestId}", detail.RequestId);
            return ApiResponseDTO<bool>.Failure($"Failed to contact FOMS: {ex.Message}");
        }
    }

    /// <summary>
    /// Extracts a user-readable reason from a FOMS error body (<c>{"isSuccess":false,"message":"..."}</c>,
    /// ProblemDetails, or plain text). Falls back to the raw (truncated) body.
    /// </summary>
    public static string ExtractFomsErrorMessage(string? body)
    {
        if (string.IsNullOrWhiteSpace(body)) return "No details returned by FOMS.";
        var trimmed = body.Trim();
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(trimmed);
            if (doc.RootElement.ValueKind == System.Text.Json.JsonValueKind.Object)
            {
                foreach (var name in new[] { "message", "Message", "detail", "title", "error" })
                {
                    if (doc.RootElement.TryGetProperty(name, out var el) &&
                        el.ValueKind == System.Text.Json.JsonValueKind.String &&
                        !string.IsNullOrWhiteSpace(el.GetString()))
                        return el.GetString()!.Trim();
                }
            }
        }
        catch (System.Text.Json.JsonException) { /* not JSON – fall through */ }
        return trimmed.Length > 300 ? trimmed[..300] + "…" : trimmed;
    }

    /// <summary>
    /// Integration 5 (STARS Internal): Manually retries sending the liquidation correction callback to FOMS.
    /// </summary>
    public async Task<ApiResponseDTO<bool>> RetryLiquidationCorrectionCallbackAsync(Guid taskId, Guid? reviewerId = null)
    {
        return await SendLiquidationCorrectionCallbackAsync(taskId, reviewerId, null);
    }

    /// <summary>
    /// Integration 5: Retrieves liquidation correction details for a specific STARS task.
    /// </summary>
    public async Task<ApiResponseDTO<TaskFomsLiquidationDetail>> GetLiquidationDetailAsync(Guid taskId)
    {
        var detail = await _db.TaskFomsLiquidationDetails
            .Include(d => d.Task)
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        if (detail == null)
            return ApiResponseDTO<TaskFomsLiquidationDetail>.Failure("Liquidation correction detail not found for this task");

        return ApiResponseDTO<TaskFomsLiquidationDetail>.Success(detail);
    }

    /// <summary>
    /// Integration 5: Retrieves all liquidation correction tasks with SQL projection.
    /// </summary>
    public async Task<ApiResponseDTO<object>> GetLiquidationTasksAsync(bool includeTestData = false)
    {
        var items = await _db.TaskFomsLiquidationDetails
            .AsNoTracking()
            .Where(d => includeTestData ||
                        (!d.RequestId.StartsWith("LIQ-2026-LIVE-") &&
                         !d.RequestId.StartsWith("LIQ-REJ-") &&
                         !d.RequestId.StartsWith("PROBE-") &&
                         !d.Requester.Contains("[INTEGRATION-TEST]")))
            .OrderByDescending(d => d.CreatedAt)
            .Select(d => new
            {
                id = $"live-liq-{d.TaskId}",
                taskId = d.TaskId,
                taskNumber = d.Task != null ? d.Task.TaskNumber : "TK-LIQ",
                requestId = d.RequestId,
                liquidationId = d.LiquidationId,
                requester = d.Requester,
                requesterEmployeeId = d.RequesterEmployeeId,
                deliveryReference = d.DeliveryReference,
                liquidationStatus = d.LiquidationStatus,
                correctionReason = d.CorrectionReason,
                dueDate = d.DueDate,
                amount = d.Amount,
                totalLiquidatedAmount = d.Amount,
                voucherReference = d.VoucherReference,
                leftoverCashReturned = d.LeftoverCashReturned,
                reimbursementDue = d.ReimbursementDue,
                purpose = d.Purpose,
                expenseSummary = d.ExpenseSummary,
                supportingNotes = d.SupportingNotes,
                description = d.Task != null ? d.Task.Description : null,
                correctionStatus = d.CorrectionStatus,
                correctedReceiptsUrl = d.CorrectedReceiptsUrl,
                resolutionRemarks = d.ResolutionRemarks,
                fomsSyncStatus = d.FomsSyncStatus,
                lastSyncedAt = d.LastSyncedAt,
                lastSyncError = d.LastSyncError,
                createdAt = d.CreatedAt,
                updatedAt = d.UpdatedAt,
                assignedCoordinatorName = d.Task != null
                    ? d.Task.Assignments
                        .Select(a => a.AssignedUser != null
                            ? (a.AssignedUser.FirstName + " " + a.AssignedUser.LastName).Trim()
                            : null)
                        .FirstOrDefault() ?? "Unassigned"
                    : "Unassigned",
                taskStatus = d.Task != null ? d.Task.Status.ToString() : "NotStarted",
                priorityLevel = d.Priority ?? (d.Task != null ? d.Task.PriorityLevel.ToString() : "High")
            })
            .ToListAsync();

        if (!includeTestData)
            items = items.Where(i => !IsTestMockFomsRecord(null, i.requester, i.requestId)).ToList();

        return ApiResponseDTO<object>.Success(items);
    }

    /// <summary>Markers that may appear anywhere in an id, name or task title of an E2E / probe record.</summary>
    internal static readonly string[] TestRecordContainsMarkers = { "[INTEGRATION-TEST]", "CLI-LIVE-E2E" };

    /// <summary>
    /// Defect #98 (QA Dec 21): id prefixes used only by FOMS / STARS E2E suites and probes. Real FOMS ids never
    /// start with these. Matched as prefixes of the id itself or of any word of a task title.
    /// </summary>
    internal static readonly string[] TestRecordPrefixes =
        { "PROBE-", "INV-2026-LIVE-", "INV-LIVE-", "LIQ-2026-LIVE-", "INV-TEST-", "CLI-TEST-" };

    /// <summary>
    /// Records carrying an explicit E2E / probe / test marker (Defect #98: "remove all test data").
    /// One shared rule for every FOMS read endpoint (dashboard, payments, clients, endorsements, alerts, liquidations).
    /// </summary>
    public static bool IsTestMockFomsRecord(string? accountId, string? clientName, string? invoiceNo, string? title = null)
    {
        static bool HasContainsMarker(string? s)
        {
            if (string.IsNullOrWhiteSpace(s)) return false;
            foreach (var m in TestRecordContainsMarkers)
                if (s.Contains(m, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        static bool HasPrefix(string? s)
        {
            if (string.IsNullOrWhiteSpace(s)) return false;
            var t = s.Trim();
            foreach (var p in TestRecordPrefixes)
                if (t.StartsWith(p, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        // Task titles look like "[Collection Follow-up] INV-2026-LIVE-1 - Client": check each word as an id.
        static bool TitleHasPrefixedWord(string? s)
        {
            if (string.IsNullOrWhiteSpace(s)) return false;
            foreach (var word in s.Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                if (HasPrefix(word)) return true;
            return false;
        }

        return HasContainsMarker(accountId) || HasContainsMarker(clientName) || HasContainsMarker(invoiceNo) || HasContainsMarker(title)
            || HasPrefix(accountId) || HasPrefix(clientName) || HasPrefix(invoiceNo) || TitleHasPrefixedWord(title);
    }

    /// <summary>SQL-translatable form of <see cref="IsTestMockFomsRecord"/> for paged financial-status queries.</summary>
    private static IQueryable<FomsClientFinancialStatus> ExcludeTestFinancialStatuses(IQueryable<FomsClientFinancialStatus> query)
    {
        foreach (var marker in TestRecordContainsMarkers)
        {
            var m = marker.ToUpperInvariant();
            query = query.Where(r => !r.ClientName.ToUpper().Contains(m) && !r.ClientAccountId.ToUpper().Contains(m) && !r.InvoiceNumber.ToUpper().Contains(m));
        }
        foreach (var prefix in TestRecordPrefixes)
        {
            var p = prefix.ToUpperInvariant();
            query = query.Where(r => !r.ClientName.Trim().ToUpper().StartsWith(p) && !r.ClientAccountId.Trim().ToUpper().StartsWith(p) && !r.InvoiceNumber.Trim().ToUpper().StartsWith(p));
        }
        return query;
    }

    /// <summary>
    /// Test rows younger than this are left alone so an E2E suite that is running right now is not broken.
    /// They are already hidden from every total and list by <see cref="IsTestMockFomsRecord"/>.
    /// </summary>
    public static readonly TimeSpan TestRecordPurgeGrace = TimeSpan.FromHours(1);

    /// <summary>
    /// Defect #98 ("remove all test data"): deletes E2E / probe rows from the FOMS mirror tables (AR rows, client
    /// accounts, endorsement / collection / liquidation details). These are copies of what FOMS sent and nothing
    /// references them, so STARS totals end up built only from real integration data. STARS tasks themselves are
    /// never deleted here. A SQL prefilter fetches only candidates and the shared rule confirms each row.
    /// </summary>
    public async Task<FomsTestDataPurgeResult> PurgeTestFomsRecordsAsync(DateTime? nowUtc = null)
    {
        var cutoff = (nowUtc ?? DateTime.UtcNow) - TestRecordPurgeGrace;

        var arRows = (await _db.FomsClientFinancialStatuses
                .Where(TestMarkerFilter<FomsClientFinancialStatus>(r => r.ClientAccountId, r => r.ClientName, r => r.InvoiceNumber))
                .Where(r => r.LastUpdatedFromFoms < cutoff)
                .ToListAsync())
            .Where(r => IsTestMockFomsRecord(r.ClientAccountId, r.ClientName, r.InvoiceNumber)).ToList();

        var clients = (await _db.FomsClientAccounts
                .Where(TestMarkerFilter<FomsClientAccount>(c => c.ClientAccountId, c => c.ClientName))
                .Where(c => c.UpdatedAt < cutoff)
                .ToListAsync())
            .Where(c => IsTestMockFomsRecord(c.ClientAccountId, c.ClientName, null)).ToList();

        var endorsements = (await _db.TaskFomsInvoiceDetails
                .Where(TestMarkerFilter<TaskFomsInvoiceDetail>(d => d.ClientName, d => d.InvoiceNumber))
                .Where(d => d.CreatedAt < cutoff)
                .ToListAsync())
            .Where(d => IsTestMockFomsRecord(null, d.ClientName, d.InvoiceNumber)).ToList();

        var collections = (await _db.TaskFomsCollectionDetails
                .Where(TestMarkerFilter<TaskFomsCollectionDetail>(d => d.ClientAccountId, d => d.ClientName, d => d.InvoiceNumber))
                .Where(d => d.RoutedAt < cutoff)
                .ToListAsync())
            .Where(d => IsTestMockFomsRecord(d.ClientAccountId, d.ClientName, d.InvoiceNumber)).ToList();

        var liquidations = (await _db.TaskFomsLiquidationDetails
                .Where(TestMarkerFilter<TaskFomsLiquidationDetail>(d => d.Requester, d => d.RequestId))
                .Where(d => d.CreatedAt < cutoff)
                .ToListAsync())
            .Where(d => IsTestMockFomsRecord(null, d.Requester, d.RequestId)).ToList();

        var result = new FomsTestDataPurgeResult(arRows.Count, clients.Count, endorsements.Count, collections.Count, liquidations.Count);
        if (result.Total == 0) return result;

        _db.FomsClientFinancialStatuses.RemoveRange(arRows);
        _db.FomsClientAccounts.RemoveRange(clients);
        _db.TaskFomsInvoiceDetails.RemoveRange(endorsements);
        _db.TaskFomsCollectionDetails.RemoveRange(collections);
        _db.TaskFomsLiquidationDetails.RemoveRange(liquidations);
        await _db.SaveChangesAsync();

        _logger.LogInformation(
            "FOMS test-data cleanup removed {AR} AR row(s), {Clients} client account(s), {Endorsements} endorsement, {Collections} collection and {Liquidations} liquidation detail row(s).",
            result.ArRows, result.ClientAccounts, result.EndorsementDetails, result.CollectionDetails, result.LiquidationDetails);
        return result;
    }

    /// <summary>
    /// SQL-translatable "carries a test marker" predicate over the given string columns: the same markers and
    /// prefixes as <see cref="IsTestMockFomsRecord"/>, used only to prefetch cleanup candidates.
    /// </summary>
    private static System.Linq.Expressions.Expression<Func<T, bool>> TestMarkerFilter<T>(
        params System.Linq.Expressions.Expression<Func<T, string>>[] columns)
    {
        var param = System.Linq.Expressions.Expression.Parameter(typeof(T), "x");
        var toUpper = typeof(string).GetMethod(nameof(string.ToUpper), Type.EmptyTypes)!;
        var contains = typeof(string).GetMethod(nameof(string.Contains), new[] { typeof(string) })!;
        var startsWith = typeof(string).GetMethod(nameof(string.StartsWith), new[] { typeof(string) })!;
        System.Linq.Expressions.Expression body = System.Linq.Expressions.Expression.Constant(false);

        foreach (var column in columns)
        {
            var value = new ParameterSwap(column.Parameters[0], param).Visit(column.Body);
            var notNull = System.Linq.Expressions.Expression.NotEqual(value, System.Linq.Expressions.Expression.Constant(null, typeof(string)));
            var upper = System.Linq.Expressions.Expression.Call(value, toUpper);
            foreach (var marker in TestRecordContainsMarkers)
                body = System.Linq.Expressions.Expression.OrElse(body, System.Linq.Expressions.Expression.AndAlso(notNull,
                    System.Linq.Expressions.Expression.Call(upper, contains, System.Linq.Expressions.Expression.Constant(marker.ToUpperInvariant()))));
            foreach (var prefix in TestRecordPrefixes)
                body = System.Linq.Expressions.Expression.OrElse(body, System.Linq.Expressions.Expression.AndAlso(notNull,
                    System.Linq.Expressions.Expression.Call(upper, startsWith, System.Linq.Expressions.Expression.Constant(prefix.ToUpperInvariant()))));
        }

        return System.Linq.Expressions.Expression.Lambda<Func<T, bool>>(body, param);
    }

    private sealed class ParameterSwap : System.Linq.Expressions.ExpressionVisitor
    {
        private readonly System.Linq.Expressions.ParameterExpression _from;
        private readonly System.Linq.Expressions.ParameterExpression _to;

        public ParameterSwap(System.Linq.Expressions.ParameterExpression from, System.Linq.Expressions.ParameterExpression to)
        {
            _from = from;
            _to = to;
        }

        protected override System.Linq.Expressions.Expression VisitParameter(System.Linq.Expressions.ParameterExpression node) =>
            node == _from ? _to : base.VisitParameter(node);
    }

    private static string Truncate(string s) => s.Length <= 300 ? s : s[..300];
}

/// <summary>Rows deleted by <see cref="FomsIntegrationService.PurgeTestFomsRecordsAsync"/>, per FOMS mirror table.</summary>
public sealed record FomsTestDataPurgeResult(int ArRows, int ClientAccounts, int EndorsementDetails, int CollectionDetails, int LiquidationDetails)
{
    public int Total => ArRows + ClientAccounts + EndorsementDetails + CollectionDetails + LiquidationDetails;
}


