using Backend.Models;
using Backend.Models.DTOs;
using Backend.Models.Enums;

namespace Backend.Modules.DmsIntegration;

public interface IDmsIntegrationService
{
    bool IsConfigured { get; }

    /// <summary>
    /// Attach or update delivery recipient details for a task before or after completion.
    /// </summary>
    Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> UpsertDeliveryDetailAsync(
        Guid taskId, UpsertTaskDeliveryDetailDTO dto, Guid userId);

    /// <summary>
    /// Retrieve delivery recipient details and sync state for a task.
    /// </summary>
    Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> GetDeliveryDetailAsync(Guid taskId);

    /// <summary>
    /// Integration 1: Transmits the completed task's delivery details to DMS to create a delivery order.
    /// Triggered automatically when a Coordinator/Manager reviews and approves a task as Completed.
    /// Safe to retry.
    /// </summary>
    Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> CreateDeliveryOrderForTaskAsync(
        Guid taskId, Guid? reviewerId = null, bool forceApproved = false);

    /// <summary>
    /// Integration 2: Synchronize current delivery order status from DMS for a task.
    /// Uses lightweight read query to avoid redundant order creation, updates tracking milestones,
    /// and auto-completes STARS task if status is Delivered.
    /// </summary>
    Task<ApiResponseDTO<TaskDeliveryDetailResponseDTO>> SyncDeliveryStatusForTaskAsync(
        Guid taskId, Guid? triggeredByUserId = null);

    /// <summary>
    /// Integration 2: Handles incoming delivery status webhook from DMS.
    /// Updates the delivery tracking fields and notifies the task coordinator/manager.
    /// </summary>
    Task<ApiResponseDTO<bool>> ProcessStatusUpdateAsync(DmsStatusWebhookDTO dto);

    /// <summary>
    /// Integration 3: Handles incoming daily/weekly batch of delivery completion records from DMS.
    /// Incorporates the delivery SLA data into STARS performance analytics.
    /// </summary>
    Task<ApiResponseDTO<int>> ProcessPerformanceBatchAsync(DmsPerformanceBatchDTO batch);

    /// <summary>
    /// Returns aggregated on-time vs late metrics from DMS deliveries, optionally filtered by driver.
    /// </summary>
    Task<ApiResponseDTO<DmsPerformanceSummaryDTO>> GetPerformanceSummaryAsync(string? driverId = null);

    /// <summary>
    /// Retrieves all delivery records across tasks for Delivery Summary.
    /// </summary>
    Task<ApiResponseDTO<List<DmsDeliveryItemDTO>>> GetAllDeliveriesAsync();

    /// <summary>
    /// Retrieves delivery orders from DMS that have not yet been assigned to an operational task in STARS.
    /// </summary>
    Task<ApiResponseDTO<List<DmsPendingOrderDTO>>> GetPendingOrdersAsync();

    /// <summary>
    /// Multi-system Provisioning: Provisions a new employee/driver from STARS into DMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> ProvisionEmployeeAsync(
        string employeeId,
        string name,
        string? role,
        string? systemAccess,
        string? temporaryPassword,
        List<string>? areas,
        string? status = "Active");

    /// <summary>
    /// Checks whether an employee ID already exists in DMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> CheckEmployeeExistsInDmsAsync(string employeeId);

    /// <summary>
    /// Retrieve Proof of Delivery (POD) details and preview metadata for a task with RBAC enforcement.
    /// </summary>
    Task<ApiResponseDTO<TaskPodResponseDTO>> GetTaskPodAsync(Guid taskId, Guid requestUserId, UserRole requestUserRole);

    /// <summary>
    /// Download or proxy the Proof of Delivery (POD) file with RBAC enforcement.
    /// </summary>
    Task<(byte[]? FileBytes, string ContentType, string FileName, string ETag)?> DownloadTaskPodAsync(Guid taskId, Guid requestUserId, UserRole requestUserRole);

    /// <summary>
    /// Integration 4: Handles incoming failed delivery / failed pickup event from DMS.
    /// Idempotently creates a follow-up task or appends a remark to an existing open follow-up task.
    /// If attemptCount >= 3, sets result to Return to Sender and sends to DMS.
    /// </summary>
    Task<ApiResponseDTO<DmsFailureFollowUpResponseDTO>> ProcessFailureFollowUpAsync(DmsFailureFollowUpDTO dto);

    /// <summary>
    /// Integration 4: Handles recipient redelivery requests.
    /// </summary>
    Task<ApiResponseDTO<StarsRedeliveryRequestResponseDTO>> ProcessRecipientRedeliveryRequestAsync(StarsRedeliveryRequestDTO dto);

    /// <summary>
    /// Integration 4: Evaluates and processes Coordinator redelivery decisions (Approved, Rejected, Return to Sender) and transmits to DMS.
    /// </summary>
    Task<ApiResponseDTO<StarsRedeliveryDecisionResponseDTO>> ProcessCoordinatorDecisionAsync(StarsRedeliveryDecisionDTO dto, string? approverName = null);

    /// <summary>
    /// Integration 4: Evaluates open follow-up tasks past the 2-day window and marks parcels eligible for Return to Sender in DMS.
    /// </summary>
    Task<ApiResponseDTO<int>> CheckExpiredRedeliveryWindowsAsync();

    /// <summary>
    /// Integration 4: Outbound dispatch to DMS for redelivery decisions.
    /// </summary>
    Task<bool> SendRedeliveryDecisionToDmsAsync(
        string waybillNo,
        string decision,
        DateTime? redeliveryDate,
        string approver,
        string? remarks = null,
        string? followupTaskId = null,
        string? followupTaskRef = null,
        CancellationToken ct = default);

    /// <summary>
    /// Integration 5: Handles incoming delivery order cancellation notification from DMS.
    /// Preserves original task FSM status (Completed), logs cancellation remark,
    /// alerts Coordinator and Manager, and records audit trail.
    /// </summary>
    Task<ApiResponseDTO<DmsOrderCancellationResponseDTO>> ProcessOrderCancellationAsync(DmsOrderCancellationDTO dto);
}
