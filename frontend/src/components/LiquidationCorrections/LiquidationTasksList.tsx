import React, { useState, useMemo } from 'react';
import {
    Search,
    AlertTriangle,
    CheckCircle2,
    Clock,
    RefreshCw,
    ExternalLink,
    Paperclip,
    Send,
    AlertOctagon,
    FileText,
    Truck,
    User,
    Calendar,
    DollarSign,
    Loader2,
    PlusCircle,
    Eye
} from 'lucide-react';
import { LiquidationTaskItem, LiquidationTasksListProps, isLiquidationTaskCompleted } from './types';
import SubmitCorrectionModal from './SubmitCorrectionModal';
import { ActionsDropdown, DropdownAction } from '../ui/DataTable';
import '../ui/DataTable.css';
import '../ui/DataTable.css';
import api from '../../api';
import { useToast } from '../Toast/Toast';
import './LiquidationCorrections.css';

export const LiquidationTasksList: React.FC<LiquidationTasksListProps> = ({
    tasks = [],
    loading = false,
    onRefresh,
    onOpenTask,
    userRole = 'Coordinator',
    currentUserId,
    onAttachReceipts,
    onAuthorizeCompletion,
    onRetrySync,
    onCreateTask,
    onViewRecordDetails,
    isAwaitingTask = false,
}) => {
    const { success: toastSuccess, error: toastError } = useToast();

    const [searchQuery, setSearchQuery] = useState<string>('');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [taskStatusFilter, setTaskStatusFilter] = useState<'active' | 'completed' | 'all'>('active');
    const [syncFilter, setSyncFilter] = useState<string>('all');
    const [priorityFilter, setPriorityFilter] = useState<string>('all');

    // Modal state for attaching receipts
    const [modalTask, setModalTask] = useState<LiquidationTaskItem | null>(null);
    const [isModalOpen, setIsModalOpen] = useState<boolean>(false);

    // In-flight action loading states
    const [authorizingTaskId, setAuthorizingTaskId] = useState<string | null>(null);
    const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null);

    // Role check: Only Coordinator or Manager can authorize completion (FR-024)
    const normalizedRole = (userRole || '').toLowerCase();
    const canAuthorize = normalizedRole === 'coordinator' || normalizedRole === 'manager' || normalizedRole === 'admin';

    // Helper: is SLA overdue?
    const isOverdue = (dueDate?: string | null): boolean => {
        if (!dueDate) return false;
        try {
            return new Date(dueDate).getTime() < Date.now();
        } catch {
            return false;
        }
    };

    // Filtered tasks
    const filteredTasks = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();
        return tasks.filter(task => {
            // Task completion status filter (in Active Tasks tab, separate Completed from Active)
            if (!isAwaitingTask && taskStatusFilter !== 'all') {
                const completed = isLiquidationTaskCompleted(task);
                if (taskStatusFilter === 'active' && completed) return false;
                if (taskStatusFilter === 'completed' && !completed) return false;
            }
            // Search query filter
            if (query) {
                const matchReq = (task.requestId || '').toLowerCase().includes(query);
                const matchName = (task.requester || '').toLowerCase().includes(query);
                const matchEmp = (task.requesterEmployeeId || '').toLowerCase().includes(query);
                const matchDel = (task.deliveryReference || '').toLowerCase().includes(query);
                const matchTk = (task.taskNumber || '').toLowerCase().includes(query);
                const matchReason = (task.correctionReason || '').toLowerCase().includes(query);
                if (!matchReq && !matchName && !matchEmp && !matchDel && !matchTk && !matchReason) {
                    return false;
                }
            }

            // Liquidation status filter
            if (statusFilter !== 'all') {
                const s = (task.liquidationStatus || '').toLowerCase();
                if (statusFilter === 'for_correction' && !s.includes('correction')) return false;
                if (statusFilter === 'rejected' && !s.includes('reject')) return false;
            }

            // Sync status filter
            if (syncFilter !== 'all') {
                const sync = (task.fomsSyncStatus || '').toLowerCase();
                if (syncFilter === 'success' && sync !== 'callbacksuccess') return false;
                if (syncFilter === 'failed' && sync !== 'failed') return false;
                if (syncFilter === 'pending' && sync !== 'pending') return false;
            }

            // Priority filter
            if (priorityFilter !== 'all') {
                const isRejected = (task.liquidationStatus || '').toLowerCase().includes('reject');
                const overdue = isOverdue(task.dueDate);
                const effectivePriority = (isRejected || overdue || task.priorityLevel === 'Urgent')
                    ? 'urgent'
                    : (task.priorityLevel || 'High').toLowerCase();

                if (effectivePriority !== priorityFilter) return false;
            }

            return true;
        });
    }, [tasks, searchQuery, statusFilter, taskStatusFilter, isAwaitingTask, syncFilter, priorityFilter]);

    // Handle Open Attach Receipts
    const handleOpenAttachModal = (task: LiquidationTaskItem) => {
        if (onAttachReceipts) {
            onAttachReceipts(task);
        } else {
            setModalTask(task);
            setIsModalOpen(true);
        }
    };

    // Handle Authorize Completion (STARS → FOMS Callback per FR-024)
    const handleAuthorize = async (task: LiquidationTaskItem) => {
        if (onAuthorizeCompletion) {
            onAuthorizeCompletion(task);
            return;
        }

        const taskId = task.taskId || task.id;
        setAuthorizingTaskId(taskId);

        try {
            const res = await api.post(`/api/foms-integration/liquidation-tasks/${taskId}/callback`, {});
            const data = res.data;
            if (data && (data.isSuccess === false || data.success === false)) {
                throw new Error(data.message || 'Callback failed.');
            }
            toastSuccess(`Liquidation task for ${task.requestId} authorized and synced to FOMS.`);
            if (onRefresh) onRefresh();
        } catch (err: any) {
            const errData = err?.response?.data;
            const firstValidationError = errData?.errors ? Object.values(errData.errors).flat()[0] : undefined;
            const msg = errData?.detail || errData?.message || firstValidationError || errData?.title || err?.message || 'Failed to authorize completion and dispatch callback.';
            toastError(String(msg));
        } finally {
            setAuthorizingTaskId(null);
        }
    };

    // Handle Manual Retry Sync
    const handleRetry = async (task: LiquidationTaskItem) => {
        if (onRetrySync) {
            onRetrySync(task);
            return;
        }

        const taskId = task.taskId || task.id;
        setRetryingTaskId(taskId);

        try {
            const res = await api.post(`/api/foms-integration/liquidation-tasks/${taskId}/retry`, {});
            const data = res.data;
            if (data && (data.isSuccess === false || data.success === false)) {
                throw new Error(data.message || 'Retry failed.');
            }
            toastSuccess(`FOMS sync retry succeeded for ${task.requestId}.`);
            if (onRefresh) onRefresh();
        } catch (err: any) {
            const errData = err?.response?.data;
            const firstValidationError = errData?.errors ? Object.values(errData.errors).flat()[0] : undefined;
            const msg = errData?.detail || errData?.message || firstValidationError || errData?.title || err?.message || 'Sync retry failed.';
            toastError(String(msg));
        } finally {
            setRetryingTaskId(null);
        }
    };

    return (
        <div className="table-card foms-table-card" data-testid="liquidation-tasks-list">
            <div className="table-card-header">
                <div>
                    <h3 className="table-card-title" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <FileText size={18} style={{ color: 'var(--teal, #00A99D)' }} />
                        <span>Liquidation Correction Tasks</span>
                    </h3>
                    <p style={{ fontSize: '0.78rem', color: 'var(--tt, #6B7280)', margin: '0.25rem 0 0' }}>
                        Expense liquidation remediation requests routed from FOMS
                    </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <span className="table-card-results-info">
                        {filteredTasks.length} of {tasks.length} tasks
                    </span>
                    {onRefresh && (
                        <button
                            type="button"
                            className="liq-btn liq-btn-outline"
                            onClick={onRefresh}
                            title="Refresh List"
                            data-testid="refresh-tasks-btn"
                        >
                            <RefreshCw size={13} className={loading ? 'spin' : ''} />
                            <span>Refresh</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Filter and Search Bar */}
            <div className="foms-table-controls">
                <div className="foms-table-search-sort-row">
                    <div className="table-card-search-input-wrap" style={{ flex: '1 1 240px', maxWidth: 380, minWidth: 0 }}>
                        <Search size={14} className="table-card-search-icon" />
                        <input
                            type="text"
                            className="table-card-search-input"
                            placeholder="Search Request ID, Courier, Delivery Ref, Task..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            data-testid="liquidation-search-input"
                        />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        {!isAwaitingTask && (
                            <div
                                data-testid="liquidation-task-status-filter"
                                style={{ display: 'inline-flex', borderRadius: 8, border: '1px solid var(--border, #e2e8f0)', overflow: 'hidden', background: '#fff' }}
                            >
                                {([
                                    { key: 'active', label: 'Active' },
                                    { key: 'completed', label: 'Completed' },
                                    { key: 'all', label: 'All' },
                                ] as const).map(opt => {
                                    const active = taskStatusFilter === opt.key;
                                    return (
                                        <button
                                            key={opt.key}
                                            type="button"
                                            data-testid={`task-status-${opt.key}-btn`}
                                            onClick={() => setTaskStatusFilter(opt.key)}
                                            style={{
                                                padding: '6px 10px',
                                                fontSize: '0.78rem',
                                                fontWeight: 600,
                                                border: 'none',
                                                cursor: 'pointer',
                                                background: active ? 'var(--teal, #00A99D)' : 'transparent',
                                                color: active ? '#fff' : 'var(--text-secondary, #64748b)',
                                            }}
                                        >
                                            {opt.label}
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        <select
                            className="dt-filter-select"
                            value={statusFilter}
                            onChange={e => setStatusFilter(e.target.value)}
                            data-testid="liquidation-status-filter"
                        >
                            <option value="all">All Liquidation Statuses</option>
                            <option value="for_correction">For Correction</option>
                            <option value="rejected">Rejected</option>
                        </select>

                        <select
                            className="dt-filter-select"
                            value={priorityFilter}
                            onChange={e => setPriorityFilter(e.target.value)}
                            data-testid="priority-filter"
                        >
                            <option value="all">All Priorities</option>
                            <option value="urgent">Urgent Only</option>
                            <option value="high">High Only</option>
                            <option value="medium">Medium Only</option>
                            <option value="low">Low Only</option>
                        </select>
                    </div>
                </div>
            </div>

            {/* Content Area */}
            {loading ? (
                <div className="liquidation-loading" data-testid="liquidation-loading">
                    <Loader2 size={24} className="spin" color="#2563eb" />
                    <span>Loading liquidation correction tasks...</span>
                </div>
            ) : filteredTasks.length === 0 ? (
                <div className="liquidation-empty" data-testid="liquidation-empty">
                    <FileText className="liquidation-empty-icon" />
                    <div style={{ fontWeight: 600, color: '#334155' }}>No liquidation correction tasks found</div>
                    <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
                        {tasks.length === 0
                            ? 'There are currently no active or pending liquidation corrections routed from FOMS.'
                            : 'No tasks match your selected search or filter criteria.'}
                    </div>
                </div>
            ) : (
                <div className="table-card-scroll">
                    <table className="table-card-data-table" style={{ minWidth: 720 }}>
                        <thead>
                            <tr>
                                <th>Request &amp; Priority</th>
                                <th>Liquidation Status</th>
                                <th>Requester &amp; Delivery</th>
                                <th>Amount &amp; Due Date</th>
                                <th style={{ width: 76, textAlign: 'center' }}>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filteredTasks.map(item => {
                                const isItemOverdue = isOverdue(item.dueDate);
                                const isItemRejected = (item.liquidationStatus || '').toLowerCase().includes('reject');
                                const isUrgent = isItemRejected || isItemOverdue || item.priorityLevel === 'Urgent';
                                const effectivePriority = isUrgent
                                    ? 'Urgent'
                                    : (['High', 'Medium', 'Low'].includes(item.priorityLevel || '') ? item.priorityLevel! : 'High');

                                const isCompleted = isLiquidationTaskCompleted(item);
                                // A Completed task whose callback failed stays visible (retry only), not re-authorizable.
                                const isTaskClosed = isCompleted || item.taskStatus === 'Completed';
                                const isPendingReview = !isTaskClosed && (item.taskStatus === 'DonePendingReview' || item.taskStatus === 'PendingReview' || item.taskStatus === 'Done/Pending Review' || item.correctionStatus === 'Corrected');
                                const isInProgress = !isTaskClosed && !isPendingReview;

                                const syncStatus = item.fomsSyncStatus || 'Pending';
                                const isSyncFailed = syncStatus === 'Failed';
                                const isSyncSuccess = syncStatus === 'CallbackSuccess';

                                const taskId = item.taskId || item.id;

                                return (
                                    <tr
                                        key={item.id || item.requestId}
                                        className={isUrgent ? 'urgent-row' : ''}
                                        data-testid="liquidation-task-row"
                                        data-task-id={taskId}
                                    >
                                        {/* Request & Priority */}
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                                                <div className="liq-req-primary">
                                                    <span>{item.requestId}</span>
                                                    <span
                                                        className={`liq-badge ${effectivePriority === 'Urgent' ? 'liq-badge-urgent' : effectivePriority === 'High' ? 'liq-badge-high' : 'liq-badge-medium'}`}
                                                        data-testid="priority-badge"
                                                    >
                                                        {effectivePriority}
                                                    </span>
                                                </div>
                                                <span className="liq-task-number">
                                                    {isAwaitingTask ? 'Awaiting STARS Task' : `Task #${item.taskNumber || 'TASK'}`}
                                                </span>
                                            </div>
                                        </td>

                                        {/* Liquidation Status Badge */}
                                        <td>
                                            {isCompleted ? (
                                                <span className="liq-badge liq-badge-completed" data-testid="liquidation-status-badge">
                                                    <CheckCircle2 size={11} />
                                                    <span>Completed</span>
                                                </span>
                                            ) : isItemRejected ? (
                                                <span className="liq-badge liq-badge-rejected" data-testid="liquidation-status-badge">
                                                    <AlertOctagon size={11} />
                                                    <span>Rejected</span>
                                                </span>
                                            ) : (
                                                <span className="liq-badge liq-badge-for-correction" data-testid="liquidation-status-badge">
                                                    <AlertTriangle size={11} />
                                                    <span>For Correction</span>
                                                </span>
                                            )}
                                        </td>

                                        {/* Requester & Delivery Metadata Drawer / Cells */}
                                        <td>
                                            <div className="liq-requester-info" data-testid="requester-metadata-cell">
                                                <div className="liq-requester-name">
                                                    <User size={12} style={{ display: 'inline', marginRight: 4, verticalAlign: 'middle' }} />
                                                    {item.requester}
                                                </div>
                                                {item.requesterEmployeeId && (
                                                    <div className="liq-emp-id">
                                                        ID: <strong>{item.requesterEmployeeId}</strong>
                                                    </div>
                                                )}
                                                {item.deliveryReference && (
                                                    <div className="liq-delivery-ref">
                                                        <Truck size={12} />
                                                        <span>{item.deliveryReference}</span>
                                                    </div>
                                                )}
                                            </div>
                                        </td>

                                        {/* Amount & Due Date */}
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                                                {item.amount != null ? (
                                                    <span className="liq-amount">
                                                        ₱{Number(item.amount).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                    </span>
                                                ) : (
                                                    <span style={{ color: '#94a3b8' }}>-</span>
                                                )}
                                                <span style={{ fontSize: '0.72rem', color: isItemOverdue ? '#dc2626' : '#64748b' }}>
                                                    <Calendar size={11} style={{ display: 'inline', marginRight: 3, verticalAlign: 'middle' }} />
                                                    {item.dueDate ? new Date(item.dueDate).toLocaleDateString() : 'No Due Date'}
                                                    {isItemOverdue && ' (Overdue)'}
                                                </span>
                                            </div>
                                        </td>

                                        {/* FSM Action Buttons */}
                                        <td style={{ width: isAwaitingTask ? 210 : 76, textAlign: 'center', whiteSpace: 'nowrap' }}>
                                            {isAwaitingTask && onCreateTask ? (
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                                                    {onViewRecordDetails && (
                                                        <button
                                                            type="button"
                                                            className="liq-btn liq-btn-outline"
                                                            style={{ padding: '0.35rem 0.55rem', fontSize: '0.75rem' }}
                                                            onClick={() => onViewRecordDetails(item)}
                                                            title="View Liquidation Details"
                                                            data-testid="view-liquidation-details-btn"
                                                        >
                                                            <Eye size={13} />
                                                            <span>View</span>
                                                        </button>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className="liq-btn liq-btn-primary"
                                                        style={{
                                                            display: 'inline-flex',
                                                            alignItems: 'center',
                                                            gap: '0.35rem',
                                                            padding: '0.35rem 0.7rem',
                                                            fontSize: '0.76rem',
                                                            fontWeight: 600,
                                                            borderRadius: 6,
                                                            background: 'var(--teal, #00A99D)',
                                                            color: '#fff',
                                                            border: 'none',
                                                            cursor: 'pointer',
                                                        }}
                                                        onClick={() => onCreateTask(item)}
                                                        data-testid="create-liquidation-task-btn"
                                                    >
                                                        <PlusCircle size={13} />
                                                        <span>Create Task</span>
                                                    </button>
                                                </div>
                                            ) : (() => {
                                                const rowActions: DropdownAction[] = [];
                                                if (isInProgress) {
                                                    rowActions.push({
                                                        label: 'Attach Corrected Receipts',
                                                        icon: <Paperclip size={13} />,
                                                        onClick: () => handleOpenAttachModal(item),
                                                    });
                                                }
                                                if (isPendingReview && canAuthorize) {
                                                    rowActions.push({
                                                        label: authorizingTaskId === taskId ? 'Authorizing...' : 'Authorize & Return to FOMS',
                                                        icon: <Send size={13} />,
                                                        variant: 'success',
                                                        onClick: () => handleAuthorize(item),
                                                    });
                                                }
                                                if (isSyncFailed) {
                                                    rowActions.push({
                                                        label: retryingTaskId === taskId ? 'Retrying Sync...' : 'Retry FOMS Sync',
                                                        icon: <RefreshCw size={13} />,
                                                        onClick: () => handleRetry(item),
                                                    });
                                                }
                                                if (onOpenTask) {
                                                    rowActions.push({
                                                        label: 'View Details',
                                                        icon: <ExternalLink size={13} />,
                                                        onClick: () => onOpenTask(taskId),
                                                    });
                                                }

                                                return rowActions.length > 0 ? (
                                                    <div style={{ display: 'inline-flex', justifyContent: 'center' }}>
                                                        <ActionsDropdown actions={rowActions} />
                                                    </div>
                                                ) : null;
                                            })()}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {/* Internal Modal when not handled by parent */}
            {isModalOpen && modalTask && (
                <SubmitCorrectionModal
                    isOpen={isModalOpen}
                    task={modalTask}
                    onClose={() => {
                        setIsModalOpen(false);
                        setModalTask(null);
                    }}
                    onSubmitSuccess={updated => {
                        if (onRefresh) onRefresh();
                    }}
                />
            )}
        </div>
    );
};

export default LiquidationTasksList;
