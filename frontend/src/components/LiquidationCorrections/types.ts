import type { TaskCreationIntegrationContext } from '../../types/taskCreationIntegration';

export type LiquidationStatus = 'For Correction' | 'Rejected';
export type FomsSyncStatus = 'Pending' | 'CallbackSuccess' | 'Failed';
export type CorrectionProgressStatus = 'PendingCorrection' | 'InProgress' | 'Corrected' | 'Completed';

export interface LiquidationTaskItem {
    id: string;
    taskId: string;
    taskNumber: string;
    requestId: string;
    liquidationId?: number | null;
    requester: string;
    requesterEmployeeId?: string | null;
    deliveryReference?: string | null;
    liquidationStatus: LiquidationStatus | string;
    correctionReason: string;
    dueDate?: string | null;
    amount?: number | null;
    correctionStatus?: CorrectionProgressStatus | string;
    correctedReceiptsUrl?: string | null;
    resolutionRemarks?: string | null;
    fomsSyncStatus: FomsSyncStatus | string;
    lastSyncedAt?: string | null;
    lastSyncError?: string | null;
    createdAt?: string;
    updatedAt?: string;
    assignedCoordinatorName?: string | null;
    taskStatus?: string;
    priorityLevel?: string;
    description?: string | null;
    voucherReference?: string | null;
    leftoverCashReturned?: number | null;
    reimbursementDue?: number | null;
    purpose?: string | null;
    expenseSummary?: string | null;
    supportingNotes?: string | null;
}

export interface SubmitLiquidationCorrectionPayload {
    correctedReceiptsUrl: string;
    resolutionRemarks?: string;
    remarks?: string;
}

export interface LiquidationCorrectionsViewProps {
    showHeader?: boolean;
    initialRequestId?: string;
    userRole?: 'Manager' | 'Coordinator' | 'Operations' | 'Admin' | string;
    currentUserId?: string;
    onOpenTask?: (taskId: string) => void;
    onTaskCreated?: () => void;
    onNavigateToCreateTask?: (ctx: TaskCreationIntegrationContext) => void;
}

export interface LiquidationTasksListProps {
    tasks?: LiquidationTaskItem[];
    loading?: boolean;
    onRefresh?: () => void;
    onOpenTask?: (taskId: string) => void;
    userRole?: string;
    currentUserId?: string;
    onAttachReceipts?: (task: LiquidationTaskItem) => void;
    onAuthorizeCompletion?: (task: LiquidationTaskItem) => void;
    onRetrySync?: (task: LiquidationTaskItem) => void;
    onCreateTask?: (task: LiquidationTaskItem) => void;
    onViewRecordDetails?: (task: LiquidationTaskItem) => void;
    isAwaitingTask?: boolean;
}

export interface SubmitCorrectionModalProps {
    isOpen: boolean;
    task: LiquidationTaskItem | null;
    onClose: () => void;
    onSubmitSuccess?: (updatedTask?: LiquidationTaskItem) => void;
}

export interface ParsedFomsLiquidationInfo {
    isLiquidationTask: boolean;
    requestId: string;
    liquidationId?: number | null;
    requester: string;
    requesterEmployeeId?: string | null;
    deliveryReference?: string | null;
    liquidationStatus: 'For Correction' | 'Rejected' | string;
    correctionReason: string;
    dueDate?: string | null;
    amount?: number | null;
    amountFormatted?: string;
    remarks?: string | null;
    voucherReference?: string | null;
    leftoverCashReturned?: number | null;
    reimbursementDue?: number | null;
    expenseSummary?: string | null;
    supportingNotes?: string | null;
}
