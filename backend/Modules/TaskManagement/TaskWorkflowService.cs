using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Backend.Data;
using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;
using Backend.Modules.Notifications;
using Task = System.Threading.Tasks.Task;

namespace Backend.Modules.TaskManagement;

public class TaskWorkflowService : ITaskWorkflowService
{
    private readonly AppDbContext _db;
    private readonly INotificationService _notificationService;
    private readonly IAuditLogService _auditLogService;
    private readonly IServiceProvider _serviceProvider;
    private readonly ILogger<TaskWorkflowService>? _logger;

    public TaskWorkflowService(
        AppDbContext db,
        INotificationService notificationService,
        IAuditLogService auditLogService,
        IServiceProvider serviceProvider,
        ILogger<TaskWorkflowService>? logger = null)
    {
        _db = db;
        _notificationService = notificationService;
        _auditLogService = auditLogService;
        _serviceProvider = serviceProvider;
        _logger = logger;
    }

    private async Task<string?> ValidateEndorsementEvidenceAsync(Guid taskId)
    {
        var invoiceDetail = await _db.TaskFomsInvoiceDetails
            .AsNoTracking()
            .Where(d => d.TaskId == taskId)
            .Select(d => new { d.SignedReceivingCopyUrl })
            .FirstOrDefaultAsync();

        if (invoiceDetail == null)
            return null;

        var hasValidUrl = !string.IsNullOrWhiteSpace(invoiceDetail.SignedReceivingCopyUrl)
            && invoiceDetail.SignedReceivingCopyUrl.StartsWith("http", StringComparison.OrdinalIgnoreCase)
            && !invoiceDetail.SignedReceivingCopyUrl.Contains("stars.blob.core.windows.net", StringComparison.OrdinalIgnoreCase);

        if (hasValidUrl)
            return null;

        var hasTaskAttachment = await _db.TaskAttachments
            .AsNoTracking()
            .AnyAsync(a => a.TaskId == taskId);
        if (hasTaskAttachment)
            return null;

        var hasCommentAttachment = await _db.TaskCommentAttachments
            .AsNoTracking()
            .AnyAsync(a => a.Comment != null && a.Comment.TaskId == taskId);
        if (hasCommentAttachment)
            return null;

        return "Please upload the signed receiving copy attachment before submitting or completing this FOMS endorsement task.";
    }

    private Task<Models.Task?> LoadTaskWithDetailsAsync(Guid taskId)
    {
        return _db.Tasks
            .Include(t => t.Assignments)
                .ThenInclude(a => a.AssignedUser)
            .Include(t => t.CreatedBy)
            .Include(t => t.AssignedDepartment)
            .FirstOrDefaultAsync(t => t.Id == taskId);
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> UpdateStatusAsync(
        Guid taskId, TaskStatusUpdateDTO dto, Guid userId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var user = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new { u.Id, u.Role })
            .FirstOrDefaultAsync();
        if (user is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        var currentStatus = task.Status;
        var newStatus = dto.NewStatus;

        var transitionCheck = ValidateTransition(currentStatus, newStatus, user.Role, task, userId);
        if (!transitionCheck.IsValid)
            return ApiResponseDTO<TaskResponseDTO>.Failure(transitionCheck.ErrorMessage!);

        if (newStatus == Models.Enums.TaskStatus.DonePendingReview || newStatus == Models.Enums.TaskStatus.Completed)
        {
            var evidenceError = await ValidateEndorsementEvidenceAsync(taskId);
            if (evidenceError != null)
                return ApiResponseDTO<TaskResponseDTO>.Failure(evidenceError);
        }

        if (currentStatus == newStatus &&
            string.IsNullOrWhiteSpace(dto.ProgressNotes) &&
            !dto.CompletionPercentage.HasValue)
        {
            return ApiResponseDTO<TaskResponseDTO>.Success(
                await MapToResponseDTOAsync(task, userId),
                "Task status updated successfully");
        }

        task.Status = newStatus;
        if (newStatus == Models.Enums.TaskStatus.Completed)
        {
            task.IsApproved = true;
            task.PushBackComment = null;
        }
        if (!string.IsNullOrWhiteSpace(dto.ProgressNotes))
            task.ProgressNotes = dto.ProgressNotes.Trim();
        if (dto.CompletionPercentage.HasValue)
        {
            var myAssignment = task.Assignments.FirstOrDefault(a => a.AssignedUserId == userId);
            if (myAssignment is not null)
            {
                myAssignment.CompletionPercentage = Math.Clamp(dto.CompletionPercentage.Value, 0, 100);
            }
        }
        task.UpdatedAt = DateTime.UtcNow;

        _auditLogService.StageLog(
            userId,
            AuditActionType.StatusChange,
            "Task",
            taskId,
            ipAddress,
            $"Task status changed from {currentStatus} to {newStatus}",
            "TaskManagement",
            oldValue: currentStatus.ToString(),
            newValue: newStatus.ToString());

        await _db.SaveChangesAsync();

        var assigneeIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (assigneeIds.Count > 0)
        {
            var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
            await _notificationService.SendBulkNotificationAsync(
                assigneeIds,
                NotificationType.TaskUpdated,
                "Task Status Updated",
                $"Task '{taskTitle}' status changed to {newStatus}.",
                task.Id);
        }

        if (newStatus == Models.Enums.TaskStatus.Completed)
        {
            try
            {
                var dmsService = _serviceProvider.GetService<Backend.Modules.DmsIntegration.IDmsIntegrationService>();
                if (dmsService != null && dmsService.IsConfigured)
                {
                    var isDeliveryTask = await _db.TaskDeliveryDetails.AsNoTracking().AnyAsync(d => d.TaskId == taskId)
                        || (task.Title != null && task.Title.StartsWith("[Pre-Delivery]", StringComparison.OrdinalIgnoreCase));
                    if (isDeliveryTask)
                    {
                        var syncResult = await dmsService.CreateDeliveryOrderForTaskAsync(taskId, userId);
                        if (!syncResult.IsSuccess)
                        {
                            _logger?.LogWarning("DMS sync warning for Task {TaskId} on direct completion: {Warning}", taskId, syncResult.Message);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                _logger?.LogError(ex, "Unexpected error dispatching Task {TaskId} to DMS during direct completion", taskId);
            }

            try
            {
                var fomsService = _serviceProvider.GetService<Backend.Modules.FomsIntegration.IFomsIntegrationService>();
                if (fomsService != null)
                {
                    await fomsService.SendInvoiceEndorsementCompletionAsync(taskId, userId);

                    if (await _db.TaskFomsLiquidationDetails.AsNoTracking()
                        .AnyAsync(d => d.TaskId == taskId && d.FomsSyncStatus != "CallbackSuccess"))
                    {
                        await fomsService.SendLiquidationCorrectionCallbackAsync(taskId, userId);
                    }
                }
            }
            catch
            {
                // Task completion should not fail if FOMS callback is temporarily unreachable
            }
        }

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task, userId),
            "Task status updated successfully");
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> UpdateProgressAsync(
        Guid taskId, TaskProgressUpdateDTO dto, Guid userId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var user = await _db.Users
            .AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new { u.Id, u.Role })
            .FirstOrDefaultAsync();
        if (user is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        // Tasks on hold are read-only for the assignee until resumed.
        if (task.Status == Models.Enums.TaskStatus.OnHold)
            return ApiResponseDTO<TaskResponseDTO>.Failure("On Hold tasks cannot be updated until they are resumed");

        var assignment = task.Assignments.FirstOrDefault(a => a.AssignedUserId == userId);
        if (assignment is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("You are not assigned to this task");

        var newPercentage = Math.Clamp(dto.CompletionPercentage, 0, 100);
        var oldPercentage = assignment.CompletionPercentage;
        if (oldPercentage == newPercentage)
            return ApiResponseDTO<TaskResponseDTO>.Success(
                await MapToResponseDTOAsync(task, userId),
                "Progress updated successfully");

        assignment.CompletionPercentage = newPercentage;
        task.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            userId,
            AuditActionType.Update,
            "Task",
            taskId,
            ipAddress,
            $"Task progress percentage changed from {oldPercentage}% to {newPercentage}%",
            "TaskManagement",
            oldValue: $"{oldPercentage}%",
            newValue: $"{newPercentage}%");

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task, userId),
            "Progress updated successfully");
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> ReviewTaskAsync(
        Guid taskId, ReviewTaskDTO dto, Guid reviewerId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var reviewer = await _db.Users.FindAsync(reviewerId);
        if (reviewer is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        if (reviewer.Role != UserRole.Coordinator && reviewer.Role != UserRole.Manager)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Only Coordinators and Managers can review tasks");

        if (task.Status != Models.Enums.TaskStatus.DonePendingReview)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Only tasks in Done/Pending Review status can be reviewed");

        if (dto.IsApproved)
        {
            var evidenceError = await ValidateEndorsementEvidenceAsync(taskId);
            if (evidenceError != null)
                return ApiResponseDTO<TaskResponseDTO>.Failure(evidenceError);

            task.Status = Models.Enums.TaskStatus.Completed;
            task.IsApproved = true;
            task.PushBackComment = null;
            if (!string.IsNullOrWhiteSpace(dto.Remarks))
                task.ReviewRemarks = dto.Remarks.Trim();
            task.UpdatedAt = DateTime.UtcNow;

            await _db.SaveChangesAsync();

            await _auditLogService.LogAsync(
                reviewerId,
                AuditActionType.StatusChange,
                "Task",
                taskId,
                ipAddress,
                $"Task status changed from DonePendingReview to Completed (approved)",
                "TaskManagement",
                oldValue: "DonePendingReview",
                newValue: "Completed");

            var assigneeIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
            if (assigneeIds.Count > 0)
            {
                var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
                await _notificationService.SendBulkNotificationAsync(
                    assigneeIds,
                    NotificationType.TaskCompleted,
                    "Task Completed",
                    $"Task '{taskTitle}' has been approved and completed.",
                    task.Id);
            }

            // Trigger Integration 1: Task Completion -> Delivery Order Creation
            string? dmsSyncWarning = null;
            try
            {
                var dmsService = _serviceProvider.GetService<Backend.Modules.DmsIntegration.IDmsIntegrationService>();
                if (dmsService != null && dmsService.IsConfigured)
                {
                    var isDeliveryTask = await _db.TaskDeliveryDetails.AsNoTracking().AnyAsync(d => d.TaskId == taskId)
                        || (task.Title != null && task.Title.StartsWith("[Pre-Delivery]", StringComparison.OrdinalIgnoreCase));
                    if (isDeliveryTask)
                    {
                        var syncResult = await dmsService.CreateDeliveryOrderForTaskAsync(taskId, reviewerId);
                        if (!syncResult.IsSuccess)
                        {
                            dmsSyncWarning = $"Task approved internally, but DMS sync failed: {syncResult.Message}";
                            _logger?.LogWarning("DMS sync warning for Task {TaskId}: {Warning}", taskId, dmsSyncWarning);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                dmsSyncWarning = "Task approved internally, but DMS sync encountered a connection error.";
                _logger?.LogError(ex, "Unexpected error dispatching Task {TaskId} to DMS during approval", taskId);
            }

            // Trigger FOMS Integration 1 & 5: Task Completion -> Invoice Endorsement / Liquidation Correction Callback
            try
            {
                var fomsService = _serviceProvider.GetService<Backend.Modules.FomsIntegration.IFomsIntegrationService>();
                if (fomsService != null && fomsService.IsConfigured)
                {
                    await fomsService.SendInvoiceEndorsementCompletionAsync(taskId, reviewerId);

                    if (await _db.TaskFomsLiquidationDetails.AsNoTracking()
                        .AnyAsync(d => d.TaskId == taskId && d.FomsSyncStatus != "CallbackSuccess"))
                    {
                        await fomsService.SendLiquidationCorrectionCallbackAsync(taskId, reviewerId);
                    }
                }
            }
            catch
            {
                // Task approval must never fail if FOMS is temporarily unreachable
            }

            return ApiResponseDTO<TaskResponseDTO>.Success(
                await MapToResponseDTOAsync(task),
                dmsSyncWarning ?? "Task approved and officially closed");
        }
        else
        {
            if (string.IsNullOrWhiteSpace(dto.Remarks))
                return ApiResponseDTO<TaskResponseDTO>.Failure(
                    "Remarks are required when returning a task for rework");

            task.Status = Models.Enums.TaskStatus.InProgress;
            task.IsApproved = false;
            task.ReviewRemarks = dto.Remarks.Trim();
            task.PushBackComment = dto.Remarks.Trim();
            task.UpdatedAt = DateTime.UtcNow;

            await _db.SaveChangesAsync();

            await _auditLogService.LogAsync(
                reviewerId,
                AuditActionType.StatusChange,
                "Task",
                taskId,
                ipAddress,
                $"Task status changed from DonePendingReview to InProgress (returned for rework)",
                "TaskManagement",
                oldValue: "DonePendingReview",
                newValue: "InProgress");

            var reworkAssigneeIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
            if (reworkAssigneeIds.Count > 0)
            {
                var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
                await _notificationService.SendBulkNotificationAsync(
                    reworkAssigneeIds,
                    NotificationType.TaskUpdated,
                    "Task Returned for Rework",
                    $"Task '{taskTitle}' has been returned for rework. Remarks: {dto.Remarks}.",
                    task.Id);
            }

            return ApiResponseDTO<TaskResponseDTO>.Success(
                await MapToResponseDTOAsync(task),
                "Task returned for rework");
        }
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> PlaceOnHoldAsync(
        Guid taskId, PlaceOnHoldDTO dto, Guid coordinatorId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var coordinator = await _db.Users.FindAsync(coordinatorId);
        if (coordinator is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        if (coordinator.Role != UserRole.Coordinator && coordinator.Role != UserRole.Manager)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Only Coordinators and Managers can place tasks on hold");

        if (task.Status != Models.Enums.TaskStatus.NotStarted && task.Status != Models.Enums.TaskStatus.InProgress)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Only tasks in Not Started or In Progress status can be placed on hold");

        if (string.IsNullOrWhiteSpace(dto.HoldReason))
            return ApiResponseDTO<TaskResponseDTO>.Failure("Hold reason is required");

        task.PreviousStatus = task.Status;
        task.Status = Models.Enums.TaskStatus.OnHold;
        task.HoldReason = dto.HoldReason.Trim();
        task.HeldAt = DateTime.UtcNow;
        task.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            coordinatorId,
            AuditActionType.StatusChange,
            "Task",
            taskId,
            ipAddress,
            $"Task placed on hold. Reason: {dto.HoldReason}",
            "TaskManagement",
            oldValue: task.PreviousStatus?.ToString(),
            newValue: "OnHold");

        var assigneeIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (assigneeIds.Count > 0)
        {
            var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
            await _notificationService.SendBulkNotificationAsync(
                assigneeIds,
                NotificationType.TaskOnHold,
                "Task On Hold",
                $"Task '{taskTitle}' has been placed on hold. Reason: {dto.HoldReason}.",
                task.Id);
        }

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task),
            "Task placed on hold successfully");
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> ResumeTaskAsync(
        Guid taskId, ResumeTaskDTO dto, Guid coordinatorId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var coordinator = await _db.Users.FindAsync(coordinatorId);
        if (coordinator is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        if (coordinator.Role != UserRole.Coordinator && coordinator.Role != UserRole.Manager)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Only Coordinators and Managers can resume tasks");

        if (task.Status != Models.Enums.TaskStatus.OnHold)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Only tasks in On Hold status can be resumed");

        if (dto.RevisedDeadline <= DateTime.UtcNow)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Revised deadline is required and must be a future date/time");

        if (!task.PreviousStatus.HasValue)
            return ApiResponseDTO<TaskResponseDTO>.Failure(
                "Cannot resume task: previous status not recorded");

        task.Status = task.PreviousStatus.Value;
        task.RevisedDeadline = dto.RevisedDeadline;
        task.Deadline = dto.RevisedDeadline;
        task.PreviousStatus = null;
        task.HoldReason = null;
        task.HeldAt = null;
        task.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            coordinatorId,
            AuditActionType.StatusChange,
            "Task",
            taskId,
            ipAddress,
            $"Task resumed from OnHold to {task.Status}",
            "TaskManagement",
            oldValue: "OnHold",
            newValue: task.Status.ToString());

        var assigneeIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (assigneeIds.Count > 0)
        {
            var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
            await _notificationService.SendBulkNotificationAsync(
                assigneeIds,
                NotificationType.TaskResumed,
                "Task Resumed",
                $"Task '{taskTitle}' has been resumed. New deadline: {dto.RevisedDeadline:MMM dd, yyyy h:mm tt}.",
                task.Id);
        }

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task),
            "Task resumed successfully");
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> CancelTaskAsync(
        Guid taskId, CancelTaskDTO dto, Guid coordinatorId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var coordinator = await _db.Users.FindAsync(coordinatorId);
        if (coordinator is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        if (coordinator.Role != UserRole.Coordinator && coordinator.Role != UserRole.Manager)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Only Coordinators and Managers can cancel tasks");

        if (task.Status == Models.Enums.TaskStatus.Completed)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Completed tasks cannot be cancelled");

        if (task.Status == Models.Enums.TaskStatus.Cancelled)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task is already cancelled");

        if (string.IsNullOrWhiteSpace(dto.CancellationReason))
            return ApiResponseDTO<TaskResponseDTO>.Failure("Cancellation reason is required");

        if (!dto.IsConfirmed)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Cancellation must be confirmed");

        task.PreviousStatus = task.Status;
        task.Status = Models.Enums.TaskStatus.Cancelled;
        task.CancellationReason = dto.CancellationReason.Trim();
        task.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            coordinatorId,
            AuditActionType.StatusChange,
            "Task",
            taskId,
            ipAddress,
            $"Task cancelled. Reason: {dto.CancellationReason}",
            "TaskManagement",
            oldValue: task.PreviousStatus?.ToString() ?? "Unknown",
            newValue: "Cancelled");

        var cancelRecipientIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (task.CreatedById != Guid.Empty)
            cancelRecipientIds.Add(task.CreatedById);
        cancelRecipientIds = cancelRecipientIds.Distinct().ToList();

        if (cancelRecipientIds.Count > 0)
        {
            var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
            await _notificationService.SendBulkNotificationAsync(
                cancelRecipientIds,
                NotificationType.TaskCancelled,
                "Task Cancelled",
                $"Task '{taskTitle}' has been cancelled. Reason: {dto.CancellationReason}.",
                task.Id);
        }

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task),
            "Task cancelled successfully");
    }

    public async Task<ApiResponseDTO<TaskResponseDTO>> RestoreTaskAsync(
        Guid taskId, Guid coordinatorId, string? ipAddress = null)
    {
        var task = await LoadTaskWithDetailsAsync(taskId);

        if (task is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Task not found");

        var coordinator = await _db.Users.FindAsync(coordinatorId);
        if (coordinator is null)
            return ApiResponseDTO<TaskResponseDTO>.Failure("User not found");

        if (coordinator.Role != UserRole.Coordinator && coordinator.Role != UserRole.Manager)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Only Coordinators and Managers can restore tasks");

        if (task.Status != Models.Enums.TaskStatus.Cancelled)
            return ApiResponseDTO<TaskResponseDTO>.Failure("Only cancelled tasks in the bin can be restored");

        var restoredStatus = task.PreviousStatus ?? (task.Assignments.Any() ? Models.Enums.TaskStatus.InProgress : Models.Enums.TaskStatus.NotStarted);
        if (restoredStatus == Models.Enums.TaskStatus.Cancelled || restoredStatus == Models.Enums.TaskStatus.Completed)
            restoredStatus = Models.Enums.TaskStatus.NotStarted;

        task.Status = restoredStatus;
        task.PreviousStatus = null;
        task.CancellationReason = null;
        task.UpdatedAt = DateTime.UtcNow;

        await _db.SaveChangesAsync();

        await _auditLogService.LogAsync(
            coordinatorId,
            AuditActionType.StatusChange,
            "Task",
            taskId,
            ipAddress,
            $"Task restored from Cancelled to {task.Status}",
            "TaskManagement",
            oldValue: "Cancelled",
            newValue: task.Status.ToString());

        var recipientIds = task.Assignments.Select(a => a.AssignedUserId).ToList();
        if (task.CreatedById != Guid.Empty)
            recipientIds.Add(task.CreatedById);
        recipientIds = recipientIds.Distinct().ToList();

        if (recipientIds.Count > 0)
        {
            var taskTitle = task.Title.Length > 50 ? task.Title[..50] + "..." : task.Title;
            await _notificationService.SendBulkNotificationAsync(
                recipientIds,
                NotificationType.TaskResumed,
                "Task Restored",
                $"Task '{taskTitle}' has been restored from the bin.",
                task.Id);
        }

        return ApiResponseDTO<TaskResponseDTO>.Success(
            await MapToResponseDTOAsync(task),
            "Task restored successfully");
    }

    private static readonly Dictionary<(Models.Enums.TaskStatus, UserRole), Models.Enums.TaskStatus[]> AllowedTransitions = new()
    {
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Dispatcher), new[] { Models.Enums.TaskStatus.InProgress } },
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Encoder), new[] { Models.Enums.TaskStatus.InProgress } },
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Courier), new[] { Models.Enums.TaskStatus.InProgress } },
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Accountant), new[] { Models.Enums.TaskStatus.InProgress } },
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Coordinator), new[] { Models.Enums.TaskStatus.InProgress, Models.Enums.TaskStatus.DonePendingReview, Models.Enums.TaskStatus.Completed } },
        { (Models.Enums.TaskStatus.NotStarted, UserRole.Manager), new[] { Models.Enums.TaskStatus.InProgress, Models.Enums.TaskStatus.DonePendingReview, Models.Enums.TaskStatus.Completed } },

        { (Models.Enums.TaskStatus.InProgress, UserRole.Dispatcher), new[] { Models.Enums.TaskStatus.DonePendingReview } },
        { (Models.Enums.TaskStatus.InProgress, UserRole.Encoder), new[] { Models.Enums.TaskStatus.DonePendingReview } },
        { (Models.Enums.TaskStatus.InProgress, UserRole.Courier), new[] { Models.Enums.TaskStatus.DonePendingReview } },
        { (Models.Enums.TaskStatus.InProgress, UserRole.Accountant), new[] { Models.Enums.TaskStatus.DonePendingReview } },
        { (Models.Enums.TaskStatus.InProgress, UserRole.Coordinator), new[] { Models.Enums.TaskStatus.NotStarted, Models.Enums.TaskStatus.DonePendingReview, Models.Enums.TaskStatus.Completed } },
        { (Models.Enums.TaskStatus.InProgress, UserRole.Manager), new[] { Models.Enums.TaskStatus.NotStarted, Models.Enums.TaskStatus.DonePendingReview, Models.Enums.TaskStatus.Completed } },

        { (Models.Enums.TaskStatus.DonePendingReview, UserRole.Coordinator), new[] { Models.Enums.TaskStatus.Completed } },
        { (Models.Enums.TaskStatus.DonePendingReview, UserRole.Manager), new[] { Models.Enums.TaskStatus.Completed } },
    };

    private static (bool IsValid, string? ErrorMessage) ValidateTransition(
        Models.Enums.TaskStatus currentStatus,
        Models.Enums.TaskStatus newStatus,
        UserRole userRole,
        Models.Task task,
        Guid userId)
    {
        if (currentStatus == Models.Enums.TaskStatus.Completed)
            return (false, "Completed tasks cannot be modified");

        if (currentStatus == Models.Enums.TaskStatus.Cancelled)
            return (false, "Cancelled tasks cannot be modified");

        if (currentStatus == Models.Enums.TaskStatus.OnHold)
            return (false, "On Hold tasks must be resumed before status changes");

        if (userRole == UserRole.Coordinator)
        {
            var isCreatorOrAssignee = task.CreatedById == userId || task.Assignments.Any(a => a.AssignedUserId == userId);
            if (!isCreatorOrAssignee)
                return (false, "You do not have permission to update the status of this task");
        }
        else if (userRole != UserRole.Manager)
        {
            var isAssigned = task.Assignments.Any(a => a.AssignedUserId == userId);
            if (!isAssigned)
                return (false, "You are not the assigned employee for this task");
        }

        if (currentStatus == newStatus)
            return (true, null);

        var key = (currentStatus, userRole);
        if (!AllowedTransitions.TryGetValue(key, out var allowedNextStates))
        {
            return (false, $"Invalid status transition from {currentStatus} for role {userRole}");
        }

        if (!allowedNextStates.Contains(newStatus))
        {
            return (false, $"Status sequence violation - cannot transition from {currentStatus} to {newStatus}");
        }

        return (true, null);
    }

    private async Task<TaskResponseDTO> MapToResponseDTOAsync(Models.Task task, Guid? currentUserId = null)
    {
        var createdByEntry = _db.Entry(task).Reference(t => t.CreatedBy);
        if (!createdByEntry.IsLoaded)
            await createdByEntry.LoadAsync();

        var deptEntry = _db.Entry(task).Reference(t => t.AssignedDepartment);
        if (!deptEntry.IsLoaded)
            await deptEntry.LoadAsync();

        var assignmentsEntry = _db.Entry(task).Collection(t => t.Assignments);
        if (!assignmentsEntry.IsLoaded)
            await assignmentsEntry.LoadAsync();

        foreach (var assignment in task.Assignments)
        {
            var userEntry = _db.Entry(assignment).Reference(a => a.AssignedUser);
            if (!userEntry.IsLoaded)
                await userEntry.LoadAsync();
        }

        var myAssignment = currentUserId.HasValue
            ? task.Assignments.FirstOrDefault(a => a.AssignedUserId == currentUserId.Value)
            : null;

        return new TaskResponseDTO
        {
            Id = task.Id,
            Title = task.Title,
            Description = task.Description,
            PriorityLevel = task.PriorityLevel,
            Classification = task.Classification,
            Status = task.Status,
            AssignmentScope = task.AssignmentScope,
            Deadline = task.Deadline,
            IsSLALocked = task.IsSLALocked,
            IsConfidential = task.IsConfidential,
            CreatedById = task.CreatedById,
            CreatedByName = task.CreatedBy is not null
                ? $"{task.CreatedBy.FirstName} {task.CreatedBy.LastName}".Trim()
                : null,
            AssignedDepartmentId = task.AssignedDepartmentId,
            AssignedDepartmentName = task.AssignedDepartment?.Name,
            ProgressNotes = task.ProgressNotes,
            ReviewRemarks = task.ReviewRemarks,
            PushBackComment = task.PushBackComment,
            HoldReason = task.HoldReason,
            CancellationReason = task.CancellationReason,
            IsApproved = task.IsApproved,
            PreviousStatus = task.PreviousStatus,
            RevisedDeadline = task.RevisedDeadline,
            HeldAt = task.HeldAt,
            Assignees = task.Assignments.Select(a => new TaskAssigneeDTO
            {
                UserId = a.AssignedUserId,
                FullName = a.AssignedUser is not null
                    ? $"{a.AssignedUser.FirstName} {a.AssignedUser.MiddleName} {a.AssignedUser.LastName} {a.AssignedUser.Suffix}"
                        .Replace("  ", " ").Trim()
                    : "Unknown",
                EmployeeNumber = a.AssignedUser?.EmployeeNumber ?? "",
                Role = a.AssignedUser?.Role.ToString(),
                CompletionPercentage = a.CompletionPercentage,
            }).ToList(),
            MyCompletionPercentage = myAssignment?.CompletionPercentage,
            AttachmentCount = task.Attachments?.Count ?? 0,
            CreatedAt = task.CreatedAt,
            UpdatedAt = task.UpdatedAt
        };
    }
}