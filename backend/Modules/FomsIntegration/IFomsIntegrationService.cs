using Backend.Models;
using Backend.Models.DTOs;

namespace Backend.Modules.FomsIntegration;

public interface IFomsIntegrationService
{
    bool IsConfigured { get; }

    /// <summary>
    /// Integration 1 (FOMS → STARS): Receives a finalized invoice from FOMS and creates an endorsement task in STARS.
    /// Idempotent based on InvoiceNumber.
    /// </summary>
    Task<ApiResponseDTO<FomsEndorsementResponseDTO>> CreateEndorsementTaskAsync(FomsEndorsementRequestDTO dto);

    /// <summary>
    /// Integration 1 (STARS → FOMS): Sends completion callback with signed copy URL and received date to FOMS.
    /// Automatically triggered when task is marked Completed (or manually).
    /// </summary>
    Task<ApiResponseDTO<bool>> SendInvoiceEndorsementCompletionAsync(
        Guid taskId, Guid? reviewerId = null, SubmitSignedEndorsementDTO? explicitSubmission = null);

    /// <summary>
    /// Integration 1 / Defect #95: fetches the real invoice PDF from FOMS (X-Api-Key, 5-minute cache).
    /// Returns null when FOMS is unreachable, the invoice is unknown or the payload is not a PDF.
    /// </summary>
    Task<byte[]?> GetEndorsementInvoicePdfAsync(string invoiceNumber);

    /// <summary>
    /// Integration 2 (FOMS → STARS): Real-time payment / invoice workflow status update pushed from FOMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> ProcessPaymentStatusWebhookAsync(FomsPaymentStatusDTO dto);

    /// <summary>
    /// Integration 3 (FOMS → STARS): Overdue accounts collection alert from FOMS aging logic.
    /// Creates a collection follow-up task and routes via Graph Routing / workload distribution.
    /// </summary>
    Task<ApiResponseDTO<FomsEndorsementResponseDTO>> ProcessOverdueAlertWebhookAsync(FomsOverdueAlertDTO dto);

    /// <summary>
    /// Integration 3 (STARS → FOMS): Submits follow-up outcome for a collection task, marks task completed, and dispatches callback to FOMS (FOMS FR-033).
    /// </summary>
    Task<ApiResponseDTO<bool>> SendCollectionOutcomeAsync(
        Guid taskId, SubmitCollectionOutcomeDTO dto, Guid coordinatorId, string coordinatorName);

    /// <summary>
    /// Aggregated client balances and invoice metrics for the STARS dashboard (FR-038).
    /// Supports role-based scoping (Coordinators see managed accounts, Managers/API see company-wide).
    /// </summary>
    Task<ApiResponseDTO<FomsDashboardFinancialSummaryDTO>> GetDashboardFinancialSummaryAsync(
        Guid? requestingUserId = null, Backend.Models.Enums.UserRole? role = null, bool includeTestData = false);

    /// <summary>
    /// Retrieves the FOMS endorsement details linked to a STARS task.
    /// </summary>
    Task<ApiResponseDTO<TaskFomsInvoiceDetail>> GetEndorsementDetailAsync(Guid taskId);

    /// <summary>
    /// Assignee submits actual received date and signed copy URL for an endorsement task.
    /// </summary>
    Task<ApiResponseDTO<TaskFomsInvoiceDetail>> SubmitSignedEndorsementAsync(
        Guid taskId, SubmitSignedEndorsementDTO dto, Guid userId);

    /// <summary>
    /// Multi-system Provisioning: Provisions a new staff/user from STARS into FOMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> ProvisionUserAsync(
        string employeeId,
        string username,
        string? fullName,
        string? email,
        string? password,
        string? role,
        string? phone,
        decimal? salaryRate = null,
        DateTime? dateHired = null,
        string? status = "Active");

    /// <summary>
    /// Integration Check: Queries FOMS to check if an email or employee ID already exists in FOMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> CheckUserExistsInFomsAsync(string? email, string? employeeId = null);

    /// <summary>
    /// Synchronizes a user's updated password to FOMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> SyncPasswordAsync(string employeeId, string newPassword);

    /// <summary>
    /// Integration 4 (FOMS → STARS): Processes real-time client account synchronization webhook.
    /// Idempotent upsert matching on ClientAccountId. Resolves AccountHandler and dispatches alerts for unmatched handlers or invalid payloads.
    /// </summary>
    Task<ApiResponseDTO<FomsClientAccountResponseDTO>> ProcessClientSyncWebhookAsync(FomsClientSyncDTO dto);

    /// <summary>
    /// Integration 4 (FOMS → STARS): Processes bulk client account synchronization webhook (full load).
    /// </summary>
    Task<ApiResponseDTO<int>> ProcessClientBatchSyncWebhookAsync(FomsClientBatchSyncDTO dto);

    /// <summary>
    /// Integration 4 (STARS Internal): Manager assigns a Coordinator to manage a synchronized client account (FR-011).
    /// </summary>
    Task<ApiResponseDTO<FomsPaymentListResultDTO>> GetPaymentsAsync(Guid? requestingUserId, Backend.Models.Enums.UserRole? role, int page, int pageSize, string? status, string? search, bool includeTestData = false);
    Task<ApiResponseDTO<FomsClientAccountResponseDTO>> AssignClientCoordinatorAsync(string clientAccountId, Guid coordinatorId, Guid managerUserId);

    /// <summary>
    /// Integration 4 (STARS Internal): Retrieves client accounts with role-based scoping (Manager sees all, Coordinator sees assigned).
    /// </summary>
    Task<ApiResponseDTO<List<FomsClientAccountResponseDTO>>> GetClientAccountsAsync(Backend.Models.Enums.UserRole role, Guid? userId, bool includeTestData = false, bool forceSync = false);

    /// <summary>
    /// Integration 4 (STARS Internal): Retrieves a single client account with role-based scoping.
    /// </summary>
    Task<ApiResponseDTO<FomsClientAccountResponseDTO>> GetClientAccountByIdAsync(string clientAccountId, Backend.Models.Enums.UserRole role, Guid? userId);

    /// <summary>
    /// Integration 5 (FOMS → STARS): Late/Invalid liquidation flagged in FOMS triggers a Liquidation Correction task in STARS.
    /// Idempotent based on RequestId per FR-044 / FR-035.
    /// </summary>
    Task<ApiResponseDTO<FomsLiquidationCorrectionResponseDTO>> CreateLiquidationCorrectionTaskAsync(FomsLiquidationCorrectionRequestDTO dto);

    /// <summary>
    /// Integration 5 (STARS Internal): Coordinator or Assignee attaches corrected receipt and resolution remarks.
    /// </summary>
    Task<ApiResponseDTO<TaskFomsLiquidationDetail>> SubmitLiquidationCorrectionAsync(Guid taskId, SubmitLiquidationCorrectionDTO dto, Guid coordinatorUserId);

    /// <summary>
    /// Integration 5 (STARS → FOMS): Sends completion callback with corrected receipt reference to FOMS.
    /// Automatically triggered when task is marked Completed (or manually).
    /// </summary>
    Task<ApiResponseDTO<bool>> SendLiquidationCorrectionCallbackAsync(Guid taskId, Guid? reviewerId = null, SubmitLiquidationCorrectionDTO? explicitSubmission = null);

    /// <summary>
    /// Integration 5 (STARS Internal): Manually retries sending the liquidation correction callback to FOMS.
    /// </summary>
    Task<ApiResponseDTO<bool>> RetryLiquidationCorrectionCallbackAsync(Guid taskId, Guid? reviewerId = null);

    /// <summary>
    /// Integration 5: Retrieves liquidation correction details for a specific STARS task.
    /// </summary>
    Task<ApiResponseDTO<TaskFomsLiquidationDetail>> GetLiquidationDetailAsync(Guid taskId);

    /// <summary>
    /// Integration 5: Retrieves all liquidation correction tasks with SQL projection.
    /// </summary>
    Task<ApiResponseDTO<object>> GetLiquidationTasksAsync(bool includeTestData = false);

    /// <summary>
    /// Validates an HMAC-SHA256 signature for a public FOMS attachment download request.
    /// </summary>
    bool ValidateAttachmentSignature(Guid attachmentId, string? signature);

    /// <summary>Builds the HMAC-signed download URL FOMS uses to fetch a STARS task attachment.</summary>
    string BuildSignedAttachmentUrl(Guid attachmentId, string fileName);

    /// <summary>
    /// Updates linked FOMS endorsement/liquidation details with a signed attachment URL and re-dispatches callback if already completed.
    /// </summary>
    System.Threading.Tasks.Task SyncAttachmentToFomsIfLinkedAsync(Guid taskId, Guid attachmentId, string fileName);
}


