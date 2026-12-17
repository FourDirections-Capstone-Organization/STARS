using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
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

namespace Backend.Modules.DmsIntegration;

public class DmsIntegrationService : IDmsIntegrationService
{
    public const string HttpClientName = "dms";
    public const string ApiKeyHeaderName = "X-Api-Key";

    private readonly AppDbContext _db;
    private readonly IHttpClientFactory _http;
    private readonly DmsIntegrationSettings _settings;
    private readonly INotificationService _notificationService;
    private readonly IAuditLogService _auditLogService;
    private readonly ILogger<DmsIntegrationService> _logger;
    private readonly IMemoryCache? _cache;

    private const string DmsPendingOrdersCacheKey = "dms_pending_orders_cache";
    private const string DmsPerformanceSummaryCacheKey = "dms_performance_summary_cache";
    private static readonly TimeSpan DmsPendingOrdersTtl = TimeSpan.FromSeconds(15);
    private static readonly ConcurrentDictionary<Guid, Lazy<Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>>>> _inFlightSyncs = new();

    public DmsIntegrationService(
        AppDbContext db,
        IHttpClientFactory http,
        IOptions<DmsIntegrationSettings> settings,
        INotificationService notificationService,
        IAuditLogService auditLogService,
        ILogger<DmsIntegrationService> logger,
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

    public bool IsConfigured => _settings.CanCallDms;

    public static bool ValidateApiKey(string? provided, string? expected)
    {
        if (string.IsNullOrWhiteSpace(provided) || string.IsNullOrWhiteSpace(expected)) return false;
        var a = SHA256.HashData(Encoding.UTF8.GetBytes(provided));
        var b = SHA256.HashData(Encoding.UTF8.GetBytes(expected));
        return CryptographicOperations.FixedTimeEquals(a, b);
    }

    private static string GetPodMissCacheKey(Guid taskId) => $"dms_pod_miss:{taskId}";
    // Short on purpose: a POD that lands right after a miss must not stay hidden for long.
    private static readonly TimeSpan PodMissTtl = TimeSpan.FromSeconds(5);

    private static bool IsPlaceholderDriverValue(string? value, string? employeeId = null)
    {
        if (string.IsNullOrWhiteSpace(value)) return true;
        var trimmed = value.Trim();
        if (string.Equals(trimmed, "Unassigned", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(trimmed, "Field Courier", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(trimmed, "Auto / Pool", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(trimmed, "Auto-assigned by DMS pool", StringComparison.OrdinalIgnoreCase) ||
            string.Equals(trimmed, "Pending Assignment", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (!string.IsNullOrWhiteSpace(employeeId) &&
            string.Equals(trimmed, employeeId.Trim(), StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return System.Text.RegularExpressions.Regex.IsMatch(trimmed, @"^(EMP|DRV|COUR)-\d+$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
    }

    private async Task<TaskAttachment?> UpsertPodAttachmentAsync(
        Guid taskId,
        string? podCandidate,
        string? waybillNo,
        Guid? preferredUploaderId,
        Guid? taskCreatorId)
    {
        if (string.IsNullOrWhiteSpace(podCandidate)) return null;
        var trimmed = podCandidate.Trim();

        var uploaderId = Guid.Empty;
        if (preferredUploaderId.HasValue && preferredUploaderId.Value != Guid.Empty)
            uploaderId = preferredUploaderId.Value;
        else if (taskCreatorId.HasValue && taskCreatorId.Value != Guid.Empty)
            uploaderId = taskCreatorId.Value;
        else
        {
            uploaderId = await _db.Users
                .AsNoTracking()
                .Where(u => u.IsActive && !u.IsDeactivated)
                .Select(u => u.Id)
                .FirstOrDefaultAsync();
            if (uploaderId == Guid.Empty)
            {
                uploaderId = await _db.Users
                    .AsNoTracking()
                    .Select(u => u.Id)
                    .FirstOrDefaultAsync();
            }
        }

        // fileName computed after ext is resolved

        var contentType = "image/jpeg";
        var ext = ".jpg";
        long fileSize = trimmed.Length;

        if (trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            var semiIdx = trimmed.IndexOf(';');
            if (semiIdx > 5)
            {
                contentType = trimmed.Substring(5, semiIdx - 5).Trim();
                ext = contentType.ToLowerInvariant() switch
                {
                    "image/png" => ".png",
                    "application/pdf" => ".pdf",
                    "image/webp" => ".webp",
                    _ => ".jpg"
                };
            }

            var commaIdx = trimmed.IndexOf(',');
            if (commaIdx >= 0 && commaIdx + 1 < trimmed.Length)
            {
                var b64Len = trimmed.Length - commaIdx - 1;
                fileSize = Math.Max(1, (long)(b64Len * 3 / 4));
            }
        }
        else if (trimmed.EndsWith(".pdf", StringComparison.OrdinalIgnoreCase))
        {
            contentType = "application/pdf";
            ext = ".pdf";
        }
        else if (trimmed.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
        {
            contentType = "image/png";
            ext = ".png";
        }

        var defaultName = !string.IsNullOrWhiteSpace(waybillNo)
            ? $"POD-{waybillNo}{ext}"
            : $"POD-{taskId.ToString()[..8]}{ext}";
        var fileName = trimmed.StartsWith("data:", StringComparison.OrdinalIgnoreCase)
            ? defaultName
            : ExtractFileName(trimmed, defaultName);

        var existing = await _db.TaskAttachments
            .Where(a => a.TaskId == taskId && (a.FileName.StartsWith("POD-") || a.FileName.Contains("pod")))
            .OrderByDescending(a => a.CreatedAt)
            .FirstOrDefaultAsync();

        if (existing != null)
        {
            if (!string.Equals(existing.FilePath, trimmed, StringComparison.Ordinal))
            {
                existing.FilePath = trimmed;
                existing.FileName = fileName;
                existing.FileType = ext;
                existing.FileSize = fileSize;
                existing.Description = "Proof of Delivery (POD) from DMS";
                existing.UploadedById = uploaderId;
                existing.CreatedAt = DateTime.UtcNow;
            }

            _cache?.Remove(GetPodMissCacheKey(taskId));
            return existing;
        }

        var attachment = new TaskAttachment
        {
            Id = Guid.NewGuid(),
            TaskId = taskId,
            FileName = fileName,
            FilePath = trimmed,
            FileType = ext,
            FileSize = fileSize,
            Description = "Proof of Delivery (POD) from DMS",
            UploadedById = uploaderId,
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskAttachments.Add(attachment);
        _cache?.Remove(GetPodMissCacheKey(taskId));
        return attachment;
    }

    public async Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> UpsertDeliveryDetailAsync(
        Guid taskId, UpsertTaskDeliveryDetailDTO dto, Guid userId)
    {
        var task = await _db.Tasks.FindAsync(taskId);
        if (task == null)
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("Task not found");

        var incomingCourierFullName = !string.IsNullOrWhiteSpace(dto.CourierFullName)
            ? dto.CourierFullName.Trim()
            : (!string.IsNullOrWhiteSpace(dto.DriverName) ? dto.DriverName.Trim() : null);

        var detail = await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (detail == null)
        {
            detail = new TaskDeliveryDetail
            {
                TaskId = taskId,
                RecipientName = dto.RecipientName.Trim(),
                RecipientContact = dto.RecipientContact.Trim(),
                DeliveryAddress = dto.DeliveryAddress.Trim(),
                Area = (dto.Area ?? string.Empty).Trim(),
                PackageDescription = (dto.PackageDescription ?? string.Empty).Trim(),
                CourierEmployeeId = dto.CourierEmployeeId?.Trim(),
                CourierFullName = incomingCourierFullName,
                SenderAddress = dto.SenderAddress?.Trim(),
                SpecialInstructions = dto.SpecialInstructions?.Trim(),
                DmsOrderId = dto.DmsOrderId,
                DmsWaybillNo = dto.DmsWaybillNo?.Trim(),
                TaskType = !string.IsNullOrWhiteSpace(dto.TaskType) ? dto.TaskType.Trim() : null,
                PackageType = !string.IsNullOrWhiteSpace(dto.PackageType) ? dto.PackageType.Trim() : null,
                Weight = !string.IsNullOrWhiteSpace(dto.Weight) ? dto.Weight.Trim() : null,
                ItemCount = dto.ItemCount.HasValue && dto.ItemCount > 0 ? dto.ItemCount.Value : null,
                SyncStatus = "Pending",
                CreatedAt = DateTime.UtcNow
            };
            _db.TaskDeliveryDetails.Add(detail);
        }
        else
        {
            detail.RecipientName = dto.RecipientName.Trim();
            detail.RecipientContact = dto.RecipientContact.Trim();
            detail.DeliveryAddress = dto.DeliveryAddress.Trim();
            detail.Area = (dto.Area ?? string.Empty).Trim();
            detail.PackageDescription = (dto.PackageDescription ?? string.Empty).Trim();
            detail.CourierEmployeeId = dto.CourierEmployeeId?.Trim();
            if (!string.IsNullOrWhiteSpace(incomingCourierFullName))
            {
                detail.CourierFullName = incomingCourierFullName;
            }
            detail.SenderAddress = dto.SenderAddress?.Trim();
            detail.SpecialInstructions = dto.SpecialInstructions?.Trim();
            if (!string.IsNullOrWhiteSpace(dto.TaskType)) detail.TaskType = dto.TaskType.Trim();
            if (!string.IsNullOrWhiteSpace(dto.PackageType)) detail.PackageType = dto.PackageType.Trim();
            if (!string.IsNullOrWhiteSpace(dto.Weight)) detail.Weight = dto.Weight.Trim();
            if (dto.ItemCount.HasValue && dto.ItemCount > 0) detail.ItemCount = dto.ItemCount.Value;
            if (dto.DmsOrderId.HasValue) detail.DmsOrderId = dto.DmsOrderId;
            if (!string.IsNullOrWhiteSpace(dto.DmsWaybillNo)) detail.DmsWaybillNo = dto.DmsWaybillNo.Trim();
            detail.UpdatedAt = DateTime.UtcNow;
        }

        User? driverUser = null;
        if (!string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
        {
            driverUser = await _db.Users
                .AsNoTracking()
                .FirstOrDefaultAsync(u => u.EmployeeNumber == detail.CourierEmployeeId);

            if (driverUser != null && string.IsNullOrWhiteSpace(detail.CourierFullName))
            {
                detail.CourierFullName = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
            }
        }

        if (!string.IsNullOrWhiteSpace(dto.DmsStatus))
        {
            detail.DmsStatus = dto.DmsStatus.Trim();
            detail.DmsRawStatus = dto.DmsStatus.Trim();
            detail.DmsLastSyncedAt = DateTime.UtcNow;

            var normStatus = dto.DmsStatus.Trim().ToLowerInvariant();
            if (normStatus == "delivered" || normStatus == "completed")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
                task.UpdatedAt = DateTime.UtcNow;
                task.IsApproved = true;
            }
            else if (normStatus == "in transit" || normStatus == "dispatched" || normStatus == "picked up" || normStatus == "out for delivery" || normStatus == "for pickup" || normStatus == "assigned" || normStatus == "processing")
            {
                if (task.Status != Backend.Models.Enums.TaskStatus.Completed)
                {
                    task.Status = Backend.Models.Enums.TaskStatus.InProgress;
                    task.UpdatedAt = DateTime.UtcNow;
                }
            }
            else if (normStatus == "cancelled" || normStatus == "canceled")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Cancelled;
                task.UpdatedAt = DateTime.UtcNow;
            }
            else if (normStatus == "pending" || normStatus == "not started")
            {
                task.Status = Backend.Models.Enums.TaskStatus.NotStarted;
                task.UpdatedAt = DateTime.UtcNow;
            }
        }

        await _db.SaveChangesAsync();
        _cache?.Remove(DmsPendingOrdersCacheKey);

        await _auditLogService.LogAsync(
            userId,
            AuditActionType.Update,
            "TaskDeliveryDetail",
            detail.Id,
            null,
            $"Delivery details updated for task '{task.Title}'",
            "DmsIntegration");

        if (detail.Task == null) detail.Task = task;

        return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
            MapToDTO(detail, driverUser), "Delivery details saved successfully");
    }

    public async Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> GetDeliveryDetailAsync(Guid taskId)
    {
        var detail = await _db.TaskDeliveryDetails
            .Include(d => d.Task)
            .AsNoTracking()
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        if (detail == null)
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("No delivery details found for this task");

        User? driverUser = null;
        if (!string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
        {
            var empLower = detail.CourierEmployeeId.Trim().ToLowerInvariant();
            driverUser = await _db.Users
                .AsNoTracking()
                .Where(u => u.EmployeeNumber != null && u.EmployeeNumber.ToLower() == empLower)
                .Select(u => new User
                {
                    Id = u.Id,
                    EmployeeNumber = u.EmployeeNumber,
                    FirstName = u.FirstName,
                    LastName = u.LastName,
                    IsActive = u.IsActive,
                    IsDeactivated = u.IsDeactivated
                })
                .FirstOrDefaultAsync();
        }

        var podAttachment = await GetOrFetchPodAttachmentAsync(taskId, detail.DmsWaybillNo);

        return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(MapToDTO(detail, driverUser, podAttachment));
    }

    private static readonly Regex PreDeliveryWaybillRegex = new(
        @"\b((?:PN|WB)-\d{4}-\d+)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public async Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> CreateDeliveryOrderForTaskAsync(
        Guid taskId, Guid? reviewerId = null, bool forceApproved = false)
    {
        var task = await _db.Tasks
            .Include(t => t.Assignments).ThenInclude(a => a.AssignedUser)
            .Include(t => t.CreatedBy)
            .FirstOrDefaultAsync(t => t.Id == taskId);

        if (task == null)
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("Task not found");

        if (!(task.Status == Backend.Models.Enums.TaskStatus.Completed || task.IsApproved == true || forceApproved))
        {
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(
                "Task must be approved or completed before dispatching to DMS.");
        }

        var isFomsTask = (task.Title != null &&
                          (task.Title.StartsWith("[Liquidation Correction]", StringComparison.OrdinalIgnoreCase) ||
                           task.Title.StartsWith("[FOMS Endorsement]", StringComparison.OrdinalIgnoreCase) ||
                           task.Title.StartsWith("[Collection Follow-up]", StringComparison.OrdinalIgnoreCase))) ||
                         await _db.TaskFomsLiquidationDetails.AnyAsync(l => l.TaskId == taskId) ||
                         await _db.TaskFomsInvoiceDetails.AnyAsync(i => i.TaskId == taskId) ||
                         await _db.TaskFomsCollectionDetails.AnyAsync(c => c.TaskId == taskId);
        if (isFomsTask)
        {
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(
                "FOMS financial/liquidation tasks are not eligible for DMS Live Delivery Tracking.");
        }

        var detail = await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (detail == null)
        {
            // If no delivery details were pre-configured, synthesize defaults from task description
            detail = new TaskDeliveryDetail
            {
                TaskId = taskId,
                RecipientName = "Operations Dispatch",
                RecipientContact = "09123456789",
                DeliveryAddress = "Metro Manila",
                Area = "Manila",
                PackageDescription = task.Title,
                SyncStatus = "Pending",
                CreatedAt = DateTime.UtcNow
            };
            _db.TaskDeliveryDetails.Add(detail);
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
        }

        if (string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
        {
            var sourceText = $"{task.Title} {task.Description}";
            var wbMatch = PreDeliveryWaybillRegex.Match(sourceText);
            if (wbMatch.Success)
            {
                detail.DmsWaybillNo = wbMatch.Groups[1].Value.ToUpperInvariant();
            }
        }

        if (!IsConfigured)
        {
            detail.SyncStatus = "Failed";
            detail.SyncError = "DMS integration is not configured (DmsIntegration:BaseUrl or OutboundApiKey is empty).";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(detail.SyncError);
        }

        var assigneeUser = task.Assignments.FirstOrDefault()?.AssignedUser;
        var assigneeRef = assigneeUser != null
            ? $"{assigneeUser.EmployeeNumber} ({assigneeUser.FirstName} {assigneeUser.LastName})".Trim()
            : null;

        var creator = task.CreatedBy;
        var creatorName = creator != null
            ? $"{creator.FirstName} {creator.LastName}".Trim()
            : "STARS Operations";
        var senderName = creator != null
            ? $"{creator.FirstName} {creator.LastName} (STARS Operations)".Trim()
            : "STARS Operations";
        var senderAddress = !string.IsNullOrWhiteSpace(detail.SenderAddress)
            ? detail.SenderAddress.Trim()
            : "STARS Operations Office";
        var senderContact = creator?.ContactNumber ?? "09123456789";

        string? reviewerName = null;
        if (reviewerId.HasValue && reviewerId.Value != Guid.Empty)
        {
            var revUser = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == reviewerId.Value);
            if (revUser != null)
                reviewerName = $"{revUser.FirstName} {revUser.LastName}".Trim();
        }

        var taskDisplayId = !string.IsNullOrWhiteSpace(task.TaskNumber)
            ? task.TaskNumber
            : task.Id.ToString()[..8].ToUpper();

        var specialInstructionsFormatted = !string.IsNullOrWhiteSpace(detail.SpecialInstructions)
            ? $"{detail.SpecialInstructions.Trim()} (Referenced to STARS Task ID: {taskDisplayId})"
            : $"(Referenced to STARS Task ID: {taskDisplayId})";

        var targetDeadline = task.RevisedDeadline ?? task.Deadline;
        var deadlineDateOnly = targetDeadline != default ? targetDeadline.ToString("yyyy-MM-dd") : null;

        var driverUser = !string.IsNullOrWhiteSpace(detail.CourierEmployeeId)
            ? await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.EmployeeNumber == detail.CourierEmployeeId)
            : null;
        var driverFullName = driverUser != null
            ? $"{driverUser.FirstName} {driverUser.LastName}".Trim()
            : (!string.IsNullOrWhiteSpace(detail.CourierFullName) ? detail.CourierFullName.Trim() : null);

        if (driverUser != null && string.IsNullOrWhiteSpace(detail.CourierFullName))
        {
            detail.CourierFullName = driverFullName;
        }

        var payload = new
        {
            starsTaskId = taskId,
            starsTaskNumber = taskDisplayId,
            taskStatus = "Approved",
            taskTitle = task.Title,
            senderName = senderName,
            senderAddress = senderAddress,
            senderContact = senderContact,
            recipientName = detail.RecipientName,
            recipientContact = detail.RecipientContact,
            deliveryAddress = detail.DeliveryAddress,
            area = string.IsNullOrWhiteSpace(detail.Area) ? "Manila" : detail.Area,
            packageDescription = string.IsNullOrWhiteSpace(detail.PackageDescription) ? task.Title : detail.PackageDescription,
            taskType = string.IsNullOrWhiteSpace(detail.TaskType) ? "Delivery" : detail.TaskType.Trim(),
            packageType = string.IsNullOrWhiteSpace(detail.PackageType) ? "Parcel" : detail.PackageType.Trim(),
            weight = string.IsNullOrWhiteSpace(detail.Weight) ? "1.0 kg" : detail.Weight.Trim(),
            itemCount = detail.ItemCount > 0 ? detail.ItemCount : 1,
            specialInstructions = specialInstructionsFormatted,
            encodedBy = creatorName,
            updatedBy = reviewerName ?? creatorName,
            priorityLevel = task.PriorityLevel.ToString(),
            courierEmployeeId = detail.CourierEmployeeId,
            driverEmployeeId = detail.CourierEmployeeId,
            driverId = detail.CourierEmployeeId,
            driverName = driverFullName,
            courierName = driverFullName,
            courierFullName = driverFullName,
            expectedDelivery = deadlineDateOnly,
            expectedDeliveryDate = deadlineDateOnly,
            deadline = deadlineDateOnly,
            assigneeReference = assigneeRef,
            taskCompletedAt = DateTime.UtcNow,
            coordinatorId = reviewerId?.ToString() ?? task.CreatedById.ToString(),
            existingOrderId = detail.DmsOrderId,
            existingWaybillNo = detail.DmsWaybillNo,
            waybillNo = detail.DmsWaybillNo
        };

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/delivery-orders")
            {
                Content = JsonContent.Create(payload)
            };
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            var responseBody = await response.Content.ReadAsStringAsync();

            if (!response.IsSuccessStatusCode)
            {
                detail.SyncStatus = "Failed";
                detail.SyncError = $"DMS responded with {(int)response.StatusCode}: {Truncate(responseBody)}";
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

                _logger.LogWarning("DMS delivery order creation failed for task {TaskId}: {Error}", taskId, detail.SyncError);
                return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(detail.SyncError);
            }

            using var doc = JsonDocument.Parse(responseBody);
            var root = doc.RootElement;
            var waybillNo = root.TryGetProperty("waybillNo", out var wb) ? wb.GetString() : null;
            var orderId = root.TryGetProperty("orderId", out var oid) ? oid.GetInt32() : (int?)null;
            var status = root.TryGetProperty("status", out var st) ? st.GetString() : "Pending";

            if (!string.IsNullOrWhiteSpace(waybillNo) && string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
                detail.DmsWaybillNo = waybillNo;
            else if (!string.IsNullOrWhiteSpace(waybillNo) && !string.Equals(detail.DmsWaybillNo, waybillNo, StringComparison.OrdinalIgnoreCase))
                _logger.LogWarning("DMS returned waybill {ReturnedWaybill} for task {TaskId}, preserving existing {ExistingWaybill}", waybillNo, taskId, detail.DmsWaybillNo);

            detail.DmsOrderId = orderId;
            detail.DmsStatus = status;
            detail.DmsRawStatus = status;
            detail.DmsLastSyncedAt = DateTime.UtcNow;
            detail.SyncStatus = "Synced";
            detail.SyncError = null;
            detail.UpdatedAt = DateTime.UtcNow;

            string? drvId = null;
            if (root.TryGetProperty("driverEmployeeId", out var deiProp) && deiProp.ValueKind == JsonValueKind.String)
                drvId = deiProp.GetString();
            else if (root.TryGetProperty("driverId", out var diProp) && diProp.ValueKind == JsonValueKind.String)
                drvId = diProp.GetString();
            else if (root.TryGetProperty("courierEmployeeId", out var ceiProp) && ceiProp.ValueKind == JsonValueKind.String)
                drvId = ceiProp.GetString();

            if (!string.IsNullOrWhiteSpace(drvId))
                detail.CourierEmployeeId = drvId.Trim();

            string? drvName = null;
            if (root.TryGetProperty("driverName", out var dnProp) && dnProp.ValueKind == JsonValueKind.String)
                drvName = dnProp.GetString();
            else if (root.TryGetProperty("courierName", out var cnProp) && cnProp.ValueKind == JsonValueKind.String)
                drvName = cnProp.GetString();
            else if (root.TryGetProperty("courierFullName", out var cfnProp) && cfnProp.ValueKind == JsonValueKind.String)
                drvName = cfnProp.GetString();
            else if (root.TryGetProperty("driverFullName", out var dfnProp) && dfnProp.ValueKind == JsonValueKind.String)
                drvName = dfnProp.GetString();

            if (!string.IsNullOrWhiteSpace(drvName))
                detail.CourierFullName = drvName.Trim();

            if (driverUser == null && !string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
            {
                driverUser = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.EmployeeNumber == detail.CourierEmployeeId);
                if (driverUser != null && string.IsNullOrWhiteSpace(detail.CourierFullName))
                {
                    detail.CourierFullName = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
                }
            }

            var normStatus = (status ?? "").Trim().ToLowerInvariant();
            if (normStatus == "delivered" || normStatus == "completed")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
                task.UpdatedAt = DateTime.UtcNow;
                task.IsApproved = true;
                if (task.Assignments != null)
                {
                    foreach (var a in task.Assignments)
                    {
                        a.CompletionPercentage = 100;
                    }
                }

                if (!string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
                {
                    var existingPerf = await _db.DmsDeliveryPerformances
                        .FirstOrDefaultAsync(p => p.WaybillNo == detail.DmsWaybillNo);

                    var completedAt = detail.DmsLastSyncedAt ?? DateTime.UtcNow;
                    var slaTarget = task.RevisedDeadline ?? task.Deadline;
                    var isOnTime = completedAt <= slaTarget;
                    var driverId = !string.IsNullOrWhiteSpace(detail.CourierEmployeeId)
                        ? detail.CourierEmployeeId
                        : "Field Courier";

                    if (existingPerf == null)
                    {
                        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
                        {
                            WaybillNo = detail.DmsWaybillNo,
                            StarsTaskId = detail.TaskId,
                            DriverId = driverId,
                            CompletedAt = completedAt.Kind == DateTimeKind.Utc ? completedAt : completedAt.ToUniversalTime(),
                            SlaTargetAt = slaTarget.Kind == DateTimeKind.Utc ? slaTarget : slaTarget.ToUniversalTime(),
                            IsOnTime = isOnTime,
                            ReceivedAt = DateTime.UtcNow
                        });
                    }
                    else
                    {
                        existingPerf.DriverId = driverId;
                        existingPerf.CompletedAt = completedAt.Kind == DateTimeKind.Utc ? completedAt : completedAt.ToUniversalTime();
                        existingPerf.SlaTargetAt = slaTarget.Kind == DateTimeKind.Utc ? slaTarget : slaTarget.ToUniversalTime();
                        existingPerf.IsOnTime = isOnTime;
                    }
                }
            }
            else if (normStatus == "in transit" || normStatus == "dispatched" || normStatus == "picked up" || normStatus == "out for delivery" || normStatus == "for pickup" || normStatus == "assigned" || normStatus == "processing")
            {
                if (task.Status != Backend.Models.Enums.TaskStatus.Completed)
                {
                    task.Status = Backend.Models.Enums.TaskStatus.InProgress;
                    task.UpdatedAt = DateTime.UtcNow;
                }
            }

            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            await _auditLogService.LogAsync(
                reviewerId ?? task.CreatedById,
                AuditActionType.Create,
                "DeliveryOrder",
                taskId,
                null,
                $"DMS Delivery Order created successfully. Waybill: {waybillNo}, DMS Order ID: {orderId}",
                "DmsIntegration");

            _logger.LogInformation("Task {TaskId} mapped to DMS Waybill {WaybillNo}", taskId, waybillNo);
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                MapToDTO(detail, driverUser), "Delivery order created successfully in DMS");
        }
        catch (Exception ex)
        {
            detail.SyncStatus = "Failed";
            detail.SyncError = $"Error communicating with DMS: {ex.Message}";
            detail.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            _logger.LogError(ex, "Failed to call DMS for task {TaskId}", taskId);
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(detail.SyncError);
        }
    }

    public async Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> SyncDeliveryStatusForTaskAsync(
        Guid taskId, Guid? triggeredByUserId = null)
    {
        var lazy = _inFlightSyncs.GetOrAdd(
            taskId,
            _ => new Lazy<Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>>>(
                () => ExecuteSyncDeliveryStatusForTaskAsync(taskId, triggeredByUserId),
                LazyThreadSafetyMode.ExecutionAndPublication));

        try
        {
            return await lazy.Value;
        }
        finally
        {
            _inFlightSyncs.TryRemove(KeyValuePair.Create(taskId, lazy));
        }
    }

    private async Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> ExecuteSyncDeliveryStatusForTaskAsync(
        Guid taskId, Guid? triggeredByUserId = null)
    {
        var task = await _db.Tasks
            .Include(t => t.Assignments)
            .FirstOrDefaultAsync(t => t.Id == taskId);

        if (task == null)
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("Task not found");

        var detail = await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (detail == null)
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("No delivery details found for this task");

        // If already delivered, ensure STARS task status is aligned and backfill missing courier/POD if needed
        var currentStatus = (detail.DmsRawStatus ?? detail.DmsStatus ?? "").Trim().ToLowerInvariant();
        TaskAttachment? localPod = null;
        User? existingDriverUser = null;
        if (currentStatus == "delivered" || currentStatus == "completed")
        {
            if (task.Status != Backend.Models.Enums.TaskStatus.Completed)
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
                task.UpdatedAt = DateTime.UtcNow;
                task.IsApproved = true;
                if (task.Assignments != null)
                {
                    foreach (var a in task.Assignments)
                    {
                        a.CompletionPercentage = 100;
                    }
                }
                detail.SyncStatus = "Synced";
                detail.SyncError = null;
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
            }

            localPod = await _db.TaskAttachments
                .Where(a => a.TaskId == taskId && (a.FileName.StartsWith("POD-") || a.FileName.Contains("pod")))
                .OrderByDescending(a => a.CreatedAt)
                .FirstOrDefaultAsync();

            if (!string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
            {
                var trimmedEmp = detail.CourierEmployeeId.Trim();
                existingDriverUser = await _db.Users
                    .AsNoTracking()
                    .FirstOrDefaultAsync(u => u.EmployeeNumber == trimmedEmp);
                if (existingDriverUser == null)
                {
                    var empLower = trimmedEmp.ToLowerInvariant();
                    existingDriverUser = await _db.Users
                        .AsNoTracking()
                        .FirstOrDefaultAsync(u => u.EmployeeNumber != null && u.EmployeeNumber.ToLower() == empLower);
                }
            }

            var hasCourierName = !IsPlaceholderDriverValue(detail.CourierFullName, detail.CourierEmployeeId) || existingDriverUser != null;
            if ((hasCourierName && localPod != null) || !IsConfigured)
            {
                return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                    MapToDTO(detail, existingDriverUser, localPod), "Delivery order is already marked as delivered");
            }
        }

        if (!IsConfigured)
        {
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure("DMS integration is not configured");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            var queryParams = new List<string>();
            if (detail.DmsOrderId is > 0)
                queryParams.Add($"orderId={detail.DmsOrderId.Value}");
            if (!string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
                queryParams.Add($"waybillNo={Uri.EscapeDataString(detail.DmsWaybillNo.Trim())}");
            var queryString = queryParams.Count > 0 ? "?" + string.Join("&", queryParams) : "";

            using var request = new HttpRequestMessage(
                HttpMethod.Get, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/delivery-orders/{taskId}{queryString}");
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            if (response.StatusCode == HttpStatusCode.NotFound)
            {
                if (task.Status == Backend.Models.Enums.TaskStatus.Completed || task.IsApproved == true)
                {
                    // Approved/completed order hasn't been created yet in DMS, dispatch/create it
                    return await CreateDeliveryOrderForTaskAsync(taskId, triggeredByUserId);
                }

                // Read-only for unapproved/pre-delivery tasks: never create a duplicate order while viewing Waybill Tracking
                return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                    MapToDTO(detail, existingDriverUser, localPod),
                    "Delivery order is awaiting approval in STARS");
            }

            var responseBody = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                // If outbound check fails but local detail is already Delivered, do not fail
                if (currentStatus == "delivered" || currentStatus == "completed")
                {
                    return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                        MapToDTO(detail, existingDriverUser, localPod), "Delivery order is already delivered");
                }

                var errorMessage = $"DMS responded with {(int)response.StatusCode}: {Truncate(responseBody)}";
                if (!string.Equals(detail.SyncStatus, "Synced", StringComparison.OrdinalIgnoreCase))
                {
                    detail.SyncStatus = "Failed";
                    detail.SyncError = errorMessage;
                    detail.UpdatedAt = DateTime.UtcNow;
                    await _db.SaveChangesAsync();
                    _cache?.Remove(DmsPendingOrdersCacheKey);
                }

                return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(errorMessage);
            }

            using var doc = JsonDocument.Parse(responseBody);
            var root = doc.RootElement;
            var waybillNo = root.TryGetProperty("waybillNo", out var wb) ? wb.GetString() : detail.DmsWaybillNo;
            var orderId = root.TryGetProperty("orderId", out var oid) ? oid.GetInt32() : detail.DmsOrderId;
            var status = root.TryGetProperty("status", out var st) ? st.GetString() : (detail.DmsRawStatus ?? detail.DmsStatus ?? "Pending");

            var prevWaybillNo = detail.DmsWaybillNo;
            var prevOrderId = detail.DmsOrderId;
            var prevStatus = detail.DmsStatus;
            var prevRawStatus = detail.DmsRawStatus;
            var prevSyncStatus = detail.SyncStatus;
            var prevSyncError = detail.SyncError;
            var prevCourierEmployeeId = detail.CourierEmployeeId;
            var prevCourierFullName = detail.CourierFullName;
            var prevTaskType = detail.TaskType;
            var prevPackageType = detail.PackageType;
            var prevWeight = detail.Weight;
            var prevItemCount = detail.ItemCount;
            var prevTaskStatus = task.Status;
            var prevIsApproved = task.IsApproved;

            if (!string.IsNullOrWhiteSpace(waybillNo) && string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
                detail.DmsWaybillNo = waybillNo;
            else if (!string.IsNullOrWhiteSpace(waybillNo) && !string.Equals(detail.DmsWaybillNo, waybillNo, StringComparison.OrdinalIgnoreCase))
                _logger.LogWarning("DMS returned waybill {ReturnedWaybill} for task {TaskId}, preserving existing {ExistingWaybill}", waybillNo, taskId, detail.DmsWaybillNo);

            detail.DmsOrderId = orderId;
            detail.DmsStatus = status;
            detail.DmsRawStatus = status;
            detail.DmsLastSyncedAt = DateTime.UtcNow;
            detail.SyncStatus = "Synced";
            detail.SyncError = null;

            if (root.TryGetProperty("taskType", out var ttProp) && ttProp.ValueKind == JsonValueKind.String)
            {
                var tt = ttProp.GetString()?.Trim();
                if (!string.IsNullOrWhiteSpace(tt)) detail.TaskType = tt;
            }
            if (root.TryGetProperty("packageType", out var ptProp) && ptProp.ValueKind == JsonValueKind.String)
            {
                var pt = ptProp.GetString()?.Trim();
                if (!string.IsNullOrWhiteSpace(pt)) detail.PackageType = pt;
            }
            if (root.TryGetProperty("weight", out var wtProp) && wtProp.ValueKind == JsonValueKind.String)
            {
                var wt = wtProp.GetString()?.Trim();
                if (!string.IsNullOrWhiteSpace(wt)) detail.Weight = wt;
            }
            if (root.TryGetProperty("itemCount", out var icProp) && icProp.ValueKind == JsonValueKind.Number && icProp.TryGetInt32(out var ic) && ic > 0)
            {
                detail.ItemCount = ic;
            }

            string? drvId = null;
            if (root.TryGetProperty("driverEmployeeId", out var deiProp) && deiProp.ValueKind == JsonValueKind.String)
                drvId = deiProp.GetString();
            else if (root.TryGetProperty("driverId", out var diProp) && diProp.ValueKind == JsonValueKind.String)
                drvId = diProp.GetString();
            else if (root.TryGetProperty("courierEmployeeId", out var ceiProp) && ceiProp.ValueKind == JsonValueKind.String)
                drvId = ceiProp.GetString();

            if (!string.IsNullOrWhiteSpace(drvId))
                detail.CourierEmployeeId = drvId.Trim();

            string? drvName = null;
            if (root.TryGetProperty("driverName", out var dnProp) && dnProp.ValueKind == JsonValueKind.String)
                drvName = dnProp.GetString();
            else if (root.TryGetProperty("courierName", out var cnProp) && cnProp.ValueKind == JsonValueKind.String)
                drvName = cnProp.GetString();
            else if (root.TryGetProperty("courierFullName", out var cfnProp) && cfnProp.ValueKind == JsonValueKind.String)
                drvName = cfnProp.GetString();
            else if (root.TryGetProperty("driverFullName", out var dfnProp) && dfnProp.ValueKind == JsonValueKind.String)
                drvName = dfnProp.GetString();

            if (!string.IsNullOrWhiteSpace(drvName))
                detail.CourierFullName = drvName.Trim();

            User? driverUser = null;
            if (!string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
            {
                driverUser = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.EmployeeNumber == detail.CourierEmployeeId);
                if (driverUser != null && string.IsNullOrWhiteSpace(detail.CourierFullName))
                {
                    detail.CourierFullName = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
                }
            }

            var normStatus = (status ?? "").Trim().ToLowerInvariant();
            if (normStatus == "delivered" || normStatus == "completed")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
                task.UpdatedAt = DateTime.UtcNow;
                task.IsApproved = true;
                if (task.Assignments != null)
                {
                    foreach (var a in task.Assignments)
                    {
                        a.CompletionPercentage = 100;
                    }
                }
            }
            else if (normStatus == "in transit" || normStatus == "out for delivery" || normStatus == "picked up" || normStatus == "assigned" || normStatus == "processing" || normStatus == "for pickup")
            {
                if (task.Status != Backend.Models.Enums.TaskStatus.Completed)
                {
                    task.Status = Backend.Models.Enums.TaskStatus.InProgress;
                    task.UpdatedAt = DateTime.UtcNow;
                }
            }
            else if (normStatus == "cancelled" || normStatus == "canceled")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Cancelled;
                task.UpdatedAt = DateTime.UtcNow;
            }

            // Sync Proof of Delivery (POD) if returned in DMS response
            bool? dmsHasPod = root.TryGetProperty("hasPod", out var hpProp) &&
                              (hpProp.ValueKind == JsonValueKind.True || hpProp.ValueKind == JsonValueKind.False)
                ? hpProp.GetBoolean()
                : null;

            string? podCandidate = null;
            if (root.TryGetProperty("podImage", out var podP) && podP.ValueKind == JsonValueKind.String)
                podCandidate = podP.GetString();
            else if (root.TryGetProperty("podUrl", out var podU) && podU.ValueKind == JsonValueKind.String)
                podCandidate = podU.GetString();
            else if (root.TryGetProperty("potImage", out var potP) && potP.ValueKind == JsonValueKind.String)
                podCandidate = potP.GetString();

            bool podCreated = false;
            TaskAttachment? podAttachment = localPod;
            if (!string.IsNullOrWhiteSpace(podCandidate))
            {
                var existingPod = await _db.TaskAttachments
                    .OrderByDescending(a => a.CreatedAt)
                    .FirstOrDefaultAsync(a => a.TaskId == taskId && a.Description != null && a.Description.Contains("Proof of Delivery"));
                if (existingPod == null)
                {
                    var fn = ExtractFileName(podCandidate, $"POD_{detail.DmsWaybillNo ?? waybillNo ?? taskId.ToString()[..8]}.jpg");
                    var ext = Path.GetExtension(fn);
                    existingPod = new TaskAttachment
                    {
                        Id = Guid.NewGuid(),
                        TaskId = taskId,
                        FileName = fn,
                        FilePath = podCandidate,
                        FileSize = 0,
                        FileType = string.IsNullOrWhiteSpace(ext) ? ".jpg" : ext,
                        Description = "Proof of Delivery (POD) from DMS",
                        UploadedById = task.CreatedById,
                        CreatedAt = DateTime.UtcNow
                    };
                    _db.TaskAttachments.Add(existingPod);
                    podCreated = true;
                }
                podAttachment = existingPod;
            }
            else if (podAttachment == null && dmsHasPod != false)
            {
                podAttachment = await _db.TaskAttachments
                    .AsNoTracking()
                    .Where(a => a.TaskId == taskId && a.Description != null && a.Description.Contains("Proof of Delivery"))
                    .OrderByDescending(a => a.CreatedAt)
                    .FirstOrDefaultAsync();
            }

            // DMS says it holds a POD but sent no image: pull it now so this response already carries podUrl.
            if (podAttachment == null && dmsHasPod == true)
            {
                podAttachment = await GetOrFetchPodAttachmentAsync(taskId, detail.DmsWaybillNo ?? waybillNo, force: true);
            }

            bool hasMaterialChange =
                podCreated ||
                !string.Equals(prevWaybillNo, detail.DmsWaybillNo, StringComparison.Ordinal) ||
                prevOrderId != detail.DmsOrderId ||
                !string.Equals(prevStatus, detail.DmsStatus, StringComparison.Ordinal) ||
                !string.Equals(prevRawStatus, detail.DmsRawStatus, StringComparison.Ordinal) ||
                !string.Equals(prevSyncStatus, detail.SyncStatus, StringComparison.Ordinal) ||
                !string.Equals(prevSyncError, detail.SyncError, StringComparison.Ordinal) ||
                !string.Equals(prevCourierEmployeeId, detail.CourierEmployeeId, StringComparison.Ordinal) ||
                !string.Equals(prevCourierFullName, detail.CourierFullName, StringComparison.Ordinal) ||
                !string.Equals(prevTaskType, detail.TaskType, StringComparison.Ordinal) ||
                !string.Equals(prevPackageType, detail.PackageType, StringComparison.Ordinal) ||
                !string.Equals(prevWeight, detail.Weight, StringComparison.Ordinal) ||
                prevItemCount != detail.ItemCount ||
                prevTaskStatus != task.Status ||
                prevIsApproved != task.IsApproved;

            if (hasMaterialChange)
            {
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();
                _cache?.Remove(DmsPendingOrdersCacheKey);

                await _auditLogService.LogAsync(
                    triggeredByUserId ?? task.CreatedById,
                    AuditActionType.Update,
                    "DeliveryOrder",
                    taskId,
                    null,
                    $"DMS Delivery Order status synchronized: {status} (Waybill: {detail.DmsWaybillNo ?? waybillNo})",
                    "DmsIntegration");
            }

            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                MapToDTO(detail, driverUser, podAttachment), "Delivery status synchronized successfully from DMS");
        }
        catch (Exception ex)
        {
            if (currentStatus == "delivered" || currentStatus == "completed")
            {
                return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Success(
                    MapToDTO(detail), "Delivery order is already delivered");
            }

            var errorMessage = $"Error communicating with DMS: {ex.Message}";
            if (!string.Equals(detail.SyncStatus, "Synced", StringComparison.OrdinalIgnoreCase))
            {
                detail.SyncStatus = "Failed";
                detail.SyncError = errorMessage;
                detail.UpdatedAt = DateTime.UtcNow;
                await _db.SaveChangesAsync();
                _cache?.Remove(DmsPendingOrdersCacheKey);
            }

            _logger.LogError(ex, "Failed to sync DMS status for task {TaskId}", taskId);
            return ApiResponseDTO<TaskDeliveryDetailResponseDTO>.Failure(errorMessage);
        }
    }

    public async Task<ApiResponseDTO<bool>> ProcessStatusUpdateAsync(DmsStatusWebhookDTO dto)
    {
        var incomingDriver = !string.IsNullOrWhiteSpace(dto.DriverId)
            ? dto.DriverId.Trim()
            : (!string.IsNullOrWhiteSpace(dto.DriverEmployeeId)
                ? dto.DriverEmployeeId.Trim()
                : (!string.IsNullOrWhiteSpace(dto.CourierEmployeeId) ? dto.CourierEmployeeId.Trim() : null));

        var incomingDriverName = !string.IsNullOrWhiteSpace(dto.CourierFullName)
            ? dto.CourierFullName.Trim()
            : (!string.IsNullOrWhiteSpace(dto.DriverName) ? dto.DriverName.Trim() : null);

        // Indexed PK/FK lookup by the linked STARS task first, then fall back to the waybill.
        var detail = dto.StarsTaskId != Guid.Empty
            ? await _db.TaskDeliveryDetails.Include(d => d.Task).FirstOrDefaultAsync(d => d.TaskId == dto.StarsTaskId)
            : null;
        detail ??= await _db.TaskDeliveryDetails
            .Include(d => d.Task)
            .OrderByDescending(d => d.CreatedAt)
            .FirstOrDefaultAsync(d => d.DmsWaybillNo == dto.WaybillNo);

        if (detail == null)
        {
            var targetTaskId = dto.StarsTaskId != Guid.Empty ? dto.StarsTaskId : Guid.NewGuid();
            var targetTask = await _db.Tasks.FirstOrDefaultAsync(t => t.Id == targetTaskId);
            if (targetTask == null)
            {
                var creatorId = await _db.Users.Select(u => u.Id).FirstOrDefaultAsync();
                targetTask = new Backend.Models.Task
                {
                    Id = targetTaskId,
                    Title = $"Delivery Tracking {dto.WaybillNo}",
                    Description = $"Delivery order synchronized from DMS (Waybill: {dto.WaybillNo})",
                    PriorityLevel = PriorityLevel.High,
                    Status = Backend.Models.Enums.TaskStatus.InProgress,
                    Classification = TaskClassification.SpecialTask,
                    CreatedById = creatorId,
                    Deadline = DateTime.UtcNow.AddDays(1),
                    CreatedAt = DateTime.UtcNow
                };
                _db.Tasks.Add(targetTask);
                await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
            }

            var initRecipientName = !string.IsNullOrWhiteSpace(dto.RecipientName)
                ? dto.RecipientName.Trim()
                : "Operations Dispatch";
            var initRecipientContact = !string.IsNullOrWhiteSpace(dto.RecipientContact)
                ? dto.RecipientContact.Trim()
                : "09123456789";
            var initDeliveryAddress = !string.IsNullOrWhiteSpace(dto.DeliveryAddress)
                ? dto.DeliveryAddress.Trim()
                : "Metro Manila";
            var initArea = !string.IsNullOrWhiteSpace(dto.Area)
                ? dto.Area.Trim()
                : "Manila";
            var initPackageDesc = !string.IsNullOrWhiteSpace(dto.PackageDescription)
                ? dto.PackageDescription.Trim()
                : targetTask.Title;

            detail = new TaskDeliveryDetail
            {
                TaskId = targetTask.Id,
                RecipientName = initRecipientName,
                RecipientContact = initRecipientContact,
                DeliveryAddress = initDeliveryAddress,
                Area = initArea,
                PackageDescription = initPackageDesc,
                TaskType = !string.IsNullOrWhiteSpace(dto.TaskType) ? dto.TaskType.Trim() : "Standard Delivery",
                PackageType = !string.IsNullOrWhiteSpace(dto.PackageType) ? dto.PackageType.Trim() : "Parcel",
                Weight = !string.IsNullOrWhiteSpace(dto.Weight) ? dto.Weight.Trim() : "—",
                ItemCount = dto.ItemCount.HasValue && dto.ItemCount > 0 ? dto.ItemCount.Value : 1,
                CourierEmployeeId = incomingDriver,
                CourierFullName = incomingDriverName,
                DmsWaybillNo = dto.WaybillNo,
                DmsStatus = dto.DmsStatus ?? dto.Status,
                DmsRawStatus = dto.DmsStatus ?? dto.Status,
                DmsLastSyncedAt = dto.Timestamp.Kind == DateTimeKind.Utc ? dto.Timestamp : dto.Timestamp.ToUniversalTime(),
                DmsFailureReason = dto.FailureReason,
                DmsLatitude = dto.Latitude,
                DmsLongitude = dto.Longitude,
                SyncStatus = "Synced",
                CreatedAt = DateTime.UtcNow
            };
            _db.TaskDeliveryDetails.Add(detail);
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
            detail.Task = targetTask;
        }

        detail.DmsStatus = dto.DmsStatus ?? dto.Status;
        detail.DmsRawStatus = dto.DmsStatus ?? dto.Status;
        detail.DmsLastSyncedAt = dto.Timestamp.Kind == DateTimeKind.Utc ? dto.Timestamp : dto.Timestamp.ToUniversalTime();
        detail.DmsFailureReason = dto.FailureReason;
        detail.DmsLatitude = dto.Latitude;
        detail.DmsLongitude = dto.Longitude;

        // If the webhook from DMS carries real recipient details, update them
        if (!string.IsNullOrWhiteSpace(dto.RecipientName))
            detail.RecipientName = dto.RecipientName.Trim();
        if (!string.IsNullOrWhiteSpace(dto.RecipientContact))
            detail.RecipientContact = dto.RecipientContact.Trim();
        if (!string.IsNullOrWhiteSpace(dto.DeliveryAddress))
            detail.DeliveryAddress = dto.DeliveryAddress.Trim();
        if (!string.IsNullOrWhiteSpace(dto.Area))
            detail.Area = dto.Area.Trim();
        if (!string.IsNullOrWhiteSpace(dto.PackageDescription))
            detail.PackageDescription = dto.PackageDescription.Trim();
        if (!string.IsNullOrWhiteSpace(dto.TaskType))
            detail.TaskType = dto.TaskType.Trim();
        if (!string.IsNullOrWhiteSpace(dto.PackageType))
            detail.PackageType = dto.PackageType.Trim();
        if (!string.IsNullOrWhiteSpace(dto.Weight))
            detail.Weight = dto.Weight.Trim();
        if (dto.ItemCount.HasValue && dto.ItemCount > 0)
            detail.ItemCount = dto.ItemCount.Value;

        if (!IsPlaceholderDriverValue(incomingDriver))
            detail.CourierEmployeeId = incomingDriver;

        if (!IsPlaceholderDriverValue(incomingDriverName, detail.CourierEmployeeId))
            detail.CourierFullName = incomingDriverName;

        Guid? preferredUploaderId = null;
        if (IsPlaceholderDriverValue(detail.CourierFullName, detail.CourierEmployeeId) && !string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
        {
            var empLower = detail.CourierEmployeeId.Trim().ToLowerInvariant();
            var driverUser = await _db.Users
                .AsNoTracking()
                .FirstOrDefaultAsync(u => u.EmployeeNumber != null && u.EmployeeNumber.ToLower() == empLower);
            if (driverUser != null)
            {
                detail.CourierFullName = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
                preferredUploaderId = driverUser.Id;
            }
        }

        detail.UpdatedAt = DateTime.UtcNow;

        // Auto-synchronize Proof of Delivery (POD) if provided in webhook payload
        var podCandidate = !string.IsNullOrWhiteSpace(dto.PodUrl)
            ? dto.PodUrl
            : (!string.IsNullOrWhiteSpace(dto.PodImage) ? dto.PodImage : dto.PotImage);

        if (!string.IsNullOrWhiteSpace(podCandidate))
        {
            await UpsertPodAttachmentAsync(
                detail.TaskId,
                podCandidate,
                dto.WaybillNo,
                preferredUploaderId,
                detail.Task?.CreatedById);
        }

        // Auto-synchronize STARS Task status with DMS status
        var task = detail.Task ?? await _db.Tasks.Include(t => t.Assignments).FirstOrDefaultAsync(t => t.Id == detail.TaskId);
        if (task != null)
        {
            var normStatus = (dto.DmsStatus ?? dto.Status ?? "").Trim().ToLowerInvariant();
            if (normStatus == "delivered" || normStatus == "completed")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
                task.UpdatedAt = DateTime.UtcNow;
                task.IsApproved = true;

                if (task.Assignments != null)
                {
                    foreach (var a in task.Assignments)
                    {
                        a.CompletionPercentage = 100;
                    }
                }

                // Automatically synchronize into DmsDeliveryPerformances for live SLA analytics
                if (!string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
                {
                    var existingPerf = await _db.DmsDeliveryPerformances
                        .FirstOrDefaultAsync(p => p.WaybillNo == detail.DmsWaybillNo);

                    var completedAt = detail.DmsLastSyncedAt ?? DateTime.UtcNow;
                    var slaTarget = task.RevisedDeadline ?? task.Deadline;
                    var isOnTime = completedAt <= slaTarget;
                    var driverId = !IsPlaceholderDriverValue(detail.CourierEmployeeId)
                        ? detail.CourierEmployeeId!.Trim()
                        : (!IsPlaceholderDriverValue(dto.DriverId) ? dto.DriverId!.Trim() : null);
                    var driverName = !IsPlaceholderDriverValue(detail.CourierFullName, driverId)
                        ? detail.CourierFullName!.Trim()
                        : null;

                    if (existingPerf == null)
                    {
                        _db.DmsDeliveryPerformances.Add(new DmsDeliveryPerformance
                        {
                            WaybillNo = detail.DmsWaybillNo,
                            StarsTaskId = detail.TaskId,
                            DriverId = driverId,
                            DriverName = driverName,
                            CompletedAt = completedAt.Kind == DateTimeKind.Utc ? completedAt : completedAt.ToUniversalTime(),
                            SlaTargetAt = slaTarget.Kind == DateTimeKind.Utc ? slaTarget : slaTarget.ToUniversalTime(),
                            IsOnTime = isOnTime,
                            ReceivedAt = DateTime.UtcNow
                        });
                    }
                    else
                    {
                        if (!IsPlaceholderDriverValue(driverId))
                            existingPerf.DriverId = driverId;
                        if (!IsPlaceholderDriverValue(driverName, driverId))
                            existingPerf.DriverName = driverName;
                        existingPerf.CompletedAt = completedAt.Kind == DateTimeKind.Utc ? completedAt : completedAt.ToUniversalTime();
                        existingPerf.SlaTargetAt = slaTarget.Kind == DateTimeKind.Utc ? slaTarget : slaTarget.ToUniversalTime();
                        existingPerf.IsOnTime = isOnTime;
                    }
                }
            }
            else if (normStatus == "in transit" || normStatus == "dispatched" || normStatus == "picked up" || normStatus == "out for delivery" || normStatus == "for pickup" || normStatus == "assigned" || normStatus == "processing")
            {
                if (task.Status != Backend.Models.Enums.TaskStatus.Completed)
                {
                    task.Status = Backend.Models.Enums.TaskStatus.InProgress;
                    task.UpdatedAt = DateTime.UtcNow;
                }
            }
            else if (normStatus == "cancelled" || normStatus == "canceled")
            {
                task.Status = Backend.Models.Enums.TaskStatus.Cancelled;
                task.UpdatedAt = DateTime.UtcNow;
            }

            // Notify Coordinator and Manager
            var notifRecipients = new List<Guid>();
            if (task.CreatedById != Guid.Empty)
                notifRecipients.Add(task.CreatedById);

            // Also find coordinators / managers of the assigned department
            var managersAndCoords = await _db.Users
                .Where(u => u.IsActive && !u.IsDeactivated && (u.Role == UserRole.Manager || u.Role == UserRole.Coordinator))
                .Select(u => u.Id)
                .Take(10)
                .ToListAsync();

            notifRecipients.AddRange(managersAndCoords);
            var distinctRecipients = notifRecipients.Distinct().ToList();

            var notifType = (normStatus == "completed" || normStatus == "delivered")
                ? NotificationType.TaskCompleted
                : NotificationType.TaskUpdated;

            var displayStatus = dto.DmsStatus ?? dto.Status;
            var title = $"Delivery Status: {displayStatus}";
            var message = $"Delivery for task '{task.Title}' (Waybill: {dto.WaybillNo}) updated to '{displayStatus}'"
                + (string.IsNullOrWhiteSpace(dto.FailureReason) ? "." : $". Reason: {dto.FailureReason}");

            await _notificationService.SendBulkNotificationAsync(distinctRecipients, notifType, title, message, task.Id);
        }

        await _db.SaveChangesAsync();

        // The webhook says DMS holds a POD but carried no image (status-only retry): hydrate it from
        // DMS's M2M /pod endpoint now instead of waiting for someone to open the delivery.
        if (string.IsNullOrWhiteSpace(podCandidate) && dto.HasPod == true)
        {
            _cache?.Remove(GetPodMissCacheKey(detail.TaskId));
            await GetOrFetchPodAttachmentAsync(detail.TaskId, detail.DmsWaybillNo ?? dto.WaybillNo, force: true);
        }

        await _auditLogService.LogAsync(
            null,
            AuditActionType.StatusChange,
            "TaskDeliveryDetail",
            detail.Id,
            null,
            $"DMS delivery status sync for waybill {dto.WaybillNo} updated to {dto.DmsStatus ?? dto.Status}",
            "DmsIntegration");

        return ApiResponseDTO<bool>.Success(true, "Status updated successfully");
    }

    public async Task<ApiResponseDTO<int>> ProcessPerformanceBatchAsync(DmsPerformanceBatchDTO batch)
    {
        if (batch.Records == null || batch.Records.Count == 0)
            return ApiResponseDTO<int>.Success(0, "No records to process");

        var waybills = batch.Records
            .Where(r => !string.IsNullOrWhiteSpace(r.WaybillNo))
            .Select(r => r.WaybillNo.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (waybills.Count == 0)
            return ApiResponseDTO<int>.Success(0, "No records to process");

        var existingList = await _db.DmsDeliveryPerformances
            .Where(p => waybills.Contains(p.WaybillNo))
            .ToListAsync();
        var existingByWaybill = existingList
            .GroupBy(p => p.WaybillNo, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var detailsList = await _db.TaskDeliveryDetails
            .Where(d => d.DmsWaybillNo != null && waybills.Contains(d.DmsWaybillNo))
            .ToListAsync();
        var detailsByWaybill = detailsList
            .GroupBy(d => d.DmsWaybillNo!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        int processed = 0;
        foreach (var rec in batch.Records)
        {
            if (string.IsNullOrWhiteSpace(rec.WaybillNo)) continue;
            var waybill = rec.WaybillNo.Trim();
            var completedUtc = rec.CompletedAt.Kind == DateTimeKind.Utc ? rec.CompletedAt : rec.CompletedAt.ToUniversalTime();
            var slaUtc = rec.SlaTargetAt.Kind == DateTimeKind.Utc ? rec.SlaTargetAt : rec.SlaTargetAt.ToUniversalTime();

            var normalizedDriverId = !string.IsNullOrWhiteSpace(rec.DriverId) &&
                                     !string.Equals(rec.DriverId.Trim(), "Field Courier", StringComparison.OrdinalIgnoreCase) &&
                                     !string.Equals(rec.DriverId.Trim(), "Unassigned", StringComparison.OrdinalIgnoreCase)
                ? rec.DriverId.Trim()
                : null;
            var normalizedDriverName = !IsPlaceholderDriverValue(rec.DriverName, normalizedDriverId)
                ? rec.DriverName!.Trim()
                : null;

            if (!existingByWaybill.TryGetValue(waybill, out var existing))
            {
                var entry = new DmsDeliveryPerformance
                {
                    WaybillNo = waybill,
                    StarsTaskId = rec.StarsTaskId != Guid.Empty ? rec.StarsTaskId : null,
                    DriverId = normalizedDriverId,
                    DriverName = normalizedDriverName,
                    CompletedAt = completedUtc,
                    SlaTargetAt = slaUtc,
                    IsOnTime = rec.IsOnTime,
                    ReceivedAt = DateTime.UtcNow
                };
                _db.DmsDeliveryPerformances.Add(entry);
                existingByWaybill[waybill] = entry;
            }
            else
            {
                if (normalizedDriverId != null)
                    existing.DriverId = normalizedDriverId;
                else if (string.Equals(existing.DriverId, "Field Courier", StringComparison.OrdinalIgnoreCase))
                    existing.DriverId = null;

                if (normalizedDriverName != null)
                    existing.DriverName = normalizedDriverName;

                existing.CompletedAt = completedUtc;
                existing.SlaTargetAt = slaUtc;
                existing.IsOnTime = rec.IsOnTime;
                existing.ReceivedAt = DateTime.UtcNow;
            }

            if (detailsByWaybill.TryGetValue(waybill, out var detail))
            {
                if (IsPlaceholderDriverValue(detail.CourierEmployeeId) && normalizedDriverId != null)
                    detail.CourierEmployeeId = normalizedDriverId;
                if (IsPlaceholderDriverValue(detail.CourierFullName, detail.CourierEmployeeId) && normalizedDriverName != null)
                    detail.CourierFullName = normalizedDriverName;
            }

            processed++;
        }

        await _db.SaveChangesAsync();
        _cache?.Remove(DmsPerformanceSummaryCacheKey);

        await _auditLogService.LogAsync(
            null,
            AuditActionType.Upload,
            "DmsDeliveryPerformance",
            null,
            null,
            $"Processed batch of {processed} delivery performance records from DMS",
            "DmsIntegration");

        return ApiResponseDTO<int>.Success(processed, $"Processed {processed} performance records");
    }

    public async Task<ApiResponseDTO<DmsPerformanceSummaryDTO>> GetPerformanceSummaryAsync(string? driverId = null)
    {
        var normalizedFilter = string.IsNullOrWhiteSpace(driverId) ? null : driverId.Trim();
        if (normalizedFilter == null && _cache != null &&
            _cache.TryGetValue(DmsPerformanceSummaryCacheKey, out ApiResponseDTO<DmsPerformanceSummaryDTO>? cachedSummary) &&
            cachedSummary != null)
        {
            return cachedSummary;
        }

        var list = await _db.DmsDeliveryPerformances
            .AsNoTracking()
            .OrderByDescending(p => p.CompletedAt)
            .Take(500)
            .ToListAsync();

        // Also merge delivered / completed items from TaskDeliveryDetails that have a waybill
        // so all existing and live delivered waybills immediately appear in delivery analytics
        var deliveredDetails = await _db.TaskDeliveryDetails
            .AsNoTracking()
            .Where(d => !string.IsNullOrEmpty(d.DmsWaybillNo))
            .Where(d => (d.DmsStatus != null && (
                            d.DmsStatus == "delivered" ||
                            d.DmsStatus == "Delivered" ||
                            d.DmsStatus == "DELIVERED" ||
                            d.DmsStatus == "completed" ||
                            d.DmsStatus == "Completed" ||
                            d.DmsStatus == "COMPLETED")) ||
                        (d.Task != null && d.Task.Status == Backend.Models.Enums.TaskStatus.Completed))
            .OrderByDescending(d => d.DmsLastSyncedAt ?? d.UpdatedAt ?? d.CreatedAt)
            .Take(500)
            .Select(d => new
            {
                d.DmsWaybillNo,
                d.TaskId,
                d.CourierEmployeeId,
                d.CourierFullName,
                d.DmsLastSyncedAt,
                d.UpdatedAt,
                d.CreatedAt,
                TaskRevisedDeadline = d.Task != null ? d.Task.RevisedDeadline : (DateTime?)null,
                TaskDeadline = d.Task != null ? d.Task.Deadline : (DateTime?)null
            })
            .ToListAsync();

        var existingWaybills = new HashSet<string>(list.Select(p => p.WaybillNo), StringComparer.OrdinalIgnoreCase);

        foreach (var d in deliveredDetails)
        {
            if (string.IsNullOrWhiteSpace(d.DmsWaybillNo)) continue;
            if (existingWaybills.Contains(d.DmsWaybillNo)) continue;

            var dDriverId = !string.IsNullOrWhiteSpace(d.CourierEmployeeId) &&
                            !string.Equals(d.CourierEmployeeId.Trim(), "Field Courier", StringComparison.OrdinalIgnoreCase) &&
                            !string.Equals(d.CourierEmployeeId.Trim(), "Unassigned", StringComparison.OrdinalIgnoreCase)
                ? d.CourierEmployeeId.Trim()
                : null;
            var dDriverName = !IsPlaceholderDriverValue(d.CourierFullName, dDriverId)
                ? d.CourierFullName!.Trim()
                : null;

            var completedAt = d.DmsLastSyncedAt ?? d.UpdatedAt ?? d.CreatedAt;
            var slaTarget = d.TaskRevisedDeadline ?? d.TaskDeadline ?? d.CreatedAt.AddHours(24);
            var isOnTime = completedAt <= slaTarget;

            list.Add(new DmsDeliveryPerformance
            {
                WaybillNo = d.DmsWaybillNo,
                StarsTaskId = d.TaskId,
                DriverId = dDriverId,
                DriverName = dDriverName,
                CompletedAt = completedAt,
                SlaTargetAt = slaTarget,
                IsOnTime = isOnTime,
                ReceivedAt = d.CreatedAt
            });
            existingWaybills.Add(d.DmsWaybillNo);
        }

        var detailsByWaybill = deliveredDetails
            .Where(d => !string.IsNullOrWhiteSpace(d.DmsWaybillNo))
            .GroupBy(d => d.DmsWaybillNo!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var missingWaybills = list
            .Select(p => p.WaybillNo)
            .Where(w => !string.IsNullOrWhiteSpace(w) && !detailsByWaybill.ContainsKey(w))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        if (missingWaybills.Count > 0)
        {
            var extraDetails = await _db.TaskDeliveryDetails
                .AsNoTracking()
                .Where(d => d.DmsWaybillNo != null && missingWaybills.Contains(d.DmsWaybillNo))
                .Select(d => new
                {
                    d.DmsWaybillNo,
                    d.TaskId,
                    d.CourierEmployeeId,
                    d.CourierFullName,
                    d.DmsLastSyncedAt,
                    d.UpdatedAt,
                    d.CreatedAt,
                    TaskRevisedDeadline = (DateTime?)null,
                    TaskDeadline = (DateTime?)null
                })
                .ToListAsync();

            foreach (var d in extraDetails)
            {
                if (!string.IsNullOrWhiteSpace(d.DmsWaybillNo) && !detailsByWaybill.ContainsKey(d.DmsWaybillNo))
                    detailsByWaybill[d.DmsWaybillNo] = d;
            }
        }

        if (normalizedFilter != null)
        {
            list = list.Where(p =>
                (!string.IsNullOrWhiteSpace(p.DriverId) && string.Equals(p.DriverId.Trim(), normalizedFilter, StringComparison.OrdinalIgnoreCase)) ||
                (detailsByWaybill.TryGetValue(p.WaybillNo, out var md) &&
                 !string.IsNullOrWhiteSpace(md.CourierEmployeeId) &&
                 string.Equals(md.CourierEmployeeId.Trim(), normalizedFilter, StringComparison.OrdinalIgnoreCase)))
                .ToList();
        }

        list = list.OrderByDescending(p => p.CompletedAt).ToList();

        var total = list.Count;
        var onTime = list.Count(p => p.IsOnTime);
        var late = total - onTime;
        var pct = total > 0 ? Math.Round((double)onTime / total * 100, 2) : 100.0;

        // Resolve all candidate driver IDs (including extraDetails) in a single case-insensitive batch query
        var normalizedDriverIds = list
            .Select(p => p.DriverId)
            .Concat(detailsByWaybill.Values.Select(d => d.CourierEmployeeId))
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id!.Trim().ToLowerInvariant())
            .Distinct()
            .ToList();

        var driverUsers = normalizedDriverIds.Count > 0
            ? await _db.Users
                .AsNoTracking()
                .Where(u => u.EmployeeNumber != null && normalizedDriverIds.Contains(u.EmployeeNumber.ToLower()))
                .Select(u => new
                {
                    u.EmployeeNumber,
                    u.FirstName,
                    u.LastName,
                    u.IsActive,
                    u.IsDeactivated
                })
                .ToListAsync()
            : [];

        var driverDict = driverUsers
            .Where(u => !string.IsNullOrWhiteSpace(u.EmployeeNumber))
            .GroupBy(u => u.EmployeeNumber!.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var records = list.Select(p =>
        {
            string? driverName = null;
            bool? driverIsActive = null;

            var cleanDriverId = !string.IsNullOrWhiteSpace(p.DriverId) &&
                                !string.Equals(p.DriverId.Trim(), "Field Courier", StringComparison.OrdinalIgnoreCase) &&
                                !string.Equals(p.DriverId.Trim(), "Unassigned", StringComparison.OrdinalIgnoreCase)
                ? p.DriverId.Trim()
                : null;

            detailsByWaybill.TryGetValue(p.WaybillNo, out var matchedDetail);
            var detailEmpId = matchedDetail != null && !string.IsNullOrWhiteSpace(matchedDetail.CourierEmployeeId)
                ? matchedDetail.CourierEmployeeId.Trim()
                : null;

            // Priority 1: Matched STARS Users full name
            if (cleanDriverId != null && driverDict.TryGetValue(cleanDriverId, out var u))
            {
                driverName = $"{u.FirstName} {u.LastName}".Trim();
                driverIsActive = u.IsActive && !u.IsDeactivated;
            }
            else if (detailEmpId != null && driverDict.TryGetValue(detailEmpId, out var cu))
            {
                driverName = $"{cu.FirstName} {cu.LastName}".Trim();
                driverIsActive = cu.IsActive && !cu.IsDeactivated;
            }
            // Priority 2: Persisted DmsDeliveryPerformance.DriverName (non-placeholder)
            else if (!IsPlaceholderDriverValue(p.DriverName, cleanDriverId))
            {
                driverName = p.DriverName!.Trim();
            }
            // Priority 3: Persisted TaskDeliveryDetail.CourierFullName (non-placeholder)
            else if (matchedDetail != null && !IsPlaceholderDriverValue(matchedDetail.CourierFullName, detailEmpId))
            {
                driverName = matchedDetail.CourierFullName!.Trim();
            }
            // Priority 4: DriverId if present; otherwise "Unassigned"
            else if (cleanDriverId != null)
            {
                driverName = cleanDriverId;
            }
            else if (detailEmpId != null)
            {
                driverName = detailEmpId;
            }
            else
            {
                driverName = "Unassigned";
            }

            return new DmsPerformanceRecordDTO
            {
                WaybillNo = p.WaybillNo,
                StarsTaskId = p.StarsTaskId ?? Guid.Empty,
                DriverId = cleanDriverId ?? detailEmpId,
                DriverName = driverName,
                DriverIsActive = driverIsActive,
                CompletedAt = p.CompletedAt,
                SlaTargetAt = p.SlaTargetAt,
                IsOnTime = p.IsOnTime
            };
        }).ToList();

        var dto = new DmsPerformanceSummaryDTO
        {
            TotalDeliveries = total,
            OnTimeCount = onTime,
            LateCount = late,
            OnTimePercentage = pct,
            DriverFilter = normalizedFilter,
            Records = records
        };

        var result = ApiResponseDTO<DmsPerformanceSummaryDTO>.Success(dto);
        if (normalizedFilter == null)
        {
            _cache?.Set(DmsPerformanceSummaryCacheKey, result, TimeSpan.FromSeconds(15));
        }

        return result;
    }

    public async Task<ApiResponseDTO<List<DmsDeliveryItemDTO>>> GetAllDeliveriesAsync()
    {
        var details = await _db.TaskDeliveryDetails
            .AsNoTracking()
            .Where(d => !_db.TaskFomsLiquidationDetails.Any(l => l.TaskId == d.TaskId) &&
                        (d.Task == null || d.Task.Title == null ||
                         (!d.Task.Title.StartsWith("[Liquidation Correction]") &&
                          !d.Task.Title.StartsWith("[FOMS Endorsement]") &&
                          !d.Task.Title.StartsWith("[Collection Follow-up]"))))
            .OrderByDescending(d => d.CreatedAt)
            .ThenByDescending(d => d.Task != null ? d.Task.CreatedAt : d.CreatedAt)
            .ThenByDescending(d => d.DmsOrderId ?? 0)
            .Select(d => new
            {
                d.TaskId,
                TaskTitle = d.Task != null ? d.Task.Title : null,
                TaskNumber = d.Task != null ? d.Task.TaskNumber : null,
                TaskDeadline = d.Task != null ? d.Task.Deadline : (DateTime?)null,
                TaskRevisedDeadline = d.Task != null ? d.Task.RevisedDeadline : (DateTime?)null,
                d.RecipientName,
                d.RecipientContact,
                d.DeliveryAddress,
                d.Area,
                d.PackageDescription,
                d.SenderAddress,
                d.SpecialInstructions,
                d.CourierEmployeeId,
                d.CourierFullName,
                d.DmsWaybillNo,
                d.DmsOrderId,
                d.DmsStatus,
                d.DmsRawStatus,
                d.DmsLastSyncedAt,
                d.DmsFailureReason,
                d.DmsLatitude,
                d.DmsLongitude,
                d.SyncStatus,
                d.CreatedAt,
                d.UpdatedAt,
                d.TaskType,
                d.PackageType,
                d.Weight,
                d.ItemCount
            })
            .ToListAsync();

        var courierIdsLower = details
            .Select(d => d.CourierEmployeeId)
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id!.Trim().ToLowerInvariant())
            .Distinct()
            .ToList();

        var taskIds = details.Select(d => d.TaskId).ToList();

        var driverUsers = courierIdsLower.Count > 0
            ? await _db.Users
                .AsNoTracking()
                .Where(u => u.EmployeeNumber != null && courierIdsLower.Contains(u.EmployeeNumber.ToLower()))
                .Select(u => new User
                {
                    EmployeeNumber = u.EmployeeNumber,
                    FirstName = u.FirstName,
                    LastName = u.LastName,
                    IsActive = u.IsActive,
                    IsDeactivated = u.IsDeactivated
                })
                .ToListAsync()
            : new List<User>();
        var driverDict = driverUsers
            .Where(u => !string.IsNullOrWhiteSpace(u.EmployeeNumber))
            .GroupBy(u => u.EmployeeNumber!, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);

        var podAttachments = taskIds.Count > 0
            ? await _db.TaskAttachments
                .AsNoTracking()
                .Where(a => taskIds.Contains(a.TaskId) && a.Description != null && a.Description.Contains("Proof of Delivery"))
                .Select(a => new { a.TaskId, a.FileName, a.CreatedAt, a.UploadedById })
                .ToListAsync()
            : new();
        var podDict = podAttachments
            .GroupBy(a => a.TaskId)
            .ToDictionary(g => g.Key, g => g.OrderByDescending(a => a.CreatedAt).First());

        var list = details.Select(d =>
        {
            string? courierFullName = null;
            bool? courierIsActive = null;

            if (!string.IsNullOrWhiteSpace(d.CourierEmployeeId) && driverDict.TryGetValue(d.CourierEmployeeId.Trim(), out var u))
            {
                courierFullName = $"{u.FirstName} {u.LastName}".Trim();
                courierIsActive = u.IsActive && !u.IsDeactivated;
            }
            else if (!IsPlaceholderDriverValue(d.CourierFullName, d.CourierEmployeeId))
            {
                courierFullName = d.CourierFullName!.Trim();
                courierIsActive = null;
            }
            else if (string.IsNullOrWhiteSpace(d.CourierEmployeeId))
            {
                courierFullName = "Unassigned";
                courierIsActive = null;
            }
            else
            {
                courierFullName = d.CourierEmployeeId;
                courierIsActive = null;
            }

            string? podUrl = null;
            DateTime? podUploadedAt = null;
            string? podFileName = null;
            string? podUploadedBy = null;
            if (podDict.TryGetValue(d.TaskId, out var pod))
            {
                podUrl = $"/api/dms-integration/tasks/{d.TaskId}/pod/download?inline=true";
                podUploadedAt = pod.CreatedAt;
                podFileName = pod.FileName;
                podUploadedBy = !IsPlaceholderDriverValue(courierFullName, d.CourierEmployeeId)
                    ? courierFullName
                    : null;
            }

            var taskDeadline = d.TaskRevisedDeadline ?? d.TaskDeadline;

            return new DmsDeliveryItemDTO
            {
                TaskId = d.TaskId,
                TaskTitle = d.TaskTitle ?? "Delivery Task",
                TaskNumber = d.TaskNumber,
                TaskReferenceNumber = d.TaskNumber,
                RecipientName = d.RecipientName,
                RecipientContact = d.RecipientContact,
                DeliveryAddress = d.DeliveryAddress,
                Area = d.Area,
                PackageDescription = d.PackageDescription,
                SenderAddress = d.SenderAddress,
                SpecialInstructions = d.SpecialInstructions,
                CourierEmployeeId = d.CourierEmployeeId,
                CourierFullName = courierFullName,
                CourierIsActive = courierIsActive,
                PodUrl = podUrl,
                PodUploadedAt = podUploadedAt,
                PodFileName = podFileName,
                PodUploadedBy = podUploadedBy,
                DmsWaybillNo = d.DmsWaybillNo,
                DmsOrderId = d.DmsOrderId,
                DmsStatus = d.DmsStatus ?? "Pending",
                DmsRawStatus = d.DmsRawStatus ?? d.DmsStatus ?? "Pending",
                DmsLastSyncedAt = d.DmsLastSyncedAt,
                DmsFailureReason = d.DmsFailureReason,
                DmsLatitude = (double?)d.DmsLatitude,
                DmsLongitude = (double?)d.DmsLongitude,
                SyncStatus = d.SyncStatus ?? "Synced",
                CreatedAt = d.CreatedAt,
                UpdatedAt = d.UpdatedAt,
                ExpectedDelivery = taskDeadline,
                ExpectedDeliveryDate = taskDeadline.HasValue ? taskDeadline.Value.ToString("yyyy-MM-dd") : null,
                TaskType = !string.IsNullOrWhiteSpace(d.TaskType) ? d.TaskType : "Standard Delivery",
                PackageType = !string.IsNullOrWhiteSpace(d.PackageType) ? d.PackageType : "Parcel",
                Weight = !string.IsNullOrWhiteSpace(d.Weight) ? d.Weight : "—",
                ItemCount = d.ItemCount.HasValue && d.ItemCount.Value > 0 ? d.ItemCount.Value : 1,
            };
        }).ToList();

        // Waybill is authoritative (DMS order IDs are reused after a reseed); OrderId only
        // dedups when one side has no waybill. Same rule as GetPendingOrdersAsync.
        var existingWaybills = new HashSet<string>(
            list.Where(x => !string.IsNullOrWhiteSpace(x.DmsWaybillNo)).Select(x => x.DmsWaybillNo!.Trim()),
            StringComparer.OrdinalIgnoreCase);
        var existingWaybilllessOrderIds = new HashSet<int>(
            list.Where(x => x.DmsOrderId.HasValue && string.IsNullOrWhiteSpace(x.DmsWaybillNo)).Select(x => x.DmsOrderId!.Value));
        var existingAllOrderIds = new HashSet<int>(
            list.Where(x => x.DmsOrderId.HasValue).Select(x => x.DmsOrderId!.Value));
        var existingTaskIds = new HashSet<Guid>(
            list.Where(x => x.TaskId != Guid.Empty).Select(x => x.TaskId));

        // Pre-fetch candidate [Pre-Delivery] tasks once for both pending-order matching and unlinked task augmentation
        var preDeliveryTasks = await _db.Tasks
            .AsNoTracking()
            .Where(t => t.Title.StartsWith("[Pre-Delivery]") || (t.Description != null && t.Description.Contains("Pre-delivery")))
            .Select(t => new
            {
                t.Id,
                t.Title,
                t.Description,
                t.TaskNumber,
                t.Status,
                t.CreatedAt,
                t.Deadline,
                t.RevisedDeadline
            })
            .ToListAsync();

        // 1. Augment with active pre-delivery orders from DMS so all shipments appear in Delivery Summary
        try
        {
            ApiResponseDTO<List<DmsPendingOrderDTO>>? pendingRes = null;
            if (_cache != null && _cache.TryGetValue(DmsPendingOrdersCacheKey, out ApiResponseDTO<List<DmsPendingOrderDTO>>? cachedPending))
            {
                pendingRes = cachedPending;
            }
            else
            {
                var pendingTask = GetPendingOrdersAsync();
                var completed = await System.Threading.Tasks.Task.WhenAny(pendingTask, System.Threading.Tasks.Task.Delay(TimeSpan.FromSeconds(4)));
                if (completed == pendingTask)
                {
                    pendingRes = await pendingTask;
                    if (pendingRes.IsSuccess)
                        _cache?.Set(DmsPendingOrdersCacheKey, pendingRes, DmsPendingOrdersTtl);
                }
                else
                {
                    _logger.LogWarning("GetPendingOrdersAsync timed out after 4s in GetAllDeliveriesAsync; using local records.");
                }
            }

            if (pendingRes != null && pendingRes.IsSuccess && pendingRes.Data != null && pendingRes.Data.Count > 0)
            {
                var pendingOrders = pendingRes.Data;
                var pendingWaybills = pendingOrders
                    .Select(o => o.WaybillNo)
                    .Where(w => !string.IsNullOrWhiteSpace(w))
                    .Distinct()
                    .ToList();

                var matchingTasks = preDeliveryTasks
                    .Where(t => pendingWaybills.Any(w =>
                        (!string.IsNullOrEmpty(t.Title) && t.Title.Contains(w, StringComparison.OrdinalIgnoreCase)) ||
                        (!string.IsNullOrEmpty(t.Description) && t.Description.Contains(w, StringComparison.OrdinalIgnoreCase))))
                    .ToList();

                // Batch resolve drivers from pending orders if unmapped in driverDict
                var pendingDriverIds = pendingOrders
                    .Select(o => o.DriverEmployeeId)
                    .Where(id => !string.IsNullOrWhiteSpace(id) && !driverDict.ContainsKey(id))
                    .Distinct()
                    .ToList();

                if (pendingDriverIds.Count > 0)
                {
                    var extraDrivers = await _db.Users
                        .AsNoTracking()
                        .Where(u => pendingDriverIds.Contains(u.EmployeeNumber))
                        .ToListAsync();
                    foreach (var ed in extraDrivers)
                    {
                        if (!string.IsNullOrWhiteSpace(ed.EmployeeNumber) && !driverDict.ContainsKey(ed.EmployeeNumber))
                        {
                            driverDict[ed.EmployeeNumber] = ed;
                        }
                    }
                }

                foreach (var order in pendingOrders)
                {
                    var orderHasWaybill = !string.IsNullOrWhiteSpace(order.WaybillNo);
                    if (orderHasWaybill
                        ? existingWaybills.Contains(order.WaybillNo!.Trim()) || existingWaybilllessOrderIds.Contains(order.OrderId)
                        : existingAllOrderIds.Contains(order.OrderId)) continue;

                    var matchedTask = matchingTasks.FirstOrDefault(t =>
                        !string.IsNullOrWhiteSpace(order.WaybillNo) &&
                        (t.Title.Contains(order.WaybillNo) || t.Description.Contains(order.WaybillNo)));

                    string? courierName = !string.IsNullOrWhiteSpace(order.CourierFullName)
                        ? order.CourierFullName.Trim()
                        : (!string.IsNullOrWhiteSpace(order.DriverName) ? order.DriverName.Trim() : null);

                    bool? courierActive = order.DriverIsActive;

                    if (string.IsNullOrWhiteSpace(courierName) && !string.IsNullOrWhiteSpace(order.DriverEmployeeId))
                    {
                        if (driverDict.TryGetValue(order.DriverEmployeeId, out var u))
                        {
                            courierName = $"{u.FirstName} {u.LastName}".Trim();
                            courierActive = u.IsActive && !u.IsDeactivated;
                        }
                    }

                    DateTime createdAt = order.OrderDate != default ? order.OrderDate : DateTime.UtcNow;
                    DateTime? expDel = order.ExpectedDelivery != default ? order.ExpectedDelivery : null;

                    var item = new DmsDeliveryItemDTO
                    {
                        TaskId = matchedTask?.Id ?? Guid.Empty,
                        TaskTitle = matchedTask?.Title ?? $"[Pre-Delivery] Delivery to {order.RecipientName} - Waybill {order.WaybillNo}",
                        TaskNumber = matchedTask?.TaskNumber,
                        TaskReferenceNumber = matchedTask?.TaskNumber,
                        RecipientName = order.RecipientName,
                        RecipientContact = order.RecipientContact,
                        DeliveryAddress = order.RecipientAddress,
                        Area = order.Area,
                        PackageDescription = order.PackageDescription,
                        SenderAddress = order.SenderAddress,
                        SpecialInstructions = order.SpecialInstructions,
                        CourierEmployeeId = order.DriverEmployeeId,
                        CourierFullName = courierName,
                        CourierIsActive = courierActive,
                        DmsWaybillNo = order.WaybillNo,
                        DmsOrderId = order.OrderId,
                        DmsStatus = string.IsNullOrWhiteSpace(order.Status) ? "Pending" : order.Status,
                        DmsRawStatus = order.Status ?? "Pending",
                        SyncStatus = "Synced",
                        CreatedAt = createdAt,
                        ExpectedDelivery = matchedTask?.RevisedDeadline ?? matchedTask?.Deadline ?? expDel,
                        ExpectedDeliveryDate = order.ExpectedDeliveryDate ?? (expDel.HasValue ? expDel.Value.ToString("yyyy-MM-dd") : null),
                        TaskType = !string.IsNullOrWhiteSpace(order.TaskType) ? order.TaskType : "Standard Delivery",
                        PackageType = !string.IsNullOrWhiteSpace(order.PackageType) ? order.PackageType : "Parcel",
                        Weight = !string.IsNullOrWhiteSpace(order.Weight) ? order.Weight : "—",
                        ItemCount = order.ItemCount > 0 ? order.ItemCount : 1,
                    };

                    list.Add(item);
                    if (orderHasWaybill) existingWaybills.Add(order.WaybillNo!.Trim());
                    else existingWaybilllessOrderIds.Add(order.OrderId);
                    existingAllOrderIds.Add(order.OrderId);
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to augment deliveries with pending DMS orders in GetAllDeliveriesAsync");
        }

        // 2. Augment with any existing operational pre-delivery tasks in STARS that lack TaskDeliveryDetail rows
        try
        {
            var deliveryTasks = preDeliveryTasks
                .Where(t => !existingTaskIds.Contains(t.Id) &&
                            (t.Title.StartsWith("[Pre-Delivery]") || (t.Description != null && t.Description.Contains("Pre-delivery operational validation"))))
                .ToList();

            foreach (var task in deliveryTasks)
            {
                string? waybill = null;
                var wbMatch = System.Text.RegularExpressions.Regex.Match(task.Title, @"Waybill\s+([A-Za-z0-9\-_]+)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                if (wbMatch.Success) waybill = wbMatch.Groups[1].Value.Trim();

                if (!string.IsNullOrEmpty(waybill) && existingWaybills.Contains(waybill)) continue;

                string recipient = "Operations Dispatch";
                var recMatch = System.Text.RegularExpressions.Regex.Match(task.Title, @"Delivery to\s+([^\-]+)\s+-", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
                if (recMatch.Success) recipient = recMatch.Groups[1].Value.Trim();

                var item = new DmsDeliveryItemDTO
                {
                    TaskId = task.Id,
                    TaskTitle = task.Title,
                    TaskNumber = task.TaskNumber,
                    TaskReferenceNumber = task.TaskNumber,
                    RecipientName = recipient,
                    RecipientContact = "—",
                    DeliveryAddress = "Metro Manila",
                    PackageDescription = task.Title,
                    DmsWaybillNo = waybill,
                    DmsStatus = task.Status == Backend.Models.Enums.TaskStatus.Completed ? "Delivered" : "In Transit",
                    DmsRawStatus = task.Status == Backend.Models.Enums.TaskStatus.Completed ? "Delivered" : "In Transit",
                    SyncStatus = "Synced",
                    CreatedAt = task.CreatedAt,
                    ExpectedDelivery = task.RevisedDeadline ?? task.Deadline,
                    ExpectedDeliveryDate = (task.RevisedDeadline ?? task.Deadline).ToString("yyyy-MM-dd"),
                    TaskType = "Standard Delivery",
                    PackageType = "Parcel",
                    Weight = "—",
                    ItemCount = 1,
                };

                list.Add(item);
                if (!string.IsNullOrEmpty(waybill)) existingWaybills.Add(waybill);
                existingTaskIds.Add(task.Id);
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to augment deliveries with operational tasks in GetAllDeliveriesAsync");
        }

        list = list
            .OrderByDescending(d => d.CreatedAt)
            .ThenByDescending(d => d.DmsOrderId ?? 0)
            .ToList();

        return ApiResponseDTO<List<DmsDeliveryItemDTO>>.Success(list);
    }

    public async Task<ApiResponseDTO<List<DmsPendingOrderDTO>>> GetPendingOrdersAsync()
    {
        if (!IsConfigured)
        {
            return ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(new List<DmsPendingOrderDTO>());
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(
                HttpMethod.Get, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/pending-orders");
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
            var response = await client.SendAsync(request, cts.Token);
            if (!response.IsSuccessStatusCode)
            {
                return ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(new List<DmsPendingOrderDTO>());
            }

            var orders = await response.Content.ReadFromJsonAsync<List<DmsPendingOrderDTO>>() ?? new List<DmsPendingOrderDTO>();

            var candidateOrders = orders
                .Where(o => o != null && !IsMockOrder(o))
                .ToList();

            if (candidateOrders.Count == 0)
            {
                return ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(new List<DmsPendingOrderDTO>());
            }

            // Exclude orders that already have an operational task created in STARS
            var incomingOrderIds = candidateOrders
                .Where(o => o.OrderId > 0)
                .Select(o => o.OrderId)
                .Distinct()
                .ToList();

            var incomingWaybillsLower = candidateOrders
                .Where(o => !string.IsNullOrWhiteSpace(o.WaybillNo))
                .Select(o => o.WaybillNo!.Trim().ToLowerInvariant())
                .Distinct()
                .ToList();

            // Waybill is authoritative: DMS order IDs are reused after a reseed, so a matching
            // OrderId only counts as "already linked" when one side has no waybill.
            var linkedWaybills = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var linkedWaybilllessOrderIds = new HashSet<int>();
            var linkedAllOrderIds = new HashSet<int>();

            if (incomingOrderIds.Count > 0 || incomingWaybillsLower.Count > 0)
            {
                var linkedDetails = await _db.TaskDeliveryDetails
                    .AsNoTracking()
                    .Where(d =>
                        (d.DmsOrderId.HasValue && incomingOrderIds.Contains(d.DmsOrderId.Value)) ||
                        (!string.IsNullOrWhiteSpace(d.DmsWaybillNo) && incomingWaybillsLower.Contains(d.DmsWaybillNo.Trim().ToLower())))
                    .Select(d => new { d.DmsOrderId, d.DmsWaybillNo })
                    .ToListAsync();

                foreach (var d in linkedDetails)
                {
                    var hasWaybill = !string.IsNullOrWhiteSpace(d.DmsWaybillNo);
                    if (hasWaybill)
                        linkedWaybills.Add(d.DmsWaybillNo!.Trim());
                    if (d.DmsOrderId.HasValue)
                    {
                        linkedAllOrderIds.Add(d.DmsOrderId.Value);
                        if (!hasWaybill)
                            linkedWaybilllessOrderIds.Add(d.DmsOrderId.Value);
                    }
                }
            }

            var pending = candidateOrders
                .Where(o => string.IsNullOrWhiteSpace(o.WaybillNo)
                    ? !linkedAllOrderIds.Contains(o.OrderId)
                    : !linkedWaybills.Contains(o.WaybillNo.Trim()) && !linkedWaybilllessOrderIds.Contains(o.OrderId))
                .ToList();

            var allHaveCreatedAt = pending.Count > 0 && pending.All(o => o.CreatedAt.HasValue && o.CreatedAt.Value != default);
            pending = (allHaveCreatedAt
                ? pending
                    .OrderByDescending(o => NormalizeToUtc(o.CreatedAt!.Value))
                    .ThenByDescending(o => o.OrderId)
                    .ThenByDescending(o => o.OrderDate != default ? NormalizeToUtc(o.OrderDate) : DateTime.MinValue)
                    .ThenByDescending(o => o.WaybillNo ?? string.Empty, StringComparer.OrdinalIgnoreCase)
                : pending
                    .OrderByDescending(o => o.OrderId)
                    .ThenByDescending(o => o.CreatedAt.HasValue && o.CreatedAt.Value != default
                        ? NormalizeToUtc(o.CreatedAt.Value)
                        : (o.OrderDate != default ? NormalizeToUtc(o.OrderDate) : DateTime.MinValue))
                    .ThenByDescending(o => o.WaybillNo ?? string.Empty, StringComparer.OrdinalIgnoreCase))
                .ToList();

            // Normalize driver identification and date-only deadlines
            var driverIdsLower = pending
                .Select(o => o.DriverEmployeeId ?? o.DriverId)
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id!.Trim().ToLowerInvariant())
                .Distinct()
                .ToList();

            var driverDict = new Dictionary<string, (string FullName, bool IsActive)>(StringComparer.OrdinalIgnoreCase);
            if (driverIdsLower.Count > 0)
            {
                var driverUsers = await _db.Users
                    .AsNoTracking()
                    .Where(u => u.EmployeeNumber != null && driverIdsLower.Contains(u.EmployeeNumber.ToLower()))
                    .Select(u => new
                    {
                        u.EmployeeNumber,
                        u.FirstName,
                        u.LastName,
                        u.IsActive,
                        u.IsDeactivated
                    })
                    .ToListAsync();

                foreach (var u in driverUsers)
                {
                    if (!string.IsNullOrWhiteSpace(u.EmployeeNumber))
                    {
                        driverDict.TryAdd(
                            u.EmployeeNumber.Trim(),
                            ($"{u.FirstName} {u.LastName}".Trim(), u.IsActive && !u.IsDeactivated));
                    }
                }
            }

            foreach (var order in pending)
            {
                // Normalize date-only deadline to UTC midnight
                if (order.ExpectedDelivery != default)
                {
                    order.ExpectedDelivery = DateTime.SpecifyKind(order.ExpectedDelivery.Date, DateTimeKind.Utc);
                    order.ExpectedDeliveryDate = order.ExpectedDelivery.ToString("yyyy-MM-dd");
                }
                if (order.CreatedAt.HasValue && order.CreatedAt.Value != default)
                {
                    order.CreatedAt = NormalizeToUtc(order.CreatedAt.Value);
                }
                if (order.OrderDate != default)
                {
                    order.OrderDate = NormalizeToUtc(order.OrderDate);
                }
                if (order.CreatedAt.HasValue && order.CreatedAt.Value != default &&
                    (order.OrderDate == default ||
                     (order.OrderDate.TimeOfDay == TimeSpan.Zero && order.OrderDate.Date == order.CreatedAt.Value.Date)))
                {
                    order.OrderDate = order.CreatedAt.Value;
                }

                // Driver mapping using employee ID as primary key
                var driverEmpId = (!string.IsNullOrWhiteSpace(order.DriverEmployeeId) ? order.DriverEmployeeId : order.DriverId)?.Trim();
                if (!string.IsNullOrWhiteSpace(driverEmpId))
                {
                    order.DriverEmployeeId = driverEmpId;
                    order.DriverId = driverEmpId;

                    if (driverDict.TryGetValue(driverEmpId, out var u))
                    {
                        order.DriverName = u.FullName;
                        order.DriverIsActive = u.IsActive;
                    }
                    else if (!string.IsNullOrWhiteSpace(order.DriverName) && !string.Equals(order.DriverName.Trim(), driverEmpId, StringComparison.OrdinalIgnoreCase))
                    {
                        // Preserve DMS driverName/CourierFullName if provided in payload and not just an echo of driverEmpId
                        order.DriverName = order.DriverName.Trim();
                        order.DriverIsActive = null;
                    }
                    else
                    {
                        // Fallback to employee ID alone when user name is not found in STARS
                        order.DriverName = driverEmpId;
                        order.DriverIsActive = null;
                    }
                }
                else
                {
                    if (!string.IsNullOrWhiteSpace(order.DriverName) && !order.DriverName.Trim().Equals("Unassigned", StringComparison.OrdinalIgnoreCase))
                    {
                        order.DriverEmployeeId = null;
                        order.DriverId = null;
                        order.DriverName = order.DriverName.Trim();
                        order.DriverIsActive = null;
                    }
                    else
                    {
                        order.DriverEmployeeId = null;
                        order.DriverId = null;
                        order.DriverName = "Unassigned";
                        order.DriverIsActive = null;
                    }
                }
            }

            return ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(pending);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to retrieve pending orders from DMS");
            return ApiResponseDTO<List<DmsPendingOrderDTO>>.Success(new List<DmsPendingOrderDTO>());
        }
    }

    private static readonly Regex MockOrderRegex = new(
        @"\b(mock|sample|dummy|test\s*order|test\s*recipient|dummy\s*data)\b",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static bool IsMockOrder(DmsPendingOrderDTO o)
    {
        if (o == null) return false;
        return MockOrderRegex.IsMatch(o.RecipientName ?? "") ||
               MockOrderRegex.IsMatch(o.ClientName ?? "") ||
               MockOrderRegex.IsMatch(o.WaybillNo ?? "") ||
               MockOrderRegex.IsMatch(o.PackageDescription ?? "") ||
               MockOrderRegex.IsMatch(o.SpecialInstructions ?? "");
    }

    private static TaskDeliveryDetailResponseDTO MapToDTO(
        TaskDeliveryDetail d,
        User? driverUser = null,
        TaskAttachment? podAttachment = null)
    {
        string? courierFullName = null;
        bool? courierIsActive = null;

        if (driverUser != null)
        {
            courierFullName = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
            courierIsActive = driverUser.IsActive && !driverUser.IsDeactivated;
        }
        else if (!string.IsNullOrWhiteSpace(d.CourierFullName))
        {
            courierFullName = d.CourierFullName.Trim();
            courierIsActive = null;
        }
        else if (string.IsNullOrWhiteSpace(d.CourierEmployeeId))
        {
            courierFullName = "Unassigned";
            courierIsActive = null;
        }
        else
        {
            courierFullName = d.CourierEmployeeId;
            courierIsActive = null;
        }

        var taskDeadline = d.Task?.RevisedDeadline ?? d.Task?.Deadline;

        var dto = new TaskDeliveryDetailResponseDTO
        {
            Id = d.Id,
            TaskId = d.TaskId,
            RecipientName = d.RecipientName,
            RecipientContact = d.RecipientContact,
            DeliveryAddress = d.DeliveryAddress,
            Area = d.Area,
            PackageDescription = d.PackageDescription,
            SenderAddress = d.SenderAddress,
            SpecialInstructions = d.SpecialInstructions,
            CourierEmployeeId = d.CourierEmployeeId,
            CourierFullName = courierFullName,
            CourierIsActive = courierIsActive,
            DmsWaybillNo = d.DmsWaybillNo,
            DmsOrderId = d.DmsOrderId,
            DmsStatus = d.DmsStatus,
            DmsRawStatus = d.DmsRawStatus,
            DmsLastSyncedAt = d.DmsLastSyncedAt,
            DmsFailureReason = d.DmsFailureReason,
            DmsLatitude = d.DmsLatitude,
            DmsLongitude = d.DmsLongitude,
            SyncStatus = d.SyncStatus,
            SyncError = d.SyncError,
            CreatedAt = d.CreatedAt,
            UpdatedAt = d.UpdatedAt,
            ExpectedDelivery = taskDeadline,
            ExpectedDeliveryDate = taskDeadline.HasValue ? taskDeadline.Value.ToString("yyyy-MM-dd") : null,
            TaskType = !string.IsNullOrWhiteSpace(d.TaskType) ? d.TaskType : "Standard Delivery",
            TaskStatus = d.Task?.Status.ToString(),
            PackageType = !string.IsNullOrWhiteSpace(d.PackageType) ? d.PackageType : "Parcel",
            Weight = !string.IsNullOrWhiteSpace(d.Weight) ? d.Weight : "—",
            ItemCount = d.ItemCount.HasValue && d.ItemCount.Value > 0 ? d.ItemCount.Value : 1
        };

        if (podAttachment != null)
        {
            dto.PodUrl = $"/api/dms-integration/tasks/{d.TaskId}/pod/download?inline=true";
            dto.PodFileName = podAttachment.FileName;
            dto.PodUploadedAt = podAttachment.CreatedAt;
            if (podAttachment.UploadedBy != null)
            {
                dto.PodUploadedBy = $"{podAttachment.UploadedBy.FirstName} {podAttachment.UploadedBy.LastName}".Trim();
            }
            else if (driverUser != null)
            {
                dto.PodUploadedBy = $"{driverUser.FirstName} {driverUser.LastName}".Trim();
            }
            else
            {
                dto.PodUploadedBy = "Field Courier";
            }
        }

        return dto;
    }

    private static string Truncate(string s) => s.Length <= 300 ? s : s[..300];

    public async Task<ApiResponseDTO<bool>> ProvisionEmployeeAsync(
        string employeeId,
        string name,
        string? role,
        string? systemAccess,
        string? temporaryPassword,
        List<string>? areas,
        string? status = "Active")
    {
        if (!IsConfigured)
        {
            _logger.LogWarning("DMS integration is not configured, skipping employee dispatch for {EmployeeId}", employeeId);
            return ApiResponseDTO<bool>.Failure("DMS integration is not configured");
        }

        var effectiveRole = string.IsNullOrWhiteSpace(role) ? "Encoder" : role;
        string canonicalAccess = effectiveRole.ToLowerInvariant() switch
        {
            "admin" => "All Systems",
            "driver" => "Delivery Tracker",
            "client" => "Client Portal",
            _ => "Operations"
        };

        var normalizedStatus = (status?.Trim().ToLowerInvariant()) switch
        {
            "deactivated" or "inactive" or "archived" or "locked" => "Locked",
            "pending" => "Pending",
            "active" or "" or null => "Active",
            _ => status!.Trim()
        };

        var payload = new
        {
            employeeId,
            name,
            role = effectiveRole,
            systemAccess = !string.IsNullOrWhiteSpace(systemAccess) && systemAccess != "Both" && systemAccess != "Mobile" && systemAccess != "Web"
                ? systemAccess
                : canonicalAccess,
            status = normalizedStatus,
            temporaryPassword,
            areas = areas ?? new List<string>()
        };

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var request = new HttpRequestMessage(
                HttpMethod.Post, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/provision-employee")
            {
                Content = JsonContent.Create(payload)
            };
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            var responseBody = await response.Content.ReadAsStringAsync();

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("DMS employee provision failed for {EmployeeId}: {Status} {Body}", employeeId, (int)response.StatusCode, Truncate(responseBody));
                return ApiResponseDTO<bool>.Failure($"DMS provision failed: {(int)response.StatusCode}");
            }

            _logger.LogInformation("Successfully provisioned employee {EmployeeId} to DMS", employeeId);
            return ApiResponseDTO<bool>.Success(true, "Employee provisioned to DMS successfully");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Exception while provisioning employee {EmployeeId} to DMS", employeeId);
            return ApiResponseDTO<bool>.Failure($"DMS provision error: {ex.Message}");
        }
    }

    public async Task<ApiResponseDTO<bool>> CheckEmployeeExistsInDmsAsync(string employeeId)
    {
        if (!IsConfigured)
        {
            return ApiResponseDTO<bool>.Success(false, "DMS integration is not configured");
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(10);

            var endpoint = $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/check-employee-exists?employeeId={Uri.EscapeDataString(employeeId.Trim())}";
            using var request = new HttpRequestMessage(HttpMethod.Get, endpoint);
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("DMS check-employee-exists returned {Status}", (int)response.StatusCode);
                return ApiResponseDTO<bool>.Success(false, "DMS check skipped");
            }

            var json = await response.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>();
            if (json.TryGetProperty("exists", out var existsProp) && existsProp.GetBoolean())
            {
                return ApiResponseDTO<bool>.Success(true, "Employee ID already exists in DMS.");
            }

            return ApiResponseDTO<bool>.Success(false, "Available");
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to query DMS for employee existence check");
            return ApiResponseDTO<bool>.Success(false, $"DMS check skipped: {ex.Message}");
        }
    }

    public async Task<ApiResponseDTO<TaskPodResponseDTO>> GetTaskPodAsync(Guid taskId, Guid requestUserId, UserRole requestUserRole)
    {
        var task = await _db.Tasks
            .Include(t => t.Assignments)
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == taskId);

        if (task == null)
            return ApiResponseDTO<TaskPodResponseDTO>.Failure("Task not found");

        // Enforce task RBAC matching TaskService.GetByIdAsync
        if (requestUserRole == UserRole.Dispatcher ||
            requestUserRole == UserRole.Encoder ||
            requestUserRole == UserRole.Courier ||
            requestUserRole == UserRole.Accountant)
        {
            if (task.IsConfidential)
                return ApiResponseDTO<TaskPodResponseDTO>.Failure("Access denied: task is confidential");

            var isAssigned = task.Assignments.Any(a => a.AssignedUserId == requestUserId);
            if (!isAssigned)
                return ApiResponseDTO<TaskPodResponseDTO>.Failure("Access denied: task is not assigned to you");
        }

        var detail = await _db.TaskDeliveryDetails
            .AsNoTracking()
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        var attachment = await GetOrFetchPodAttachmentAsync(taskId, detail?.DmsWaybillNo);

        if (attachment == null)
        {
            return ApiResponseDTO<TaskPodResponseDTO>.Success(new TaskPodResponseDTO
            {
                TaskId = taskId,
                WaybillNo = detail?.DmsWaybillNo,
                PodUrl = null,
                DownloadUrl = null
            }, "No Proof of Delivery found for this task");
        }

        string? uploadedByName = null;
        if (!IsPlaceholderDriverValue(detail?.CourierFullName, detail?.CourierEmployeeId))
        {
            uploadedByName = detail!.CourierFullName!.Trim();
        }
        else if (!string.IsNullOrWhiteSpace(detail?.CourierEmployeeId))
        {
            var empLower = detail.CourierEmployeeId.Trim().ToLowerInvariant();
            var courier = await _db.Users
                .AsNoTracking()
                .Where(u => u.EmployeeNumber != null && u.EmployeeNumber.ToLower() == empLower)
                .Select(u => new { u.FirstName, u.LastName })
                .FirstOrDefaultAsync();
            if (courier != null)
            {
                uploadedByName = $"{courier.FirstName} {courier.LastName}".Trim();
            }
        }

        if (string.IsNullOrWhiteSpace(uploadedByName) && attachment.UploadedById != Guid.Empty)
        {
            var uploader = await _db.Users
                .AsNoTracking()
                .Where(u => u.Id == attachment.UploadedById)
                .Select(u => new { u.FirstName, u.LastName })
                .FirstOrDefaultAsync();
            if (uploader != null)
            {
                uploadedByName = $"{uploader.FirstName} {uploader.LastName}".Trim();
            }
        }

        if (string.IsNullOrWhiteSpace(uploadedByName))
        {
            uploadedByName = "Field Courier";
        }

        var ext = !string.IsNullOrWhiteSpace(attachment.FileType) ? attachment.FileType : Path.GetExtension(attachment.FileName);

        var dto = new TaskPodResponseDTO
        {
            TaskId = taskId,
            WaybillNo = detail?.DmsWaybillNo,
            PodUrl = $"/api/dms-integration/tasks/{taskId}/pod/download?inline=true",
            DownloadUrl = $"/api/dms-integration/tasks/{taskId}/pod/download",
            FileName = attachment.FileName,
            FileType = ext,
            FileSize = attachment.FileSize,
            UploadedAt = attachment.CreatedAt,
            UploadedByName = uploadedByName
        };

        return ApiResponseDTO<TaskPodResponseDTO>.Success(dto);
    }

    public async Task<(byte[]? FileBytes, string ContentType, string FileName, string ETag)?> DownloadTaskPodAsync(
        Guid taskId, Guid requestUserId, UserRole requestUserRole)
    {
        var task = await _db.Tasks
            .Include(t => t.Assignments)
            .AsNoTracking()
            .FirstOrDefaultAsync(t => t.Id == taskId);

        if (task == null) return null;

        // Enforce task RBAC matching TaskService.GetByIdAsync
        if (requestUserRole == UserRole.Dispatcher ||
            requestUserRole == UserRole.Encoder ||
            requestUserRole == UserRole.Courier ||
            requestUserRole == UserRole.Accountant)
        {
            if (task.IsConfidential) return null;

            var isAssigned = task.Assignments.Any(a => a.AssignedUserId == requestUserId);
            if (!isAssigned) return null;
        }

        var detail = await _db.TaskDeliveryDetails
            .AsNoTracking()
            .FirstOrDefaultAsync(d => d.TaskId == taskId);

        var attachment = await GetOrFetchPodAttachmentAsync(taskId, detail?.DmsWaybillNo);
        if (attachment == null) return null;

        var filePath = attachment.FilePath;
        var fileName = attachment.FileName;
        var contentType = GetContentType(fileName);
        // Strong validator: UpsertPodAttachmentAsync bumps CreatedAt whenever the POD content changes.
        var etag = $"\"{attachment.Id:N}-{attachment.CreatedAt.Ticks}\"";

        // 1. Data URI / base64
        if (filePath.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            var commaIdx = filePath.IndexOf(',');
            if (commaIdx >= 0)
            {
                var header = filePath[..commaIdx];
                var base64Data = filePath[(commaIdx + 1)..];
                var mimeMatch = System.Text.RegularExpressions.Regex.Match(header, @"data:([^;]+);base64");
                if (mimeMatch.Success) contentType = mimeMatch.Groups[1].Value;

                var bytes = Convert.FromBase64String(base64Data);
                return (bytes, contentType, fileName, etag);
            }
        }

        // 2. Local file path
        if (File.Exists(filePath))
        {
            var bytes = await File.ReadAllBytesAsync(filePath);
            return (bytes, contentType, fileName, etag);
        }

        // 3. Remote URL or relative DMS path
        string remoteUrl = filePath;
        if (!filePath.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
            !filePath.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            if (IsConfigured)
            {
                remoteUrl = $"{_settings.BaseUrl.TrimEnd('/')}/{filePath.TrimStart('/')}";
            }
            else
            {
                return null;
            }
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            client.Timeout = TimeSpan.FromSeconds(15);
            using var request = new HttpRequestMessage(HttpMethod.Get, remoteUrl);
            if (IsConfigured && remoteUrl.StartsWith(_settings.BaseUrl, StringComparison.OrdinalIgnoreCase))
            {
                request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);
            }

            var response = await client.SendAsync(request);
            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning("Failed to download POD from remote URL {Url}: {Status}", remoteUrl, response.StatusCode);
                return null;
            }

            var bytes = await response.Content.ReadAsByteArrayAsync();
            var mediaType = response.Content.Headers.ContentType?.MediaType;
            if (!string.IsNullOrWhiteSpace(mediaType) && mediaType != "application/octet-stream")
            {
                contentType = mediaType;
            }

            return (bytes, contentType, fileName, etag);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Exception while downloading POD file from {Url}", remoteUrl);
            return null;
        }
    }

    /// <summary>
    /// Returns the task's stored POD, or pulls it from DMS when there is none yet.
    /// <paramref name="force"/> is for callers that already know DMS holds a POD (<c>hasPod: true</c>):
    /// it skips the negative cache and the status gate.
    /// </summary>
    private async Task<TaskAttachment?> GetOrFetchPodAttachmentAsync(Guid taskId, string? waybillNo = null, bool force = false)
    {
        var attachment = await _db.TaskAttachments
            .Include(a => a.UploadedBy)
            .Where(a => a.TaskId == taskId && (a.FileName.StartsWith("POD-") || a.FileName.Contains("pod") || (a.Description != null && a.Description.Contains("Proof of Delivery"))))
            .OrderByDescending(a => a.CreatedAt)
            .FirstOrDefaultAsync();

        if (attachment != null) return attachment;

        if (!IsConfigured) return null;

        if (!force && _cache != null && _cache.TryGetValue(GetPodMissCacheKey(taskId), out bool _))
            return null;

        var detail = await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == taskId);
        if (string.IsNullOrWhiteSpace(waybillNo))
            waybillNo = detail?.DmsWaybillNo;

        // Gate outbound DMS calls to POD-eligible statuses
        if (!force && detail != null)
        {
            var normStatus = (detail.DmsRawStatus ?? detail.DmsStatus ?? "").Trim().ToLowerInvariant();
            if (!string.IsNullOrEmpty(normStatus) &&
                normStatus != "delivered" &&
                normStatus != "completed" &&
                normStatus != "out for delivery")
            {
                return null;
            }
        }

        try
        {
            var client = _http.CreateClient(HttpClientName);
            // Per-call budget instead of mutating HttpClient.Timeout, which throws once a client has sent a request.
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));

            // 1. Claim-check pull from DMS's authenticated M2M endpoint (raw image bytes, no OTP redaction).
            var podQuery = new List<string>();
            if (detail?.DmsOrderId is > 0)
                podQuery.Add($"orderId={detail.DmsOrderId.Value}");
            if (!string.IsNullOrWhiteSpace(waybillNo))
                podQuery.Add($"waybillNo={Uri.EscapeDataString(waybillNo.Trim())}");
            var podQueryString = podQuery.Count > 0 ? "?" + string.Join("&", podQuery) : "";

            string? podImage = null;
            using (var podRequest = new HttpRequestMessage(
                HttpMethod.Get, $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/delivery-orders/{taskId}/pod{podQueryString}"))
            {
                podRequest.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);
                using var podResponse = await client.SendAsync(podRequest, timeout.Token);

                if (podResponse.IsSuccessStatusCode)
                {
                    var bytes = await podResponse.Content.ReadAsByteArrayAsync(timeout.Token);
                    if (bytes.Length > 0)
                    {
                        var mime = podResponse.Content.Headers.ContentType?.MediaType;
                        if (string.IsNullOrWhiteSpace(mime) || mime == "application/octet-stream")
                            mime = "image/jpeg";
                        podImage = $"data:{mime};base64,{Convert.ToBase64String(bytes)}";
                    }
                }
                else if (podResponse.StatusCode != HttpStatusCode.NotFound &&
                         podResponse.StatusCode != HttpStatusCode.MethodNotAllowed)
                {
                    _cache?.Set(GetPodMissCacheKey(taskId), true, PodMissTtl);
                    return null;
                }
            }

            // 2. Older DMS deployments without /pod (404/405): legacy public tracking lookup.
            if (string.IsNullOrWhiteSpace(podImage) && !string.IsNullOrWhiteSpace(waybillNo))
                podImage = await FetchPodFromTrackAsync(client, waybillNo, detail, timeout.Token);

            if (string.IsNullOrWhiteSpace(podImage))
            {
                _cache?.Set(GetPodMissCacheKey(taskId), true, PodMissTtl);
                return null;
            }

            var task = await _db.Tasks.AsNoTracking().FirstOrDefaultAsync(t => t.Id == taskId);
            Guid? preferredUploaderId = null;
            if (detail != null && !string.IsNullOrWhiteSpace(detail.CourierEmployeeId))
            {
                var empLower = detail.CourierEmployeeId.Trim().ToLowerInvariant();
                var driver = await _db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.EmployeeNumber != null && u.EmployeeNumber.ToLower() == empLower);
                if (driver != null) preferredUploaderId = driver.Id;
            }

            var newAttachment = await UpsertPodAttachmentAsync(taskId, podImage, waybillNo, preferredUploaderId, task?.CreatedById);
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            return newAttachment;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed to fetch POD on-demand from DMS for task {TaskId} / waybill {WaybillNo}", taskId, waybillNo);
            return null;
        }
    }

    /// <summary>
    /// Legacy POD lookup through DMS's public tracking endpoint, kept for DMS builds that predate
    /// the M2M <c>/pod</c> route. Also backfills placeholder courier fields from the response.
    /// </summary>
    private async Task<string?> FetchPodFromTrackAsync(HttpClient client, string waybillNo, TaskDeliveryDetail? detail, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(
            HttpMethod.Get, $"{_settings.BaseUrl.TrimEnd('/')}/api/delivery-orders/track?waybill={Uri.EscapeDataString(waybillNo)}");
        request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

        using var response = await client.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode) return null;

        using var doc = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(ct), cancellationToken: ct);
        var root = doc.RootElement;

        string? podImage = null;
        foreach (var propName in new[] { "podImage", "podUrl", "potImage", "podImageUrl", "proofOfDelivery", "proofOfDeliveryUrl" })
        {
            if (root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.String)
            {
                var val = prop.GetString();
                if (!string.IsNullOrWhiteSpace(val))
                {
                    podImage = val;
                    break;
                }
            }
        }

        // Backfill missing courier info if DMS returned it
        if (detail != null)
        {
            string? dmsDriverId = null;
            foreach (var propName in new[] { "driverId", "courierEmployeeId", "driverEmployeeId" })
            {
                if (root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.String)
                {
                    var val = prop.GetString();
                    if (!IsPlaceholderDriverValue(val)) { dmsDriverId = val!.Trim(); break; }
                }
            }

            string? dmsDriverName = null;
            foreach (var propName in new[] { "driverName", "courierFullName", "courierName", "driverFullName" })
            {
                if (root.TryGetProperty(propName, out var prop) && prop.ValueKind == JsonValueKind.String)
                {
                    var val = prop.GetString();
                    if (!IsPlaceholderDriverValue(val, dmsDriverId ?? detail.CourierEmployeeId)) { dmsDriverName = val!.Trim(); break; }
                }
            }

            if (!string.IsNullOrWhiteSpace(dmsDriverId) && IsPlaceholderDriverValue(detail.CourierEmployeeId))
                detail.CourierEmployeeId = dmsDriverId;
            if (!string.IsNullOrWhiteSpace(dmsDriverName) && IsPlaceholderDriverValue(detail.CourierFullName, detail.CourierEmployeeId))
                detail.CourierFullName = dmsDriverName;
        }

        return podImage;
    }

    private static string ExtractFileName(string pathOrUrl, string defaultName)
    {
        if (string.IsNullOrWhiteSpace(pathOrUrl)) return defaultName;
        try
        {
            if (pathOrUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
                return defaultName;

            if (Uri.TryCreate(pathOrUrl, UriKind.Absolute, out var uri))
            {
                var name = Path.GetFileName(uri.LocalPath);
                if (!string.IsNullOrWhiteSpace(name)) return name;
            }
            else
            {
                var name = Path.GetFileName(pathOrUrl);
                if (!string.IsNullOrWhiteSpace(name)) return name;
            }
        }
        catch
        {
            // ignore
        }
        return defaultName;
    }

    private static string GetContentType(string fileName)
    {
        var ext = Path.GetExtension(fileName)?.ToLowerInvariant();
        return ext switch
        {
            ".jpg" or ".jpeg" => "image/jpeg",
            ".png" => "image/png",
            ".gif" => "image/gif",
            ".webp" => "image/webp",
            ".pdf" => "application/pdf",
            ".svg" => "image/svg+xml",
            _ => "application/octet-stream"
        };
    }

    /// <summary>
    /// Integration 4: Handles incoming failed delivery / failed pickup event from DMS.
    /// Idempotently creates a follow-up task or appends a comment remark to an existing open follow-up task.
    /// </summary>
    public async Task<ApiResponseDTO<DmsFailureFollowUpResponseDTO>> ProcessFailureFollowUpAsync(DmsFailureFollowUpDTO dto)
    {
        if (dto == null)
            return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Failure("Payload cannot be null");

        if (string.IsNullOrWhiteSpace(dto.WaybillNo))
            return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Failure("Waybill number is required");

        dto.WaybillNo = dto.WaybillNo.Trim();
        dto.FailureType = string.IsNullOrWhiteSpace(dto.FailureType) ? "Failed Delivery" : dto.FailureType.Trim();
        dto.FailureReason = string.IsNullOrWhiteSpace(dto.FailureReason) ? "Delivery Attempt Failed" : dto.FailureReason.Trim();
        if (dto.Timestamp == default) dto.Timestamp = DateTime.UtcNow;

        _logger.LogInformation(
            "Processing Integration 4 failure follow-up: Waybill {WaybillNo}, StarsTaskId {StarsTaskId}, Type {FailureType}, Reason {Reason}, Attempt #{Attempt}",
            dto.WaybillNo, dto.StarsTaskId, dto.FailureType, dto.FailureReason, dto.AttemptCount);

        // 1. Task matching: reuse the existing STARS task (Pre-Delivery / delivery task) so the whole
        // failure -> redelivery request -> decision -> delivered lifecycle stays on ONE task.
        var targetTask = await ResolveDeliveryTaskAsync(dto.StarsTaskId, dto.WaybillNo, explicitTaskIdWins: false);

        if (targetTask != null)
            return await ApplyFailureToExistingTaskAsync(targetTask, dto);

        // 2. Orphan DMS order (no STARS task at all): keep the autonomous single-task creation fallback.
        _logger.LogWarning(
            "Failure follow-up received for unmatched StarsTaskId {StarsTaskId} or Waybill {WaybillNo}. Proceeding with autonomous task creation.",
            dto.StarsTaskId, dto.WaybillNo);
        return await CreateOrphanFailureFollowUpAsync(dto);
    }

    private const string LegacyFollowUpTitlePrefix = "Delivery Follow-up - ";
    private const string FailureLoggedMarker = "[Failure Follow-up Logged]";
    private const string FailureUpdateMarker = "[Failure Follow-up Update]";

    private static bool IsLegacyFollowUpTitle(string? title) =>
        title != null && title.StartsWith(LegacyFollowUpTitlePrefix, StringComparison.Ordinal);

    private static bool IsOpenTaskStatus(Backend.Models.Enums.TaskStatus status) =>
        status != Backend.Models.Enums.TaskStatus.Completed && status != Backend.Models.Enums.TaskStatus.Cancelled;

    /// <summary>
    /// Resolves the single STARS task that tracks a DMS waybill. Precedence:
    /// (optionally) the explicitly supplied task id; an open legacy "Delivery Follow-up - {waybill}" task
    /// (backwards compatibility); the supplied task id (DMS link); then the best task linked to the waybill
    /// (open first, then Completed, then Cancelled; Pre-Delivery before legacy follow-up; newest first).
    /// </summary>
    private async Task<Backend.Models.Task?> ResolveDeliveryTaskAsync(Guid? preferredTaskId, string waybillNo, bool explicitTaskIdWins)
    {
        Backend.Models.Task? preferred = null;
        if (preferredTaskId.HasValue && preferredTaskId.Value != Guid.Empty)
        {
            var id = preferredTaskId.Value;
            preferred = await _db.Tasks.Include(t => t.Assignments).FirstOrDefaultAsync(t => t.Id == id);
            if (preferred != null && explicitTaskIdWins)
                return preferred;
        }

        var legacyTitle = LegacyFollowUpTitlePrefix + waybillNo;
        var waybillTasks = await _db.Tasks
            .Include(t => t.Assignments)
            .Where(t => t.Title.StartsWith(legacyTitle)
                     || _db.TaskDeliveryDetails.Any(d => d.TaskId == t.Id && d.DmsWaybillNo == waybillNo))
            .ToListAsync();

        var openLegacy = waybillTasks
            .Where(t => IsLegacyFollowUpTitle(t.Title) && IsOpenTaskStatus(t.Status))
            .OrderByDescending(t => t.CreatedAt)
            .FirstOrDefault();
        if (openLegacy != null) return openLegacy;
        if (preferred != null) return preferred;

        return waybillTasks
            .OrderBy(t => t.Status == Backend.Models.Enums.TaskStatus.Cancelled ? 2 : (t.Status == Backend.Models.Enums.TaskStatus.Completed ? 1 : 0))
            .ThenBy(t => IsLegacyFollowUpTitle(t.Title))
            .ThenByDescending(t => t.CreatedAt)
            .FirstOrDefault();
    }

    private async Task<Guid> ResolveCommentAuthorIdAsync(Backend.Models.Task task) =>
        task.CreatedById != Guid.Empty
            ? task.CreatedById
            : await _db.Users.Where(u => u.IsActive && !u.IsDeactivated).Select(u => u.Id).FirstOrDefaultAsync();

    private static string FormatDriverDisplay(DmsFailureFollowUpDTO dto) =>
        !string.IsNullOrWhiteSpace(dto.DriverId)
            ? (!string.IsNullOrWhiteSpace(dto.DriverName) ? $"{dto.DriverName} ({dto.DriverId})" : dto.DriverId)
            : (!string.IsNullOrWhiteSpace(dto.DriverName) ? dto.DriverName : "N/A");

    /// <summary>
    /// Graph workload coordinator routing: lowest-workload active Coordinator, then Manager, then any active user.
    /// </summary>
    private async Task<User?> SelectFollowUpAssigneeAsync()
    {
        var candidateCoordinators = await _db.Users
            .Where(u => u.IsActive && !u.IsDeactivated && u.Role == UserRole.Coordinator && u.AvailabilityStatus == AvailabilityStatus.Active)
            .ToListAsync();

        if (!candidateCoordinators.Any())
        {
            candidateCoordinators = await _db.Users
                .Where(u => u.IsActive && !u.IsDeactivated && u.Role == UserRole.Coordinator)
                .ToListAsync();
        }

        if (candidateCoordinators.Any())
        {
            var candidateIds = candidateCoordinators.Select(u => u.Id).ToList();
            var workloadCounts = await _db.TaskAssignments
                .Where(a => candidateIds.Contains(a.AssignedUserId))
                .Where(a => a.Task != null && a.Task.Status != Backend.Models.Enums.TaskStatus.Completed && a.Task.Status != Backend.Models.Enums.TaskStatus.Cancelled)
                .GroupBy(a => a.AssignedUserId)
                .Select(g => new { UserId = g.Key, Count = g.Count() })
                .ToDictionaryAsync(x => x.UserId, x => x.Count);

            return candidateCoordinators
                .OrderBy(u => workloadCounts.GetValueOrDefault(u.Id, 0))
                .ThenBy(u => u.CreatedAt)
                .First();
        }

        // Fallback to Manager or any active user
        return await _db.Users
            .Where(u => u.IsActive && !u.IsDeactivated && u.Role == UserRole.Manager)
            .OrderBy(u => u.CreatedAt)
            .FirstOrDefaultAsync()
            ?? await _db.Users.Where(u => u.IsActive && !u.IsDeactivated).FirstOrDefaultAsync();
    }

    /// <summary>
    /// Integration 4: applies a DMS delivery failure to the EXISTING STARS task in place (no duplicate task / delivery detail).
    /// </summary>
    private async Task<ApiResponseDTO<DmsFailureFollowUpResponseDTO>> ApplyFailureToExistingTaskAsync(
        Backend.Models.Task task, DmsFailureFollowUpDTO dto)
    {
        var now = DateTime.UtcNow;

        var detail = await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == task.Id);
        if (detail == null)
        {
            detail = new TaskDeliveryDetail
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                RecipientName = $"Client - {dto.WaybillNo}",
                RecipientContact = "N/A",
                DeliveryAddress = $"Delivery Address for Waybill {dto.WaybillNo}",
                Area = string.Empty,
                PackageDescription = $"Package for Waybill {dto.WaybillNo}",
                TaskType = dto.FailureType,
                DmsWaybillNo = dto.WaybillNo,
                SyncStatus = "Synced",
                CreatedAt = now
            };
            _db.TaskDeliveryDetails.Add(detail);
        }
        else if (string.IsNullOrWhiteSpace(detail.DmsWaybillNo))
        {
            detail.DmsWaybillNo = dto.WaybillNo;
        }

        var authorId = await ResolveCommentAuthorIdAsync(task);
        var driverDisplay = FormatDriverDisplay(dto);

        // 3 failed attempts: redelivery is not allowed. STARS sets the result to Return to Sender and sends it to DMS.
        if (dto.AttemptCount >= 3)
        {
            _logger.LogInformation("Waybill {WaybillNo} reached maximum attempts ({AttemptCount}). Prohibiting redelivery and triggering Return to Sender.", dto.WaybillNo, dto.AttemptCount);

            task.PriorityLevel = PriorityLevel.Urgent;
            if (task.Status != Backend.Models.Enums.TaskStatus.Cancelled)
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
            task.UpdatedAt = now;

            detail.DmsStatus = "Returned";
            detail.DmsRawStatus = "Returned";
            detail.DmsFailureReason = dto.FailureReason;
            detail.DmsLastSyncedAt = dto.Timestamp;
            detail.UpdatedAt = now;

            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AuthorId = authorId,
                Content = $"[Return to Sender] Attempt #{dto.AttemptCount} reached maximum failure limit. Reason: {dto.FailureReason}. Redelivery prohibited. Result set to Return to Sender in DMS.",
                CreatedAt = now
            });

            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            await SendRedeliveryDecisionToDmsAsync(
                dto.WaybillNo,
                "Return to Sender",
                null,
                "System (Auto - Max Attempts Reached)",
                $"Max attempts ({dto.AttemptCount}) reached. Reason: {dto.FailureReason}",
                followupTaskId: task.Id.ToString(),
                followupTaskRef: task.TaskNumber);

            return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Success(new DmsFailureFollowUpResponseDTO
            {
                FollowUpTaskId = task.Id,
                ActionTaken = "ReturnToSender",
                AssignedCoordinatorId = task.Assignments.FirstOrDefault()?.AssignedUserId,
                WaybillNo = dto.WaybillNo,
                Message = $"Maximum failed attempts ({dto.AttemptCount}) reached. Redelivery prohibited. Parcel set to Return to Sender."
            }, "Maximum attempts reached. Parcel set to Return to Sender.");
        }

        // Update the delivery detail failure info
        detail.DmsStatus = "Failed";
        detail.DmsRawStatus = dto.FailureType;
        detail.DmsFailureReason = dto.FailureReason;
        detail.DmsLastSyncedAt = dto.Timestamp;
        detail.SyncStatus = "Synced";
        detail.UpdatedAt = now;
        if (!string.IsNullOrWhiteSpace(dto.DriverId))
            detail.CourierEmployeeId = dto.DriverId.Trim();
        if (!string.IsNullOrWhiteSpace(dto.DriverName))
            detail.CourierFullName = dto.DriverName.Trim();

        // Keep the same task alive through the redelivery window; never resurrect a Cancelled task.
        if (task.Status == Backend.Models.Enums.TaskStatus.Completed || task.Status == Backend.Models.Enums.TaskStatus.NotStarted)
            task.Status = Backend.Models.Enums.TaskStatus.InProgress;

        var wantedPriority = dto.AttemptCount > 1 ? PriorityLevel.Urgent : PriorityLevel.High;
        if (task.PriorityLevel < wantedPriority)
            task.PriorityLevel = wantedPriority;

        // Extend the deadline over the 2-day redelivery window so the task is not falsely Late.
        var windowEnd = now.AddDays(2);
        if ((task.RevisedDeadline ?? task.Deadline) < windowEnd)
            task.RevisedDeadline = windowEnd;
        task.UpdatedAt = now;

        // Keep existing assignees; only route via Coordinator workload when nobody is assigned.
        Guid? routedAssigneeId = null;
        if (!task.Assignments.Any())
        {
            var selectedAssignee = await SelectFollowUpAssigneeAsync();
            if (selectedAssignee != null)
            {
                routedAssigneeId = selectedAssignee.Id;
                _db.TaskAssignments.Add(new TaskAssignment
                {
                    Id = Guid.NewGuid(),
                    TaskId = task.Id,
                    AssignedUserId = selectedAssignee.Id,
                    CompletionPercentage = 0,
                    AssignedAt = now
                });
            }
        }

        var hasPriorFailure = await _db.TaskComments.AnyAsync(c => c.TaskId == task.Id
            && (c.Content.StartsWith(FailureLoggedMarker) || c.Content.StartsWith(FailureUpdateMarker)));
        var marker = hasPriorFailure ? FailureUpdateMarker : FailureLoggedMarker;

        _db.TaskComments.Add(new TaskComment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AuthorId = authorId,
            Content = $"{marker} Type: {dto.FailureType} | Attempt #{dto.AttemptCount} | Reason: {dto.FailureReason} | Driver: {driverDisplay} | Recorded: {dto.Timestamp:yyyy-MM-dd HH:mm:ss} UTC",
            CreatedAt = now
        });

        await _db.SaveChangesAsync();
        _cache?.Remove(DmsPendingOrdersCacheKey);

        var recipientIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (routedAssigneeId.HasValue) recipientIds.Add(routedAssigneeId.Value);
        if (task.CreatedById != Guid.Empty) recipientIds.Add(task.CreatedById);
        foreach (var recipientId in recipientIds.Distinct())
        {
            try
            {
                await _notificationService.SendNotificationAsync(
                    recipientId,
                    NotificationType.TaskUpdated,
                    "Delivery Failed - Follow-up Required",
                    $"Delivery for Waybill {dto.WaybillNo} failed (Attempt #{dto.AttemptCount}): {dto.FailureReason}.",
                    task.Id);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to dispatch failure follow-up notification to user {UserId}", recipientId);
            }
        }

        await _auditLogService.LogAsync(
            null,
            AuditActionType.Update,
            "Task",
            task.Id,
            null,
            $"Logged delivery failure for Waybill {dto.WaybillNo} on existing task (Attempt #{dto.AttemptCount}): {dto.FailureReason}",
            "DmsIntegration");

        return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Success(new DmsFailureFollowUpResponseDTO
        {
            FollowUpTaskId = task.Id,
            ActionTaken = hasPriorFailure ? "AddedRemark" : "UpdatedExistingTask",
            AssignedCoordinatorId = routedAssigneeId ?? task.Assignments.FirstOrDefault()?.AssignedUserId,
            WaybillNo = dto.WaybillNo,
            Message = $"Logged failure on existing task '{task.Title}'."
        }, "Existing task updated with failure follow-up.");
    }

    /// <summary>
    /// Integration 4 fallback: DMS reported a failure for a waybill that has no STARS task at all.
    /// </summary>
    private async Task<ApiResponseDTO<DmsFailureFollowUpResponseDTO>> CreateOrphanFailureFollowUpAsync(DmsFailureFollowUpDTO dto)
    {
        var now = DateTime.UtcNow;

        if (dto.AttemptCount >= 3)
        {
            _logger.LogInformation("Waybill {WaybillNo} reached maximum attempts ({AttemptCount}). Prohibiting redelivery and triggering Return to Sender.", dto.WaybillNo, dto.AttemptCount);

            var defaultUser = await _db.Users.FirstOrDefaultAsync(u => u.IsActive && !u.IsDeactivated && u.Role == UserRole.Coordinator)
                           ?? await _db.Users.FirstOrDefaultAsync(u => u.IsActive && !u.IsDeactivated);
            var rtsTask = new Backend.Models.Task
            {
                Id = Guid.NewGuid(),
                TaskNumber = TaskNumberGenerator.Generate(8),
                Title = $"Return to Sender - {dto.WaybillNo}",
                Description = $"Maximum failed attempts ({dto.AttemptCount}) reached for Waybill {dto.WaybillNo}.\nReason: {dto.FailureReason}.\nRedelivery is not allowed. Parcel set to Return to Sender.",
                PriorityLevel = PriorityLevel.Urgent,
                Classification = TaskClassification.SpecialTask,
                Status = Backend.Models.Enums.TaskStatus.Completed,
                Deadline = now,
                CreatedById = defaultUser?.Id ?? Guid.Empty,
                CreatedAt = now,
                UpdatedAt = now
            };
            _db.Tasks.Add(rtsTask);

            if (defaultUser != null)
            {
                _db.TaskAssignments.Add(new TaskAssignment
                {
                    Id = Guid.NewGuid(),
                    TaskId = rtsTask.Id,
                    AssignedUserId = defaultUser.Id,
                    CompletionPercentage = 100,
                    AssignedAt = now
                });
            }

            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            await SendRedeliveryDecisionToDmsAsync(
                dto.WaybillNo,
                "Return to Sender",
                null,
                "System (Auto - Max Attempts Reached)",
                $"Max attempts ({dto.AttemptCount}) reached. Reason: {dto.FailureReason}",
                followupTaskId: rtsTask.Id.ToString());

            return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Success(new DmsFailureFollowUpResponseDTO
            {
                FollowUpTaskId = rtsTask.Id,
                ActionTaken = "ReturnToSender",
                AssignedCoordinatorId = defaultUser?.Id,
                WaybillNo = dto.WaybillNo,
                Message = $"Maximum failed attempts ({dto.AttemptCount}) reached. Redelivery prohibited. Parcel set to Return to Sender."
            }, "Maximum attempts reached. Parcel set to Return to Sender.");
        }

        var selectedAssignee = await SelectFollowUpAssigneeAsync();
        var creatorId = selectedAssignee?.Id ?? (await _db.Users.Select(u => u.Id).FirstOrDefaultAsync());
        var driverDisplayString = FormatDriverDisplay(dto);

        var description = $"Follow-up required for {dto.FailureType} on Waybill {dto.WaybillNo}.\n"
            + $"Failure Reason: {dto.FailureReason}\n"
            + $"Attempt Count: {dto.AttemptCount}\n"
            + $"Driver: {driverDisplayString}\n\n"
            + "Action Required: Contact client to arrange next attempt or return to sender in DMS.";

        var newTask = new Backend.Models.Task
        {
            Id = Guid.NewGuid(),
            TaskNumber = TaskNumberGenerator.Generate(8),
            Title = $"{LegacyFollowUpTitlePrefix}{dto.WaybillNo}",
            Description = description,
            PriorityLevel = dto.AttemptCount > 1 ? PriorityLevel.Urgent : PriorityLevel.High,
            Classification = TaskClassification.SpecialTask,
            Status = Backend.Models.Enums.TaskStatus.NotStarted,
            AssignmentScope = AssignmentScope.SingleEmployee,
            Deadline = now.AddDays(2),
            CreatedById = creatorId,
            CreatedAt = now,
            UpdatedAt = now
        };
        _db.Tasks.Add(newTask);

        if (selectedAssignee != null)
        {
            _db.TaskAssignments.Add(new TaskAssignment
            {
                Id = Guid.NewGuid(),
                TaskId = newTask.Id,
                AssignedUserId = selectedAssignee.Id,
                CompletionPercentage = 0,
                AssignedAt = now
            });
        }

        _db.TaskDeliveryDetails.Add(new TaskDeliveryDetail
        {
            Id = Guid.NewGuid(),
            TaskId = newTask.Id,
            RecipientName = $"Client - {dto.WaybillNo}",
            RecipientContact = "N/A",
            DeliveryAddress = $"Delivery Address for Waybill {dto.WaybillNo}",
            Area = string.Empty,
            PackageDescription = $"Package for Waybill {dto.WaybillNo}",
            TaskType = dto.FailureType,
            CourierEmployeeId = dto.DriverId,
            CourierFullName = dto.DriverName,
            DmsWaybillNo = dto.WaybillNo,
            DmsStatus = "Failed",
            DmsRawStatus = dto.FailureType,
            DmsFailureReason = dto.FailureReason,
            DmsLastSyncedAt = dto.Timestamp != default ? dto.Timestamp : now,
            SyncStatus = "Synced",
            CreatedAt = now,
            UpdatedAt = now
        });

        _db.TaskComments.Add(new TaskComment
        {
            Id = Guid.NewGuid(),
            TaskId = newTask.Id,
            AuthorId = creatorId,
            Content = $"{FailureLoggedMarker} Type: {dto.FailureType} | Attempt #{dto.AttemptCount} | Reason: {dto.FailureReason} | Driver: {driverDisplayString} | Recorded: {dto.Timestamp:yyyy-MM-dd HH:mm:ss} UTC",
            CreatedAt = now
        });

        await _db.SaveChangesAsync();
        _cache?.Remove(DmsPendingOrdersCacheKey);

        if (selectedAssignee != null)
        {
            try
            {
                await _notificationService.SendNotificationAsync(
                    selectedAssignee.Id,
                    NotificationType.TaskAssigned,
                    "Delivery Follow-up Task Assigned",
                    $"New delivery follow-up task created for Waybill {dto.WaybillNo} ({dto.FailureReason}).",
                    newTask.Id);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to dispatch follow-up assignment notification to user {UserId}", selectedAssignee.Id);
            }
        }

        await _auditLogService.LogAsync(
            creatorId,
            AuditActionType.Create,
            "Task",
            newTask.Id,
            null,
            $"Created delivery follow-up task '{newTask.Title}' for failed waybill {dto.WaybillNo} ({dto.FailureType}: {dto.FailureReason})",
            "DmsIntegration");

        return ApiResponseDTO<DmsFailureFollowUpResponseDTO>.Success(new DmsFailureFollowUpResponseDTO
        {
            FollowUpTaskId = newTask.Id,
            ActionTaken = "CreatedTask",
            AssignedCoordinatorId = selectedAssignee?.Id,
            WaybillNo = dto.WaybillNo,
            Message = $"Created follow-up task '{newTask.Title}' assigned to {selectedAssignee?.FirstName ?? "Coordinator"} {selectedAssignee?.LastName ?? ""}".Trim()
        }, "Delivery follow-up task created successfully.");
    }

    /// <summary>
    /// Integration 4: Handles recipient redelivery requests.
    /// </summary>
    public async Task<ApiResponseDTO<StarsRedeliveryRequestResponseDTO>> ProcessRecipientRedeliveryRequestAsync(StarsRedeliveryRequestDTO dto)
    {
        if (dto == null)
            return ApiResponseDTO<StarsRedeliveryRequestResponseDTO>.Failure("Payload cannot be null");

        if (string.IsNullOrWhiteSpace(dto.WaybillNo))
            return ApiResponseDTO<StarsRedeliveryRequestResponseDTO>.Failure("Waybill number is required");

        dto.WaybillNo = dto.WaybillNo.Trim();

        var task = await ResolveDeliveryTaskAsync(null, dto.WaybillNo, explicitTaskIdWins: false);
        var detail = task != null
            ? await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == task.Id)
            : null;

        // Accept on an open task, or on a Completed one whose delivery is still Failed in DMS (reopen it).
        var reopen = task != null
            && task.Status == Backend.Models.Enums.TaskStatus.Completed
            && string.Equals(detail?.DmsStatus, "Failed", StringComparison.OrdinalIgnoreCase);

        if (task != null && (IsOpenTaskStatus(task.Status) || reopen))
        {
            if (reopen)
                task.Status = Backend.Models.Enums.TaskStatus.InProgress;

            var authorId = task.CreatedById != Guid.Empty
                ? task.CreatedById
                : (await _db.Users.Where(u => u.IsActive && !u.IsDeactivated).Select(u => u.Id).FirstOrDefaultAsync());

            var comment = new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AuthorId = authorId,
                Content = $"[Recipient Redelivery Request Received]"
                    + (dto.RequestedDate.HasValue ? $" Requested Date: {dto.RequestedDate.Value:yyyy-MM-dd}." : "")
                    + (!string.IsNullOrWhiteSpace(dto.RecipientContact) ? $" Contact: {dto.RecipientContact}." : "")
                    + (!string.IsNullOrWhiteSpace(dto.Remarks) ? $" Remarks: {dto.Remarks}" : ""),
                CreatedAt = DateTime.UtcNow
            };
            _db.TaskComments.Add(comment);
            task.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);

            return ApiResponseDTO<StarsRedeliveryRequestResponseDTO>.Success(new StarsRedeliveryRequestResponseDTO
            {
                WaybillNo = dto.WaybillNo,
                FollowUpTaskId = task.Id,
                ActionTaken = "AppendedRequestToTask",
                Message = $"Appended recipient request to existing task '{task.Title}'."
            }, "Recipient redelivery request logged on existing task.");
        }

        return ApiResponseDTO<StarsRedeliveryRequestResponseDTO>.Success(new StarsRedeliveryRequestResponseDTO
        {
            WaybillNo = dto.WaybillNo,
            ActionTaken = "NoActiveFollowUp",
            Message = "No active follow-up task found for waybill, request noted."
        });
    }

    /// <summary>
    /// Integration 4: Evaluates and processes Coordinator redelivery decisions (Approved, Rejected, Return to Sender) and transmits to DMS.
    /// </summary>
    public async Task<ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>> ProcessCoordinatorDecisionAsync(
        StarsRedeliveryDecisionDTO dto,
        string? approverName = null)
    {
        if (dto == null)
            return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure("Payload cannot be null");

        if (string.IsNullOrWhiteSpace(dto.WaybillNo))
            return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure("Waybill number is required");

        if (string.IsNullOrWhiteSpace(dto.Decision))
            return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure("Decision is required (Approved, Rejected, or Return to Sender)");

        dto.WaybillNo = dto.WaybillNo.Trim();
        dto.Decision = dto.Decision.Trim();
        var approver = !string.IsNullOrWhiteSpace(dto.Approver)
            ? dto.Approver.Trim()
            : (!string.IsNullOrWhiteSpace(approverName) ? approverName.Trim() : "Coordinator");

        var validDecisions = new[] { "Approved", "Rejected", "Return to Sender" };
        if (!validDecisions.Any(v => string.Equals(v, dto.Decision, StringComparison.OrdinalIgnoreCase)))
        {
            return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure(
                $"Invalid decision '{dto.Decision}'. Must be one of: {string.Join(", ", validDecisions)}.");
        }

        // Rule 7 from LOGISTICS-1.pdf:
        // "If approved, the Coordinator sets the redelivery date. It cannot be the same day as the approval."
        if (string.Equals(dto.Decision, "Approved", StringComparison.OrdinalIgnoreCase))
        {
            if (!dto.RedeliveryDate.HasValue)
            {
                return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure("Redelivery date is required when approving a redelivery request.");
            }

            if (dto.RedeliveryDate.Value.Date <= DateTime.UtcNow.AddHours(8).Date)
            {
                return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure("Redelivery date cannot be the same day as approval. It must be scheduled for a future date.");
            }
        }

        // Match the task: explicit TaskId (indexed PK) first, then the best task linked to the waybill
        var task = await ResolveDeliveryTaskAsync(dto.TaskId, dto.WaybillNo, explicitTaskIdWins: true);
        var detail = task != null
            ? await _db.TaskDeliveryDetails.FirstOrDefaultAsync(d => d.TaskId == task.Id)
            : null;

        // Server-side state-machine guard (OWASP API6): never trust UI visibility alone.
        var blockReason = await GetRedeliveryDecisionBlockReasonAsync(task, detail);
        if (blockReason != null)
            return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Failure(blockReason);

        if (task != null)
        {
            var comment = new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AuthorId = task.Assignments.FirstOrDefault()?.AssignedUserId ?? task.CreatedById,
                Content = $"[Coordinator Decision: {dto.Decision}] Recorded by {approver}."
                    + (dto.RedeliveryDate.HasValue ? $" Scheduled Date: {dto.RedeliveryDate.Value:yyyy-MM-dd}." : "")
                    + (!string.IsNullOrWhiteSpace(dto.Remarks) ? $" Remarks: {dto.Remarks}" : ""),
                CreatedAt = DateTime.UtcNow
            };
            _db.TaskComments.Add(comment);

            if (detail != null)
            {
                detail.DmsStatus = string.Equals(dto.Decision, "Approved", StringComparison.OrdinalIgnoreCase)
                    ? "Pending"
                    : (string.Equals(dto.Decision, "Return to Sender", StringComparison.OrdinalIgnoreCase) ? "Returned" : "Rejected");
                if (string.Equals(dto.Decision, "Approved", StringComparison.OrdinalIgnoreCase))
                {
                    detail.DmsRawStatus = "Pending";
                    detail.DmsFailureReason = null;
                }
                detail.UpdatedAt = DateTime.UtcNow;
            }

            if (string.Equals(dto.Decision, "Approved", StringComparison.OrdinalIgnoreCase))
            {
                task.Status = Backend.Models.Enums.TaskStatus.InProgress;
                // Extend the deadline to the scheduled redelivery date so the task is not falsely Late.
                if (dto.RedeliveryDate.HasValue && (task.RevisedDeadline ?? task.Deadline).Date < dto.RedeliveryDate.Value.Date)
                {
                    task.RevisedDeadline = DateTime.SpecifyKind(dto.RedeliveryDate.Value.Date.AddDays(1).AddTicks(-1), DateTimeKind.Utc);
                }
            }

            if (string.Equals(dto.Decision, "Return to Sender", StringComparison.OrdinalIgnoreCase)
             || string.Equals(dto.Decision, "Rejected", StringComparison.OrdinalIgnoreCase))
            {
                task.Status = Backend.Models.Enums.TaskStatus.Completed;
            }
            task.UpdatedAt = DateTime.UtcNow;
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
        }

        // Step 9 of LOGISTICS-1.pdf: STARS sends result to DMS
        var notified = await SendRedeliveryDecisionToDmsAsync(
            dto.WaybillNo,
            dto.Decision,
            dto.RedeliveryDate,
            approver,
            dto.Remarks,
            followupTaskId: task?.Id.ToString(),
            followupTaskRef: task?.TaskNumber);

        return ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>.Success(new StarsRedeliveryDecisionResponseDTO
        {
            WaybillNo = dto.WaybillNo,
            Decision = dto.Decision,
            RedeliveryDate = dto.RedeliveryDate,
            Approver = approver,
            DmsNotified = notified,
            TaskId = task?.Id,
            UpdatedDmsStatus = detail?.DmsStatus,
            RevisedDeadline = task?.RevisedDeadline,
            Message = $"Decision '{dto.Decision}' processed and dispatched to DMS (Success: {notified})."
        }, $"Decision '{dto.Decision}' processed successfully.");
    }

    public const string NoPendingRedeliveryRequestMessage =
        "Cannot submit redelivery decision: no pending redelivery request has been received from DMS.";

    private const string RedeliveryRequestMarker = "[Recipient Redelivery Request Received]";
    private const string CoordinatorDecisionMarker = "[Coordinator Decision:";
    private const string OrderCancelledMarker = "[Order Cancelled in DMS]";

    /// <summary>
    /// A coordinator decision answers a DMS redelivery request. It is allowed only on an open follow-up
    /// task whose delivery is not cancelled, returned or delivered, and whose latest
    /// <c>[Recipient Redelivery Request Received]</c> came after the latest <c>[Coordinator Decision: ...]</c>.
    /// Returns the reason the decision is refused, or null when it may proceed.
    /// </summary>
    private async Task<string?> GetRedeliveryDecisionBlockReasonAsync(Backend.Models.Task? task, TaskDeliveryDetail? detail)
    {
        if (task == null)
            return NoPendingRedeliveryRequestMessage;

        if (task.Status == Backend.Models.Enums.TaskStatus.Cancelled ||
            task.Status == Backend.Models.Enums.TaskStatus.Completed)
        {
            return $"Cannot submit redelivery decision: the follow-up task is already {task.Status}.";
        }

        static bool IsClosedDeliveryStatus(string? s)
        {
            var n = (s ?? "").Trim().ToLowerInvariant();
            return n is "cancelled" or "canceled" or "returned" or "delivered" or "completed";
        }

        if (detail != null && (IsClosedDeliveryStatus(detail.DmsStatus) || IsClosedDeliveryStatus(detail.DmsRawStatus)))
            return $"Cannot submit redelivery decision: the delivery order is {detail.DmsStatus ?? detail.DmsRawStatus} in DMS.";

        var markers = await _db.TaskComments
            .AsNoTracking()
            .Where(c => c.TaskId == task.Id &&
                        (c.Content.StartsWith(RedeliveryRequestMarker) ||
                         c.Content.StartsWith(CoordinatorDecisionMarker) ||
                         c.Content.StartsWith(OrderCancelledMarker)))
            .Select(c => new { c.Content, c.CreatedAt })
            .ToListAsync();

        if (markers.Any(m => m.Content.StartsWith(OrderCancelledMarker)))
            return "Cannot submit redelivery decision: the delivery order was cancelled in DMS.";

        var lastRequestAt = markers
            .Where(m => m.Content.StartsWith(RedeliveryRequestMarker))
            .Select(m => (DateTime?)m.CreatedAt)
            .Max();
        var lastDecisionAt = markers
            .Where(m => m.Content.StartsWith(CoordinatorDecisionMarker))
            .Select(m => (DateTime?)m.CreatedAt)
            .Max();

        if (lastRequestAt == null || (lastDecisionAt != null && lastDecisionAt >= lastRequestAt))
            return NoPendingRedeliveryRequestMessage;

        return null;
    }

    /// <summary>
    /// Integration 4: Evaluates failed deliveries past the 2-day redelivery window and marks parcels Return to Sender in DMS.
    /// Covers reused Pre-Delivery tasks (latest failure comment older than the window, no later request/approval)
    /// and legacy "Delivery Follow-up - {waybill}" tasks.
    /// </summary>
    public async Task<ApiResponseDTO<int>> CheckExpiredRedeliveryWindowsAsync()
    {
        var cutoff = DateTime.UtcNow.AddDays(-2);

        // Legacy follow-up tasks: unchanged rule (older than the window and never requested/approved).
        var legacyTasks = await _db.Tasks
            .Where(t => t.Status != Backend.Models.Enums.TaskStatus.Completed && t.Status != Backend.Models.Enums.TaskStatus.Cancelled)
            .Where(t => t.Title.StartsWith(LegacyFollowUpTitlePrefix) && t.CreatedAt <= cutoff)
            .ToListAsync();

        var legacyIds = legacyTasks.Select(t => t.Id).ToList();
        var protectedTaskIds = legacyIds.Count == 0
            ? new HashSet<Guid>()
            : (await _db.TaskComments
                .AsNoTracking()
                .Where(c => legacyIds.Contains(c.TaskId)
                         && (c.Content.Contains("[Coordinator Decision: Approved]")
                          || c.Content.Contains("[Recipient Redelivery Request Received]")))
                .Select(c => c.TaskId)
                .Distinct()
                .ToListAsync())
                .ToHashSet();

        var tasksToExpire = legacyTasks.Where(t => !protectedTaskIds.Contains(t.Id)).ToList();

        // Reused Pre-Delivery / delivery tasks that are Failed in DMS.
        var failedTaskIds = await _db.TaskDeliveryDetails
            .Where(d => d.DmsStatus == "Failed" && d.Task != null
                     && d.Task.Status != Backend.Models.Enums.TaskStatus.Completed
                     && d.Task.Status != Backend.Models.Enums.TaskStatus.Cancelled
                     && !d.Task.Title.StartsWith(LegacyFollowUpTitlePrefix))
            .Select(d => d.TaskId)
            .ToListAsync();

        if (failedTaskIds.Count > 0)
        {
            var markers = await _db.TaskComments
                .AsNoTracking()
                .Where(c => failedTaskIds.Contains(c.TaskId)
                         && (c.Content.StartsWith(FailureLoggedMarker)
                          || c.Content.StartsWith(FailureUpdateMarker)
                          || c.Content.StartsWith(RedeliveryRequestMarker)
                          || c.Content.StartsWith("[Coordinator Decision: Approved]")))
                .Select(c => new { c.TaskId, c.Content, c.CreatedAt })
                .ToListAsync();

            var expiredIds = markers
                .GroupBy(m => m.TaskId)
                .Where(g =>
                {
                    var failures = g.Where(m => m.Content.StartsWith(FailureLoggedMarker) || m.Content.StartsWith(FailureUpdateMarker)).ToList();
                    if (failures.Count == 0) return false;
                    var lastFailureAt = failures.Max(m => m.CreatedAt);
                    return lastFailureAt <= cutoff
                        && !g.Any(m => !failures.Contains(m) && m.CreatedAt >= lastFailureAt);
                })
                .Select(g => g.Key)
                .ToList();

            if (expiredIds.Count > 0)
            {
                tasksToExpire.AddRange(await _db.Tasks.Where(t => expiredIds.Contains(t.Id)).ToListAsync());
            }
        }

        if (tasksToExpire.Count == 0)
        {
            return ApiResponseDTO<int>.Success(0, "Processed 0 expired redelivery windows.");
        }

        var expireIds = tasksToExpire.Select(t => t.Id).ToList();
        var detailsByTask = (await _db.TaskDeliveryDetails
            .Where(d => expireIds.Contains(d.TaskId))
            .ToListAsync())
            .GroupBy(d => d.TaskId)
            .ToDictionary(g => g.Key, g => g.First());

        using var throttle = new SemaphoreSlim(4, 4);
        await System.Threading.Tasks.Task.WhenAll(tasksToExpire.Select(async task =>
        {
            await throttle.WaitAsync();
            try
            {
                var waybillNo = detailsByTask.TryGetValue(task.Id, out var d) && !string.IsNullOrWhiteSpace(d.DmsWaybillNo)
                    ? d.DmsWaybillNo.Trim()
                    : task.Title.Replace(LegacyFollowUpTitlePrefix, "").Trim();
                await SendRedeliveryDecisionToDmsAsync(
                    waybillNo,
                    "Return to Sender",
                    null,
                    "System (2-Day Window Expired)",
                    "No valid redelivery request was approved within the 2-day window. Parcel eligible for Return to Sender.",
                    followupTaskId: task.Id.ToString(),
                    followupTaskRef: task.TaskNumber);
            }
            finally
            {
                throttle.Release();
            }
        }));

        var now = DateTime.UtcNow;
        foreach (var task in tasksToExpire)
        {
            _db.TaskComments.Add(new TaskComment
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                AuthorId = task.CreatedById,
                Content = "[2-Day Window Expired] No redelivery request approved within 2-day window. Parcel marked eligible for Return to Sender and transmitted to DMS.",
                CreatedAt = now
            });
            task.Status = Backend.Models.Enums.TaskStatus.Completed;
            task.UpdatedAt = now;

            if (detailsByTask.TryGetValue(task.Id, out var detail))
            {
                detail.DmsStatus = "Returned";
                detail.UpdatedAt = now;
            }
        }

        await _db.SaveChangesAsync();
        _cache?.Remove(DmsPendingOrdersCacheKey);

        return ApiResponseDTO<int>.Success(tasksToExpire.Count, $"Processed {tasksToExpire.Count} expired redelivery windows.");
    }

    /// <summary>
    /// Integration 4: Outbound dispatch to DMS for redelivery decisions.
    /// </summary>
    public async Task<bool> SendRedeliveryDecisionToDmsAsync(
        string waybillNo,
        string decision,
        DateTime? redeliveryDate,
        string approver,
        string? remarks = null,
        string? followupTaskId = null,
        string? followupTaskRef = null,
        CancellationToken ct = default)
    {
        if (!IsConfigured)
        {
            _logger.LogWarning("Cannot send redelivery decision for {WaybillNo} to DMS: DMS integration is not configured.", waybillNo);
            return false;
        }

        var trimmedDecision = decision.Trim();
        var normalizedDecision = string.Equals(trimmedDecision, "Approved", StringComparison.OrdinalIgnoreCase)
            ? "APPROVED"
            : "RETURN_TO_SENDER";

        var payload = new
        {
            waybillNo = waybillNo.Trim(),
            decisionId = $"stars-dec-{Guid.NewGuid():N}",
            decision = normalizedDecision,
            approvedBy = string.IsNullOrWhiteSpace(approver) ? "Coordinator" : approver.Trim(),
            redeliveryDate = redeliveryDate?.ToString("yyyy-MM-dd"),
            remarks = remarks?.Trim(),
            decidedAt = DateTime.UtcNow,
            followupTaskId = string.IsNullOrWhiteSpace(followupTaskId) ? null : followupTaskId.Trim(),
            followupTaskRef = string.IsNullOrWhiteSpace(followupTaskRef) ? null : followupTaskRef.Trim()
        };

        try
        {
            var client = _http.CreateClient(HttpClientName);
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(15));
            using var request = new HttpRequestMessage(
                HttpMethod.Post,
                $"{_settings.BaseUrl.TrimEnd('/')}/api/integration/stars/redelivery-decision")
            {
                Content = JsonContent.Create(payload)
            };
            request.Headers.Add(ApiKeyHeaderName, _settings.OutboundApiKey);

            var response = await client.SendAsync(request, timeoutCts.Token);
            var responseBody = await response.Content.ReadAsStringAsync(timeoutCts.Token);

            if (!response.IsSuccessStatusCode)
            {
                _logger.LogWarning(
                    "DMS redelivery-decision returned {Status} for Waybill {WaybillNo}: {Body}",
                    (int)response.StatusCode, waybillNo, Truncate(responseBody));
                return false;
            }

            if (!string.IsNullOrWhiteSpace(responseBody))
            {
                try
                {
                    using var doc = JsonDocument.Parse(responseBody);
                    if (doc.RootElement.TryGetProperty("result", out var resultProp) && resultProp.ValueKind == JsonValueKind.String)
                    {
                        var dmsResult = resultProp.GetString()?.Trim();
                        if (!string.IsNullOrEmpty(dmsResult) &&
                            !string.Equals(dmsResult, "APPLIED", StringComparison.OrdinalIgnoreCase) &&
                            !string.Equals(dmsResult, "DUPLICATE", StringComparison.OrdinalIgnoreCase))
                        {
                            _logger.LogWarning(
                                "DMS redelivery-decision returned non-applied result '{Result}' for Waybill {WaybillNo}: {Body}",
                                dmsResult, waybillNo, Truncate(responseBody));
                            return false;
                        }
                    }
                }
                catch (JsonException)
                {
                    // Legacy non-JSON or empty 200 OK responses are treated as success
                }
            }

            _logger.LogInformation("Successfully sent redelivery decision '{Decision}' for Waybill {WaybillNo} to DMS.", decision, waybillNo);
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Exception while sending redelivery decision for Waybill {WaybillNo} to DMS", waybillNo);
            return false;
        }
    }

    /// <summary>
    /// Integration 5: Handles incoming delivery order cancellation notification from DMS.
    /// Preserves original task FSM status (Completed), logs cancellation remark,
    /// alerts Coordinator and Manager, and records audit trail.
    /// </summary>
    public async Task<ApiResponseDTO<DmsOrderCancellationResponseDTO>> ProcessOrderCancellationAsync(DmsOrderCancellationDTO dto)
    {
        if (dto == null)
            return ApiResponseDTO<DmsOrderCancellationResponseDTO>.Failure("Payload cannot be null");

        if (string.IsNullOrWhiteSpace(dto.WaybillNo))
            return ApiResponseDTO<DmsOrderCancellationResponseDTO>.Failure("Waybill number is required");

        dto.WaybillNo = dto.WaybillNo.Trim();
        dto.CancellationReason = string.IsNullOrWhiteSpace(dto.CancellationReason)
            ? "Order cancelled in DMS"
            : dto.CancellationReason.Trim();

        var actor = !string.IsNullOrWhiteSpace(dto.CancelledBy) ? dto.CancelledBy.Trim() : "DMS System";
        if (dto.Timestamp == default) dto.Timestamp = DateTime.UtcNow;

        _logger.LogInformation(
            "Processing Integration 5 order cancellation: Waybill {WaybillNo}, StarsTaskId {StarsTaskId}, Reason: {Reason}, By: {Actor}",
            dto.WaybillNo, dto.StarsTaskId, dto.CancellationReason, actor);

        // 1. Task Matching: match by StarsTaskId or WaybillNo
        Backend.Models.Task? task = null;
        if (dto.StarsTaskId != Guid.Empty)
        {
            task = await _db.Tasks
                .Include(t => t.Assignments)
                .FirstOrDefaultAsync(t => t.Id == dto.StarsTaskId);
        }

        TaskDeliveryDetail? detail = null;
        if (dto.StarsTaskId != Guid.Empty)
        {
            detail = await _db.TaskDeliveryDetails
                .FirstOrDefaultAsync(d => d.TaskId == dto.StarsTaskId);
        }

        if (detail == null && !string.IsNullOrWhiteSpace(dto.WaybillNo))
        {
            detail = await _db.TaskDeliveryDetails
                .FirstOrDefaultAsync(d => d.DmsWaybillNo == dto.WaybillNo);
        }

        if (task == null && detail != null)
        {
            task = await _db.Tasks
                .Include(t => t.Assignments)
                .FirstOrDefaultAsync(t => t.Id == detail.TaskId);
        }

        if (task == null)
        {
            _logger.LogInformation(
                "Order cancellation received for unmatched task. Autonomously creating task for Waybill: {WaybillNo}, TaskId: {StarsTaskId}",
                dto.WaybillNo, dto.StarsTaskId);

            var targetTaskId = dto.StarsTaskId != Guid.Empty ? dto.StarsTaskId : Guid.NewGuid();
            var creatorId = await _db.Users.Select(u => u.Id).FirstOrDefaultAsync();
            task = new Backend.Models.Task
            {
                Id = targetTaskId,
                Title = $"Delivery Order {dto.WaybillNo}",
                Description = $"Delivery order cancelled in DMS (Waybill: {dto.WaybillNo}). Reason: {dto.CancellationReason}",
                PriorityLevel = PriorityLevel.Medium,
                Status = Backend.Models.Enums.TaskStatus.Completed,
                Classification = TaskClassification.SpecialTask,
                CreatedById = creatorId,
                Deadline = DateTime.UtcNow,
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            };
            _db.Tasks.Add(task);
            await _db.SaveChangesAsync();
            _cache?.Remove(DmsPendingOrdersCacheKey);
        }

        // 2. Preserve FSM (CRITICAL RULE):
        // The original STARS task status remains strictly "Completed" (or its current state). Never rewind or overwrite to Cancelled.
        // Task status is intentionally untouched.
        task.UpdatedAt = DateTime.UtcNow;

        // 3. Update or create TaskDeliveryDetail
        var syncTimestamp = dto.Timestamp.Kind == DateTimeKind.Utc ? dto.Timestamp : dto.Timestamp.ToUniversalTime();

        var allLinkedDetails = await _db.TaskDeliveryDetails
            .Where(d => (dto.StarsTaskId != Guid.Empty && d.TaskId == dto.StarsTaskId) || (!string.IsNullOrWhiteSpace(dto.WaybillNo) && d.DmsWaybillNo == dto.WaybillNo))
            .ToListAsync();

        if (allLinkedDetails.Any())
        {
            foreach (var d in allLinkedDetails)
            {
                d.DmsStatus = "Cancelled";
                d.DmsRawStatus = "Cancelled";
                d.DmsFailureReason = dto.CancellationReason;
                d.DmsLastSyncedAt = syncTimestamp;
                d.SyncStatus = "Synced";
                d.UpdatedAt = DateTime.UtcNow;
                if (string.IsNullOrWhiteSpace(d.DmsWaybillNo))
                {
                    d.DmsWaybillNo = dto.WaybillNo;
                }
            }
            detail = allLinkedDetails.FirstOrDefault(d => dto.StarsTaskId != Guid.Empty && d.TaskId == dto.StarsTaskId)
                     ?? allLinkedDetails.First();
        }
        else
        {
            detail = new TaskDeliveryDetail
            {
                Id = Guid.NewGuid(),
                TaskId = task.Id,
                RecipientName = "Client - " + dto.WaybillNo,
                RecipientContact = "N/A",
                DeliveryAddress = "Delivery Address for Waybill " + dto.WaybillNo,
                Area = string.Empty,
                PackageDescription = task.Title,
                DmsWaybillNo = dto.WaybillNo,
                DmsStatus = "Cancelled",
                DmsRawStatus = "Cancelled",
                DmsFailureReason = dto.CancellationReason,
                DmsLastSyncedAt = syncTimestamp,
                SyncStatus = "Synced",
                CreatedAt = DateTime.UtcNow,
                UpdatedAt = DateTime.UtcNow
            };
            _db.TaskDeliveryDetails.Add(detail);
        }

        // 4. Add Cancellation Remark (TaskComment)
        var commentAuthorId = task.CreatedById != Guid.Empty
            ? task.CreatedById
            : (await _db.Users.Where(u => u.IsActive && !u.IsDeactivated).Select(u => u.Id).FirstOrDefaultAsync());

        var comment = new TaskComment
        {
            Id = Guid.NewGuid(),
            TaskId = task.Id,
            AuthorId = commentAuthorId,
            Content = $"[Order Cancelled in DMS] Waybill: {dto.WaybillNo} | Reason: {dto.CancellationReason} | Cancelled By: {actor} | Recorded: {dto.Timestamp:yyyy-MM-dd HH:mm:ss} UTC",
            CreatedAt = DateTime.UtcNow
        };
        _db.TaskComments.Add(comment);

        await _db.SaveChangesAsync();

        // 5. Notify Coordinator & Manager
        var recipientIds = new HashSet<Guid>();
        if (task.CreatedById != Guid.Empty)
        {
            recipientIds.Add(task.CreatedById);
        }

        if (task.Assignments != null)
        {
            foreach (var a in task.Assignments)
            {
                if (a.AssignedUserId != Guid.Empty)
                    recipientIds.Add(a.AssignedUserId);
            }
        }

        var activeRoles = await _db.Users
            .Where(u => u.IsActive && !u.IsDeactivated && (u.Role == UserRole.Coordinator || u.Role == UserRole.Manager))
            .Select(u => u.Id)
            .ToListAsync();

        foreach (var uid in activeRoles)
        {
            recipientIds.Add(uid);
        }

        if (recipientIds.Any())
        {
            try
            {
                await _notificationService.SendBulkNotificationAsync(
                    recipientIds.ToList(),
                    NotificationType.TaskUpdated,
                    $"Delivery Order Cancelled - {dto.WaybillNo}",
                    $"Delivery order {dto.WaybillNo} for task '{task.Title}' was cancelled in DMS. Reason: {dto.CancellationReason} (Cancelled by: {actor}).",
                    task.Id);
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Failed to dispatch order cancellation notifications for Waybill {WaybillNo}", dto.WaybillNo);
            }
        }

        // 6. Audit Log
        try
        {
            await _auditLogService.LogAsync(
                commentAuthorId,
                AuditActionType.StatusChange,
                "TaskDeliveryDetail",
                detail.Id,
                null,
                $"DMS delivery order {dto.WaybillNo} cancelled. Reason: {dto.CancellationReason}. Action By: {actor}.",
                "DmsIntegration");
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Failed to write audit log for order cancellation on Waybill {WaybillNo}", dto.WaybillNo);
        }

        return ApiResponseDTO<DmsOrderCancellationResponseDTO>.Success(new DmsOrderCancellationResponseDTO
        {
            TaskId = task.Id,
            WaybillNo = dto.WaybillNo,
            ActionTaken = "AddedCancellationRemark",
            Message = $"Processed cancellation for waybill {dto.WaybillNo}. Preserved task status as {task.Status}."
        }, "Delivery order cancellation processed successfully.");
    }

    private static DateTime NormalizeToUtc(DateTime dt)
    {
        if (dt == default) return dt;
        return dt.Kind switch
        {
            DateTimeKind.Utc => dt,
            DateTimeKind.Local => dt.ToUniversalTime(),
            _ => DateTime.SpecifyKind(dt, DateTimeKind.Utc)
        };
    }
}
