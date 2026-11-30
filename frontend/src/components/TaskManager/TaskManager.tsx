import React, { useState, useMemo } from 'react';
import { Plus, Package, ClipboardList, Loader2, CheckCircle2, AlertCircle, Archive, Trash2, BarChart3, Lock, Eye, Pencil, Brain, LayoutList, Kanban, GripVertical, Search, Clock, RotateCcw, Truck, ShieldAlert } from 'lucide-react';
import DataTable, { ActionsDropdown } from '../ui/DataTable';
import StatusBadge from '../ui/StatusBadge';
import { formatStatus } from '../../utils/statusUtils';
import StatusCard from '../StatusCard/StatusCard';
import SearchableSelect from '../ui/SearchableSelect';
import FormModal from '../FormModal/FormModal';
import api from '../../api';
import { formatDeadlineWithRemaining, getDeadlineDiffDays } from '../../utils/dateUtils';
import './TaskManager.css';

export interface TMTask {
    id: string;
    name: string;
    taskNumber?: string;
    referenceNumber?: string;
    classification?: string;
    project?: string;
    assignee?: { id: string; name: string };
    assignees?: { id: string; name: string }[];
    priority: 'Urgent' | 'High' | 'Medium' | 'Low';
    status: 'Backlog' | 'To do' | 'In progress' | 'In review' | 'Done' | 'Completed' | 'Cancelled' | 'On hold';
    dueDate?: string;
    startDate?: string;
    progress: number;
    isArchived?: boolean;
    isDeleted?: boolean;
    isConfidential?: boolean;
    isSLALocked?: boolean;
}

export interface ServerPagination {
    currentPage: number;
    totalPages: number;
    totalRecords: number;
    pageSize: number;
    onPageChange: (page: number) => void;
    onPageSizeChange?: (size: number) => void;
}

export interface TaskSummary {
    active: number;
    inProgress: number;
    completed: number;
    overdue: number;
    cancelled?: number;
    onHold?: number;
}

export type TabType = 'active' | 'on_hold' | 'completed' | 'bin';

interface TMProps {
    tasks: TMTask[];
    summary?: TaskSummary;
    teamMembers: { accountId: string; employeeName: string }[];
    onNewTask: () => void;
    onEdit: (id: string) => void;
    onView: (id: string) => void;
    onArchive: (ids: string[]) => void;
    onRestore?: (ids: string[]) => void;
    onDelete: (ids: string[]) => void;
    onMarkDone: (ids: string[]) => void;
    onPushBack?: (taskId: string, remarks: string) => Promise<void> | void;
    onStatusChange?: (taskId: string, newStatus: string) => Promise<void> | void;
    searchQuery?: string;
    onSearchChange?: (val: string) => void;
    filterPrio?: string;
    onFilterPrioChange?: (val: string) => void;
    filterStatus?: string;
    onFilterStatusChange?: (val: string) => void;
    filterDueDate?: string;
    onFilterDueDateChange?: (val: string) => void;
    filterClassification?: string;
    onFilterClassificationChange?: (val: string) => void;
    filterAssignee?: string;
    onFilterAssigneeChange?: (val: string) => void;
    serverPagination?: ServerPagination;
    /** Controlled active tab (optional — enables parent-managed tab state so the
     *  parent can refetch server-paginated tasks with the right status filter). */
    activeTab?: TabType;
    onTabChange?: (tab: TabType) => void;
}

const PRIORITIES: TMTask['priority'][] = ['Urgent', 'High', 'Medium', 'Low'];
const PRIO_COLORS: Record<string, string> = { Urgent: '#dc2626', High: '#ea580c', Medium: '#d97706', Low: '#2563eb' };
const PRIO_BG: Record<string, string> = { Urgent: '#fef2f2', High: '#fff7ed', Medium: '#fffbeb', Low: '#eff6ff' };
const ASSIGNEE_COLORS = ['#4318ff', '#059669', '#dc2626', '#d97706', '#0284c7', '#7c3aed', '#db2777', '#0891b2', '#65a30d', '#c026d3'];
const getAc = (n: string) => ASSIGNEE_COLORS[n.length % ASSIGNEE_COLORS.length];
const fmtDate = (d: string) => { try { return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); } catch { return d; } };

export const isSpecialTask = (c?: string | number): boolean => {
    if (!c && c !== 0) return false;
    const str = String(c).toLowerCase().trim();
    return str === 'special' || str === 'specialtask' || str === '1';
};

export const isFollowUpTask = (name?: string): boolean => {
    if (!name) return false;
    return name.startsWith('Delivery Follow-up - ') || name.startsWith('[Delivery Follow-up]');
};

export const isCollectionTask = (name?: string): boolean => {
    if (!name) return false;
    return name.startsWith('[Collection Follow-up]') || name.includes('Collection Follow-up');
};

const PriorityBadge = ({ p }: { p: string }) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, padding: '1px 8px', borderRadius: 999, fontSize: 11, fontWeight: 700, background: PRIO_BG[p] || '#f1f5f9', color: PRIO_COLORS[p] || '#475569' }}>
        <span style={{ fontSize: 10 }}>{p === 'Urgent' ? '⬆' : p === 'High' ? '↗' : p === 'Medium' ? '→' : '↘'}</span> {p}
    </span>
);

const AssigneeAvatar = ({ name }: { name: string }) => (
    <div style={{ width: 24, height: 24, borderRadius: '50%', background: getAc(name), color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, flexShrink: 0 }} title={name}>
        {(name || '?').charAt(0).toUpperCase()}
    </div>
);

const DueLabel = ({ date, isSLALocked, isCompleted }: { date?: string; isSLALocked?: boolean; isCompleted?: boolean }) => {
    if (!date) return <span style={{ color: '#94a3b8', fontSize: 11 }}>—</span>;
    const diff = getDeadlineDiffDays(date);
    const isOverdue = !isCompleted && diff !== null && diff < 0;
    const isWarning = !isCompleted && diff !== null && diff >= 0 && diff <= 3;
    const labelText = formatDeadlineWithRemaining(date, { isCompleted });

    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                color: isOverdue ? '#dc2626' : isWarning ? '#d97706' : '#64748b',
                fontWeight: isOverdue ? 700 : isWarning ? 600 : 500,
                fontSize: 11,
            }}
        >
            {isSLALocked && <span title="SLA Locked — deadline enforced by system"><Lock size={11} color="#7c1d1d" /></span>}
            {labelText}
        </span>
    );
};

// ─── TaskManager Kanban Board Subcomponent ──────────────────────────────────

interface TMKanbanBoardProps {
    tasks: TMTask[];
    onView: (id: string) => void;
    onEdit: (id: string) => void;
    onMarkDone: (ids: string[]) => void;
    onArchive: (ids: string[]) => void;
    onPushBackRequest: (task: TMTask) => void;
    onStatusChange?: (id: string, newStatus: string) => void;
}

export const TMKanbanBoard: React.FC<TMKanbanBoardProps> = ({ tasks, onView, onEdit, onMarkDone, onArchive, onPushBackRequest, onStatusChange }) => {
    const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
    const [dragOverCol, setDragOverCol] = useState<string | null>(null);

    const todoTasks = useMemo(() => tasks.filter(t => t.status === 'Backlog' || t.status === 'To do'), [tasks]);
    const inProgressTasks = useMemo(() => tasks.filter(t => t.status === 'In progress'), [tasks]);
    const reviewTasks = useMemo(() => tasks.filter(t => t.status === 'In review'), [tasks]);
    const doneTasks = useMemo(() => tasks.filter(t => t.status === 'Done' || t.status === 'Completed'), [tasks]);

    const handleDragStart = (e: React.DragEvent, taskId: string) => {
        setDraggingTaskId(taskId);
        e.dataTransfer.setData('text/plain', taskId);
        e.dataTransfer.effectAllowed = 'move';
    };

    const handleDragEnd = () => {
        setDraggingTaskId(null);
        setDragOverCol(null);
    };

    const handleDragOver = (e: React.DragEvent, colKey: string) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dragOverCol !== colKey) {
            setDragOverCol(colKey);
        }
    };

    const handleDragLeave = (colKey: string) => {
        if (dragOverCol === colKey) {
            setDragOverCol(null);
        }
    };

    const handleDrop = (e: React.DragEvent, colKey: 'todo' | 'in-progress' | 'review' | 'done') => {
        e.preventDefault();
        setDragOverCol(null);
        const taskId = e.dataTransfer.getData('text/plain') || draggingTaskId;
        if (!taskId) {
            setDraggingTaskId(null);
            return;
        }

        const task = tasks.find(t => t.id === taskId);
        if (task) {
            const currentColKey: 'todo' | 'in-progress' | 'review' | 'done' | null =
                task.status === 'Backlog' || task.status === 'To do'
                    ? 'todo'
                    : task.status === 'In progress'
                        ? 'in-progress'
                        : task.status === 'In review'
                            ? 'review'
                            : task.status === 'Done' || task.status === 'Completed'
                                ? 'done'
                                : null;

            if (currentColKey === colKey || currentColKey === 'done') {
                setDraggingTaskId(null);
                return;
            }

            if (colKey === 'done') {
                onMarkDone([taskId]);
            } else if (currentColKey === 'review' && (colKey === 'in-progress' || colKey === 'todo')) {
                onPushBackRequest(task);
            } else if (onStatusChange && colKey === 'in-progress') {
                onStatusChange(taskId, 'In Progress');
            } else if (onStatusChange && colKey === 'review') {
                onStatusChange(taskId, 'Done/Pending Review');
            } else if (onStatusChange && colKey === 'todo') {
                onStatusChange(taskId, 'Not Started');
            } else {
                onEdit(taskId);
            }
        } else {
            if (colKey === 'done') {
                onMarkDone([taskId]);
            } else {
                onEdit(taskId);
            }
        }
        setDraggingTaskId(null);
    };

    const columns: { key: 'todo' | 'in-progress' | 'review' | 'done'; title: string; count: number; items: TMTask[]; icon: React.ReactNode }[] = [
        {
            key: 'todo',
            title: 'To Do / Backlog',
            count: todoTasks.length,
            items: todoTasks,
            icon: <ClipboardList size={14} style={{ color: '#3b82f6' }} />,
        },
        {
            key: 'in-progress',
            title: 'In Progress',
            count: inProgressTasks.length,
            items: inProgressTasks,
            icon: <Loader2 size={14} style={{ color: '#d97706' }} />,
        },
        {
            key: 'review',
            title: 'In Review',
            count: reviewTasks.length,
            items: reviewTasks,
            icon: <Eye size={14} style={{ color: '#6d28d9' }} />,
        },
        {
            key: 'done',
            title: 'Done / Completed',
            count: doneTasks.length,
            items: doneTasks,
            icon: <CheckCircle2 size={14} style={{ color: '#059669' }} />,
        },
    ];

    return (
        <div className="tm-board-container">
            {columns.map(col => {
                const isOver = dragOverCol === col.key;
                return (
                    <div
                        key={col.key}
                        className={`tm-board-column${isOver ? ' drag-over' : ''}`}
                        onDragOver={(e) => handleDragOver(e, col.key)}
                        onDragLeave={() => handleDragLeave(col.key)}
                        onDrop={(e) => handleDrop(e, col.key)}
                    >
                        <div className="tm-board-col-header">
                            <div className="tm-board-col-title-wrap">
                                {col.icon}
                                <span className="tm-board-col-title">{col.title}</span>
                            </div>
                            <span className="tm-board-col-badge">{col.count}</span>
                        </div>

                        <div className="tm-board-col-cards">
                            {col.items.length === 0 ? (
                                <div className="tm-board-empty-col">
                                    <p>No tasks in {col.title}</p>
                                    <span style={{ fontSize: 11, opacity: 0.75 }}>{isOver ? 'Drop task here' : 'Empty'}</span>
                                </div>
                            ) : (
                                col.items.map(t => {
                                    const refDisplay = t.taskNumber || t.referenceNumber || t.id.slice(0, 8).toUpperCase();
                                    const isDragging = draggingTaskId === t.id;
                                    return (
                                        <div
                                            key={t.id}
                                            className={`tm-board-card${isDragging ? ' dragging' : ''}`}
                                            draggable
                                            onDragStart={(e) => handleDragStart(e, t.id)}
                                            onDragEnd={handleDragEnd}
                                            onClick={() => onView(t.id)}
                                        >
                                            <div className="tm-board-card-top">
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <span className="tm-board-card-ref">#{refDisplay}</span>
                                                    <span title="AI Insights" style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--teal, #00A99D)' }}>
                                                        <Brain size={12} />
                                                    </span>
                                                </div>
                                                <PriorityBadge p={t.priority} />
                                            </div>

                                            <div className="tm-board-card-title">{t.name}</div>

                                            {(t.classification || t.isConfidential || isFollowUpTask(t.name) || isCollectionTask(t.name)) && (
                                                <div className="tm-board-card-badges">
                                                    {isCollectionTask(t.name) && (
                                                        <span
                                                            className="tm-collection-badge"
                                                            title="FOMS Delinquent Account Collection Follow-up Task"
                                                            style={{
                                                                display: 'inline-flex',
                                                                alignItems: 'center',
                                                                gap: 3,
                                                                fontSize: 9,
                                                                fontWeight: 700,
                                                                padding: '1px 6px',
                                                                borderRadius: 4,
                                                                background: 'rgba(220, 38, 38, 0.1)',
                                                                color: '#dc2626',
                                                                border: '1px solid rgba(220, 38, 38, 0.25)',
                                                                whiteSpace: 'nowrap',
                                                                letterSpacing: '0.03em'
                                                            }}
                                                        >
                                                            <ShieldAlert size={9} /> COLLECTION FOLLOW-UP
                                                        </span>
                                                    )}
                                                    {isFollowUpTask(t.name) && (
                                                        <span
                                                            className="tm-followup-badge"
                                                            title="DMS Failed Delivery / Pickup Follow-up Task"
                                                            style={{
                                                                display: 'inline-flex',
                                                                alignItems: 'center',
                                                                gap: 3,
                                                                fontSize: 9,
                                                                fontWeight: 700,
                                                                padding: '1px 6px',
                                                                borderRadius: 4,
                                                                background: 'rgba(234, 88, 12, 0.1)',
                                                                color: '#ea580c',
                                                                border: '1px solid rgba(234, 88, 12, 0.25)',
                                                                whiteSpace: 'nowrap',
                                                                letterSpacing: '0.03em'
                                                            }}
                                                        >
                                                            <Truck size={9} /> DELIVERY FOLLOW-UP
                                                        </span>
                                                    )}
                                                    {t.classification && (
                                                        <span
                                                            style={{
                                                                fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 4,
                                                                background: isSpecialTask(t.classification) ? 'rgba(67,24,255,0.08)' : 'rgba(5,150,105,0.08)',
                                                                color: isSpecialTask(t.classification) ? '#4318FF' : '#059669',
                                                                whiteSpace: 'nowrap', letterSpacing: '0.03em'
                                                            }}
                                                        >
                                                            {isSpecialTask(t.classification) ? 'SPECIAL' : 'ROUTINE'}
                                                        </span>
                                                    )}
                                                    {t.isConfidential && (
                                                        <span
                                                            title="Confidential"
                                                            style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9, fontWeight: 700, color: 'var(--status-failed, #ee5d50)', background: 'rgba(238, 93, 80, 0.08)', padding: '1px 6px', borderRadius: 4, whiteSpace: 'nowrap' }}
                                                        >
                                                            <Lock size={9} /> CONFIDENTIAL
                                                        </span>
                                                    )}
                                                </div>
                                            )}



                                            {col.key === 'review' && (
                                                <div className="tm-board-card-review-bar" onClick={e => e.stopPropagation()}>
                                                    <button
                                                        type="button"
                                                        className="tm-btn-pushback"
                                                        onClick={() => onPushBackRequest(t)}
                                                        title="Push back task for employee rework"
                                                    >
                                                        <RotateCcw size={11} /> Push Back
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="tm-btn-approve"
                                                        onClick={() => onMarkDone([t.id])}
                                                        title="Approve and mark completed"
                                                    >
                                                        <CheckCircle2 size={11} /> Approve
                                                    </button>
                                                </div>
                                            )}

                                            <div className="tm-board-card-meta">
                                                <div>
                                                    {t.assignee ? (
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                                                            <AssigneeAvatar name={t.assignee.name} />
                                                            <span style={{ fontSize: 11, color: '#1e293b' }}>{t.assignee.name}</span>
                                                        </div>
                                                    ) : (
                                                        <span style={{ color: '#94a3b8', fontSize: 11 }}>Unassigned</span>
                                                    )}
                                                </div>

                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                    <DueLabel date={t.dueDate} isSLALocked={t.isSLALocked} isCompleted={t.status === 'Done' || t.status === 'Completed' || t.status === 'Cancelled'} />
                                                    <div className="tm-board-card-actions" onClick={e => e.stopPropagation()}>
                                                        <ActionsDropdown
                                                            actions={[
                                                                { label: 'View Details', icon: <Eye size={13} />, onClick: () => onView(t.id) },
                                                                { label: 'Edit Task', icon: <Pencil size={13} />, onClick: () => onEdit(t.id) },
                                                                ...(t.status === 'In review' ? [
                                                                    {
                                                                        label: 'Push Back for Rework',
                                                                        icon: <RotateCcw size={13} />,
                                                                        onClick: () => onPushBackRequest(t),
                                                                        variant: 'danger' as const,
                                                                    },
                                                                ] : []),
                                                                ...(t.status !== 'Done' && t.status !== 'Completed' ? [
                                                                    { label: t.status === 'In review' ? 'Approve & Mark Done' : 'Mark Done', icon: <CheckCircle2 size={13} />, onClick: () => onMarkDone([t.id]), variant: 'success' as const }
                                                                ] : []),
                                                                {
                                                                    label: 'Archive',
                                                                    icon: <Trash2 size={13} />,
                                                                    onClick: () => onArchive([t.id]),
                                                                    variant: 'danger' as const
                                                                }
                                                            ]}
                                                        />
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

// ─── Push Back / Return for Rework Modal ──────────────────────────────────────

interface PushBackModalProps {
    task: TMTask;
    isOpen: boolean;
    onClose: () => void;
    onSubmit: (taskId: string, remarks: string) => Promise<void> | void;
}

const PushBackModal: React.FC<PushBackModalProps> = ({ task, isOpen, onClose, onSubmit }) => {
    const [remarks, setRemarks] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    if (!isOpen) return null;

    const handleSubmit = async (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        if (!remarks.trim()) {
            setError('Please provide specific remarks or revision instructions for the employee.');
            return;
        }
        setError('');
        setSubmitting(true);
        try {
            await onSubmit(task.id, remarks.trim());
            onClose();
        } catch (err: any) {
            setError(err?.response?.data?.message || err?.message || 'Failed to push back task.');
        } finally {
            setSubmitting(false);
        }
    };

    const refDisplay = task.taskNumber || task.referenceNumber || task.id.slice(0, 8).toUpperCase();

    return (
        <FormModal
            isOpen={isOpen}
            onClose={onClose}
            title="Push Back Task for Rework"
            subtitle={`Returning: ${task.name}`}
            size="md"
            confirmOnCancel={false}
            onSubmit={handleSubmit}
            footer={
                <>
                    <button type="button" className="btn" onClick={onClose} disabled={submitting}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="btn btn-danger"
                        onClick={handleSubmit}
                        disabled={submitting || !remarks.trim()}
                        style={{
                            background: '#dc2626',
                            color: '#ffffff',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            border: 'none',
                            padding: '0 16px',
                            height: 38,
                            borderRadius: 8,
                            fontWeight: 600,
                            cursor: submitting || !remarks.trim() ? 'not-allowed' : 'pointer',
                        }}
                    >
                        {submitting ? (
                            <><Loader2 size={13} className="spin" /> Returning…</>
                        ) : (
                            <><RotateCcw size={13} /> Push Back for Rework</>
                        )}
                    </button>
                </>
            }
        >
            <div style={{ marginBottom: 16 }}>
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '12px 14px',
                        background: '#f8fafc',
                        borderRadius: 8,
                        border: '1px solid #e2e8f0',
                        marginBottom: 16,
                        gap: 12,
                        flexWrap: 'wrap',
                    }}
                >
                    <div>
                        <span style={{ fontSize: 11, color: '#64748b', display: 'block', textTransform: 'uppercase', fontWeight: 600 }}>Task Reference</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: '#1e293b', fontFamily: 'monospace' }}>
                            #{refDisplay}
                        </span>
                    </div>
                    <div>
                        <span style={{ fontSize: 11, color: '#64748b', display: 'block', textTransform: 'uppercase', fontWeight: 600 }}>Assigned Employee</span>
                        <span style={{ fontSize: 13, fontWeight: 600, color: '#1e293b' }}>
                            {task.assignee?.name || 'Unassigned'}
                        </span>
                    </div>
                    <div>
                        <span style={{ fontSize: 11, color: '#64748b', display: 'block', textTransform: 'uppercase', fontWeight: 600 }}>Priority</span>
                        <PriorityBadge p={task.priority} />
                    </div>
                </div>

                <div className="field">
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#1e293b', marginBottom: 6 }}>
                        Revision Instructions / Remarks <span style={{ color: '#dc2626' }}>*</span>
                    </label>
                    <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 8px', lineHeight: 1.4 }}>
                        Specify what needs to be revised or improved. The employee will see these remarks on their dashboard and task view.
                    </p>
                    <textarea
                        className="report-input"
                        rows={4}
                        maxLength={500}
                        value={remarks}
                        onChange={e => { setRemarks(e.target.value); setError(''); }}
                        placeholder="Provide clear revision instructions (e.g., missing supporting document, incorrect invoice total, incomplete task requirements)..."
                        style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            borderRadius: 8,
                            padding: '10px 12px',
                            fontSize: 13,
                            border: error ? '1px solid #dc2626' : '1px solid #cbd5e1',
                            outline: 'none',
                            fontFamily: 'inherit',
                            resize: 'vertical',
                            minHeight: 90,
                        }}
                        autoFocus
                    />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, fontSize: 11 }}>
                        <span style={{ color: '#dc2626', fontWeight: 500 }}>{error}</span>
                        <span style={{ color: remarks.length > 450 ? '#dc2626' : '#94a3b8' }}>{remarks.length}/500</span>
                    </div>
                </div>
            </div>
        </FormModal>
    );
};

export default function TaskManager({
    tasks, teamMembers, onNewTask, onEdit, onView, onArchive, onRestore, onDelete, onMarkDone,
    onPushBack,
    onStatusChange: externalStatusChange,
    summary,
    searchQuery: externalSearch,
    onSearchChange,
    filterPrio: externalFilterPrio,
    onFilterPrioChange,
    filterStatus: externalFilterStatus,
    onFilterStatusChange,
    filterDueDate: externalFilterDueDate,
    onFilterDueDateChange,
    filterClassification: externalFilterClassification,
    onFilterClassificationChange,
    filterAssignee: externalFilterAssignee,
    onFilterAssigneeChange,
    serverPagination,
    activeTab: controlledTab,
    onTabChange: controlledTabChange,
}: TMProps) {
    const [viewMode, setViewMode] = useState<'table' | 'board'>('table');
    const [internalTab, setInternalTab] = useState<TabType>('active');
    const tab = controlledTab !== undefined ? controlledTab : internalTab;
    const [pushBackTask, setPushBackTask] = useState<TMTask | null>(null);
    const [internalSearch, setInternalSearch] = useState('');
    const [internalFilterPrio, setInternalFilterPrio] = useState('');
    const [internalFilterStatus, setInternalFilterStatus] = useState('');
    const [internalFilterDueDate, setInternalFilterDueDate] = useState('');
    const [internalFilterClassification, setInternalFilterClassification] = useState('');
    const [internalFilterAssignee, setInternalFilterAssignee] = useState('');
    const [page, setPage] = useState(1);

    const search = externalSearch !== undefined ? externalSearch : internalSearch;
    const filterPrio = externalFilterPrio !== undefined ? externalFilterPrio : internalFilterPrio;
    const filterStatus = externalFilterStatus !== undefined ? externalFilterStatus : internalFilterStatus;
    const filterDueDate = externalFilterDueDate !== undefined ? externalFilterDueDate : internalFilterDueDate;
    const filterClassification = externalFilterClassification !== undefined ? externalFilterClassification : internalFilterClassification;
    const filterAssignee = externalFilterAssignee !== undefined ? externalFilterAssignee : internalFilterAssignee;

    const assigneeOptions = useMemo(() => {
        return teamMembers.map(m => ({ value: m.accountId, label: m.employeeName }));
    }, [teamMembers]);

    const handleSearch = (val: string) => {
        if (onSearchChange) onSearchChange(val); else setInternalSearch(val);
        setPage(1);
    };
    const handlePrioChange = (val: string) => {
        if (onFilterPrioChange) onFilterPrioChange(val); else setInternalFilterPrio(val);
        setPage(1);
    };
    const handleStatusChange = (val: string) => {
        if (onFilterStatusChange) onFilterStatusChange(val); else setInternalFilterStatus(val);
        setPage(1);
    };
    const handleDueDateChange = (val: string) => {
        if (onFilterDueDateChange) onFilterDueDateChange(val); else setInternalFilterDueDate(val);
        setPage(1);
    };
    const handleClassificationChange = (val: string) => {
        if (onFilterClassificationChange) onFilterClassificationChange(val); else setInternalFilterClassification(val);
        setPage(1);
    };
    const handleAssigneeChange = (val: string) => {
        if (onFilterAssigneeChange) onFilterAssigneeChange(val); else setInternalFilterAssignee(val);
        setPage(1);
    };
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

    const toggleSelect = (id: string) => {
        setSelectedIds(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
    };
    const toggleSelectAll = () => {
        if (selectedIds.size === paginated.length) setSelectedIds(new Set());
        else setSelectedIds(new Set(paginated.map(t => t.id)));
    };

    const availableStatuses: string[] = useMemo(() => {
        if (tab === 'active') return ['Backlog', 'To do', 'In progress', 'In review', 'Overdue'];
        if (tab === 'on_hold') return ['On hold', 'Overdue'];
        if (tab === 'completed') return ['Done', 'Completed'];
        return ['Cancelled'];
    }, [tab]);

    const tabTasks = useMemo(() => {
        if (tab === 'active') return tasks.filter(t => t.status !== 'Done' && (t.status as string) !== 'Completed' && t.status !== 'Cancelled' && (t.status as string) !== 'Canceled' && t.status !== 'On hold' && (t.status as string) !== 'OnHold' && !t.isArchived && !t.isDeleted);
        if (tab === 'on_hold') return tasks.filter(t => (t.status === 'On hold' || (t.status as string) === 'OnHold') && !t.isArchived && !t.isDeleted);
        if (tab === 'completed') return tasks.filter(t => (t.status === 'Done' || (t.status as string) === 'Completed') && !t.isArchived && !t.isDeleted);
        return tasks.filter(t => t.isArchived || t.isDeleted || t.status === 'Cancelled' || (t.status as string) === 'Canceled');
    }, [tasks, tab]);

    const filtered = useMemo(() => {
        let list = [...tabTasks];
        const q = search.toLowerCase().trim();
        if (q) list = list.filter(t => t.name.toLowerCase().includes(q) || (t.assignee?.name || '').toLowerCase().includes(q) || (t.project || '').toLowerCase().includes(q));
        if (filterPrio) list = list.filter(t => t.priority === filterPrio);
        if (filterStatus) {
            const fsLower = filterStatus.toLowerCase();
            if (fsLower === 'overdue') {
                const now = new Date();
                list = list.filter(t => {
                    if (t.status === 'Done' || (t.status as string) === 'Completed' || t.status === 'Cancelled' || (t.status as string) === 'Canceled') return false;
                    if (!t.dueDate) return false;
                    try {
                        return new Date(t.dueDate) < now;
                    } catch {
                        return false;
                    }
                });
            } else if (fsLower === 'done' || fsLower === 'completed') {
                list = list.filter(t => t.status === 'Done' || (t.status as string) === 'Completed');
            } else if (fsLower === 'in progress' || fsLower === 'inprogress') {
                list = list.filter(t => t.status === 'In progress' || (t.status as string) === 'InProgress');
            } else if (fsLower === 'in review' || fsLower === 'pending admin review') {
                list = list.filter(t => t.status === 'In review' || (t.status as string) === 'Pending Admin Review');
            } else if (fsLower === 'on hold' || fsLower === 'onhold') {
                list = list.filter(t => t.status === 'On hold' || (t.status as string) === 'On Hold');
            } else {
                list = list.filter(t => t.status.toLowerCase() === fsLower);
            }
        }
        if (filterDueDate) {
            list = list.filter(t => {
                if (!t.dueDate) return false;
                try {
                    const d = new Date(t.dueDate);
                    if (isNaN(d.getTime())) return t.dueDate.startsWith(filterDueDate);
                    const year = d.getFullYear();
                    const month = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    const localDateStr = `${year}-${month}-${day}`;
                    return localDateStr === filterDueDate || t.dueDate.startsWith(filterDueDate);
                } catch {
                    return t.dueDate.startsWith(filterDueDate);
                }
            });
        }
        if (filterClassification) {
            list = list.filter(t => {
                if (filterClassification === 'special') return isSpecialTask(t.classification);
                if (filterClassification === 'routine') return !isSpecialTask(t.classification);
                return t.classification === filterClassification;
            });
        }
        if (filterAssignee) {
            const target = filterAssignee.toLowerCase().trim();
            list = list.filter(t =>
                (t.assignee?.id && t.assignee.id.toLowerCase().trim() === target) ||
                (t.assignee?.name && t.assignee.name.toLowerCase().trim() === target) ||
                (t.assignees && t.assignees.some(a => (a.id && a.id.toLowerCase().trim() === target) || (a.name && a.name.toLowerCase().trim() === target)))
            );
        }
        return list;
    }, [tabTasks, search, filterPrio, filterStatus, filterDueDate, filterClassification, filterAssignee]);

    const totalPages = serverPagination?.totalPages ?? Math.ceil(filtered.length / 8);
    const paginated = serverPagination ? filtered : filtered.slice((page - 1) * 8, page * 8);
    const totalInProgress = summary?.inProgress ?? tasks.filter(t => (t.status === 'In progress' || (t.status as string) === 'InProgress') && !t.isArchived && !t.isDeleted).length;
    const totalDone = summary?.completed ?? tasks.filter(t => (t.status === 'Done' || (t.status as string) === 'Completed') && !t.isArchived && !t.isDeleted).length;
    const totalOverdue = summary?.overdue ?? tasks.filter(t => t.status !== 'Done' && (t.status as string) !== 'Completed' && t.status !== 'Cancelled' && t.status !== 'On hold' && !t.isArchived && !t.isDeleted && t.dueDate).filter(t => { try { return new Date(t.dueDate!) < new Date(); } catch { return false; } }).length;
    const activeTotal = summary?.active ?? tabTasks.length;
    const completionRate = summary ? (activeTotal + totalDone > 0 ? Math.round(totalDone / (activeTotal + totalDone) * 100) : 0) : (tasks.length ? Math.round(totalDone / tasks.length * 100) : 0);

    const handleTabChange = (key: string) => {
        const next = key as TabType;
        setPage(1);
        setInternalFilterStatus('');
        if (next !== 'active') {
            setViewMode('table');
        }
        if (onFilterStatusChange) onFilterStatusChange('');
        if (controlledTabChange) controlledTabChange(next);
        else setInternalTab(next);
    };
    const handlePageChange = (p: number) => { setPage(p); };

    const activeStats = tab === 'active' ? [
        { label: 'Active', value: activeTotal, icon: <ClipboardList size={18} />, variant: 'teal' as const, subtext: `${activeTotal} task${activeTotal !== 1 ? 's' : ''}` },
        { label: 'In Progress', value: totalInProgress, icon: <Loader2 size={18} />, variant: 'warning' as const, subtext: 'Currently active' },
        { label: 'Completed', value: totalDone, icon: <CheckCircle2 size={18} />, variant: 'success' as const, subtext: `${completionRate}% completion rate` },
        { label: 'Overdue', value: totalOverdue, icon: <AlertCircle size={18} />, variant: totalOverdue > 0 ? 'danger' as const : 'teal' as const, subtext: totalOverdue > 0 ? 'Needs attention' : 'No overdue tasks' },
    ] : tab === 'on_hold' ? [
        { label: 'On Hold', value: summary?.onHold ?? tabTasks.length, icon: <Clock size={18} />, variant: 'warning' as const, subtext: 'Paused tasks' },
    ] : tab === 'completed' ? [
        { label: 'Completed', value: totalDone, icon: <CheckCircle2 size={18} />, variant: 'success' as const, subtext: 'Finished tasks' },
        { label: 'On Time', value: tabTasks.filter(t => t.progress >= 100).length, icon: <ClipboardList size={18} />, variant: 'teal' as const, subtext: 'Completed on schedule' },
        { label: 'Rate', value: `${completionRate}%`, icon: <BarChart3 size={18} />, variant: 'success' as const, subtext: 'Completion rate' },
    ] : [
        { label: 'Archived', value: tabTasks.filter(t => t.isArchived).length, icon: <Archive size={18} />, variant: 'warning' as const, subtext: 'Archived tasks' },
        { label: 'Cancelled', value: summary?.cancelled ?? tabTasks.filter(t => t.status === 'Cancelled').length, icon: <AlertCircle size={18} />, variant: 'danger' as const, subtext: 'Cancelled tasks' },
        { label: 'Total', value: summary?.cancelled ?? tabTasks.length, icon: <ClipboardList size={18} />, variant: 'teal' as const, subtext: 'In bin' },
    ];

    return (
        <div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${activeStats.length}, 1fr)`, gap: 12, marginBottom: 16 }}>
                {activeStats.map(s => (
                    <StatusCard key={s.label} icon={s.icon} label={s.label} value={s.value} subtext={s.subtext} variant={s.variant} />
                ))}
            </div>

            {viewMode === 'board' && tab === 'active' ? (
                <div className="card table-card">
                    {/* ── Tabs ── */}
                    <div className="table-card-tabs">
                        {[
                            { key: 'active', label: 'Active', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#3b82f6', display: 'inline-block' }} />, badge: summary?.active ?? tasks.filter(t => t.status !== 'Done' && (t.status as string) !== 'Completed' && t.status !== 'Cancelled' && (t.status as string) !== 'Canceled' && t.status !== 'On hold' && (t.status as string) !== 'OnHold' && !t.isArchived && !t.isDeleted).length },
                            { key: 'on_hold', label: 'On Hold', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f59e0b', display: 'inline-block' }} />, badge: summary?.onHold ?? tasks.filter(t => (t.status === 'On hold' || (t.status as string) === 'OnHold') && !t.isArchived && !t.isDeleted).length },
                            { key: 'completed', label: 'Completed', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#16a34a', display: 'inline-block' }} />, badge: summary?.completed ?? tasks.filter(t => (t.status === 'Done' || (t.status as string) === 'Completed') && !t.isArchived && !t.isDeleted).length },
                            { key: 'bin', label: 'Bin', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#94a3b8', display: 'inline-block' }} />, badge: summary?.cancelled ?? tasks.filter(t => t.isArchived || t.isDeleted || t.status === 'Cancelled' || (t.status as string) === 'Canceled').length },
                        ].map(({ key, label, icon, badge }) => (
                            <button key={key} onClick={() => handleTabChange(key)} className={`table-card-tab-btn${tab === key ? ' active' : ''}`}>
                                {icon}<span>{label}</span>
                                {badge !== undefined && typeof badge === 'number' && badge > 0 && <span className={`table-card-tab-badge${tab === key ? ' active' : ''}`}>{badge}</span>}
                                {badge !== undefined && typeof badge === 'string' && badge !== '0' && badge !== '' && <span className={`table-card-tab-badge${tab === key ? ' active' : ''}`}>{badge}</span>}
                            </button>
                        ))}
                    </div>

                    {/* ── Header: Title on Left, View Toggle & New Task on Right ── */}
                    <div className="table-card-header">
                        <h3 className="table-card-title">Task Manager</h3>
                        <div className="table-card-header-right">
                            {tab === 'active' && (
                                <div className="tm-view-toggle-group">
                                    <button
                                        type="button"
                                        className={`tm-view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
                                        onClick={() => setViewMode('table')}
                                        title="Table View"
                                    >
                                        <LayoutList size={13} /> Table
                                    </button>
                                    <button
                                        type="button"
                                        className={`tm-view-toggle-btn ${viewMode === 'board' ? 'active' : ''}`}
                                        onClick={() => setViewMode('board')}
                                        title="Board View"
                                    >
                                        <Kanban size={13} /> Board
                                    </button>
                                </div>
                            )}
                            {tab === 'active' && (
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={onNewTask}
                                    style={{ height: 36, padding: '0 14px', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 8 }}
                                >
                                    <Plus size={14} /> New Task
                                </button>
                            )}
                        </div>
                    </div>

                    {/* ── Toolbar: Search & Filters ── */}
                    <div style={{ padding: '16px 20px 0' }}>
                        <div className="dt-toolbar">
                            <div className="dt-toolbar-left">
                                <div className="table-card-search-input-wrap">
                                    <Search size={14} className="table-card-search-icon" />
                                    <input
                                        type="text"
                                        placeholder="Search tasks, assignees…"
                                        value={search}
                                        onChange={e => handleSearch(e.target.value)}
                                        className="table-card-search-input"
                                    />
                                </div>
                                <select value={filterPrio} onChange={e => handlePrioChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                                    <option value="">All Priorities</option>
                                    {PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
                                </select>
                                <select value={filterClassification} onChange={e => handleClassificationChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                                    <option value="">All Classifications</option>
                                    <option value="routine">Routine Daily</option>
                                    <option value="special">Special Task</option>
                                </select>
                                <select value={filterStatus} onChange={e => handleStatusChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                                    <option value="">All Statuses</option>
                                    {availableStatuses.map(s => <option key={s} value={s}>{formatStatus(s)}</option>)}
                                </select>
                                <SearchableSelect
                                    value={filterAssignee}
                                    onChange={handleAssigneeChange}
                                    options={assigneeOptions}
                                    placeholder="All Assignees"
                                    searchPlaceholder="Search assignees..."
                                    width={160}
                                />
                            </div>
                        </div>
                    </div>

                    {/* Board Content */}
                    <div style={{ padding: '0 20px 20px' }}>
                        <TMKanbanBoard
                            tasks={filtered}
                            onView={onView}
                            onEdit={onEdit}
                            onMarkDone={onMarkDone}
                            onArchive={onArchive}
                            onPushBackRequest={setPushBackTask}
                            onStatusChange={externalStatusChange}
                        />
                    </div>
                </div>
            ) : (
                <DataTable
                    tabs={[
                        { key: 'active', label: 'Active', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#3b82f6', display: 'inline-block' }} />, badge: summary?.active ?? tasks.filter(t => t.status !== 'Done' && t.status !== 'Cancelled' && t.status !== 'On hold' && !t.isArchived && !t.isDeleted).length },
                        { key: 'on_hold', label: 'On Hold', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#f59e0b', display: 'inline-block' }} />, badge: summary?.onHold ?? tasks.filter(t => t.status === 'On hold' && !t.isArchived && !t.isDeleted).length },
                        { key: 'completed', label: 'Completed', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#16a34a', display: 'inline-block' }} />, badge: summary?.completed ?? tasks.filter(t => t.status === 'Done' && !t.isArchived && !t.isDeleted).length },
                        { key: 'bin', label: 'Bin', icon: <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#94a3b8', display: 'inline-block' }} />, badge: summary?.cancelled ?? tasks.filter(t => t.isArchived || t.isDeleted || t.status === 'Cancelled').length },
                    ]}
                    activeTab={tab}
                    onTabChange={handleTabChange}
                    title="Task Manager"
                    headerRight={
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            {tab === 'active' && (
                                <div className="tm-view-toggle-group">
                                    <button
                                        type="button"
                                        className={`tm-view-toggle-btn ${viewMode === 'table' ? 'active' : ''}`}
                                        onClick={() => setViewMode('table')}
                                        title="Table View"
                                    >
                                        <LayoutList size={13} /> Table
                                    </button>
                                    <button
                                        type="button"
                                        className={`tm-view-toggle-btn ${viewMode === 'board' ? 'active' : ''}`}
                                        onClick={() => setViewMode('board')}
                                        title="Board View"
                                    >
                                        <Kanban size={13} /> Board
                                    </button>
                                </div>
                            )}
                            {tab === 'active' && (
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={onNewTask}
                                    style={{ height: 36, padding: '0 14px', fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6, borderRadius: 8 }}
                                >
                                    <Plus size={14} /> New Task
                                </button>
                            )}
                        </div>
                    }
                    searchQuery={search}
                    onSearchChange={handleSearch}
                    searchPlaceholder="Search by task, assignee, project…"
                    filterElements={tab !== 'bin' ? <>
                        <select value={filterStatus} onChange={e => handleStatusChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                            <option value="">All Statuses</option>
                            {availableStatuses.map(s => <option key={s} value={s}>{formatStatus(s)}</option>)}
                        </select>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <input
                                type="date"
                                value={filterDueDate}
                                onChange={e => handleDueDateChange(e.target.value)}
                                title="Filter by due date"
                                style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 8px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer', color: filterDueDate ? '#0f172a' : '#64748b' }}
                            />
                            {filterDueDate && (
                                <button
                                    type="button"
                                    onClick={() => handleDueDateChange('')}
                                    title="Clear due date filter"
                                    style={{ height: 36, padding: '0 8px', borderRadius: 8, border: '1px solid var(--border)', background: '#fff', fontSize: 12, color: '#64748b', cursor: 'pointer' }}
                                >
                                    Clear
                                </button>
                            )}
                        </div>
                        <select value={filterPrio} onChange={e => handlePrioChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                            <option value="">All Priorities</option>
                            {PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
                        </select>
                        <select value={filterClassification} onChange={e => handleClassificationChange(e.target.value)} style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 10px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}>
                            <option value="">All Classifications</option>
                            <option value="routine">Routine Daily</option>
                            <option value="special">Special Task</option>
                        </select>
                        <SearchableSelect
                            value={filterAssignee}
                            onChange={handleAssigneeChange}
                            options={assigneeOptions}
                            placeholder="All Assignees"
                            searchPlaceholder="Search assignees..."
                            width={160}
                        />
                    </> : undefined}
                    headers={['', '#', 'Task', 'Assignee', 'Priority', 'Due Date', 'Status', '']}
                    loading={false}
                    emptyMessage="No tasks found."
                    emptyIcon={<Package size={20} />}
                    totalRecords={serverPagination?.totalRecords ?? filtered.length}
                    currentPage={serverPagination?.currentPage ?? page}
                    totalPages={totalPages}
                    onPageChange={serverPagination?.onPageChange ?? handlePageChange}
                    pageSize={serverPagination?.pageSize}
                    pageSizeOptions={serverPagination?.onPageSizeChange ? [8, 15, 30, 50] : undefined}
                    onPageSizeChange={serverPagination?.onPageSizeChange}
                >
                    {paginated.map(t => {
                        const refDisplay = t.taskNumber || t.referenceNumber || t.id.slice(0, 8).toUpperCase();
                        const isChecked = selectedIds.has(t.id);
                        return (
                            <tr key={t.id} onClick={() => tab !== 'bin' ? onView(t.id) : null} style={{ cursor: tab !== 'bin' ? 'pointer' : 'default', opacity: tab === 'bin' ? 0.75 : 1 }}>
                                <td onClick={e => e.stopPropagation()} style={{ textAlign: 'center' }}>
                                    <input type="checkbox" checked={isChecked} onChange={() => toggleSelect(t.id)} style={{ cursor: 'pointer' }} />
                                </td>
                                <td style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, letterSpacing: '0.04em', whiteSpace: 'nowrap' }}>#{refDisplay}</td>
                                <td style={{ fontWeight: 600, color: tab === 'bin' ? '#94a3b8' : '#0f172a', textDecoration: tab === 'bin' ? 'line-through' : 'none' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                        <span>{t.name}</span>
                                        {tab !== 'bin' && (
                                            <span title="AI Insights available — click to view" style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--teal, #00A99D)', cursor: 'help' }}>
                                                <Brain size={13} />
                                            </span>
                                        )}
                                        {isCollectionTask(t.name) && tab !== 'bin' && (
                                            <span
                                                className="tm-collection-badge"
                                                title="FOMS Delinquent Account Collection Follow-up Task"
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 3,
                                                    fontSize: 9,
                                                    fontWeight: 700,
                                                    padding: '1px 6px',
                                                    borderRadius: 4,
                                                    background: 'rgba(220, 38, 38, 0.1)',
                                                    color: '#dc2626',
                                                    border: '1px solid rgba(220, 38, 38, 0.25)',
                                                    whiteSpace: 'nowrap',
                                                    letterSpacing: '0.03em'
                                                }}
                                            >
                                                <ShieldAlert size={9} /> COLLECTION FOLLOW-UP
                                            </span>
                                        )}
                                        {isFollowUpTask(t.name) && tab !== 'bin' && (
                                            <span
                                                className="tm-followup-badge"
                                                title="DMS Failed Delivery / Pickup Follow-up Task"
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: 3,
                                                    fontSize: 9,
                                                    fontWeight: 700,
                                                    padding: '1px 6px',
                                                    borderRadius: 4,
                                                    background: 'rgba(234, 88, 12, 0.1)',
                                                    color: '#ea580c',
                                                    border: '1px solid rgba(234, 88, 12, 0.25)',
                                                    whiteSpace: 'nowrap',
                                                    letterSpacing: '0.03em'
                                                }}
                                            >
                                                <Truck size={9} /> DELIVERY FOLLOW-UP
                                            </span>
                                        )}
                                        {t.classification && tab !== 'bin' && (
                                            <span
                                                style={{
                                                    fontSize: 9, fontWeight: 700, padding: '1px 6px', borderRadius: 4,
                                                    background: isSpecialTask(t.classification) ? 'rgba(67,24,255,0.08)' : 'rgba(5,150,105,0.08)',
                                                    color: isSpecialTask(t.classification) ? '#4318FF' : '#059669',
                                                    whiteSpace: 'nowrap', letterSpacing: '0.03em'
                                                }}
                                            >
                                                {isSpecialTask(t.classification) ? 'SPECIAL' : 'ROUTINE'}
                                            </span>
                                        )}
                                        {t.isConfidential && tab !== 'bin' && (
                                            <span
                                                title="Confidential — only Coordinators and Manager can view"
                                                style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9, fontWeight: 700, color: 'var(--status-failed, #ee5d50)', background: 'rgba(238, 93, 80, 0.08)', padding: '1px 6px', borderRadius: 4, whiteSpace: 'nowrap', letterSpacing: '0.04em' }}
                                            >
                                                <Lock size={9} /> CONFIDENTIAL
                                            </span>
                                        )}
                                    </div>
                                </td>
                                <td>{t.assignee ? <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}><AssigneeAvatar name={t.assignee.name} /><span style={{ fontSize: 13 }}>{t.assignee.name}</span></div> : <span style={{ color: '#94a3b8' }}>—</span>}</td>
                                <td><PriorityBadge p={t.priority} /></td>
                                <td><DueLabel date={t.dueDate} isSLALocked={t.isSLALocked} isCompleted={t.status === 'Done' || t.status === 'Completed' || t.status === 'Cancelled'} /></td>
                                <td>
                                    <StatusBadge status={t.status} size="sm" />
                                </td>
                                <td onClick={e => e.stopPropagation()} style={{ textAlign: 'center' }}>
                                    <ActionsDropdown
                                        actions={[
                                            ...(tab !== 'bin' ? [
                                                { label: 'View Details', icon: <Eye size={12} />, onClick: () => onView(t.id) },
                                                { label: 'Edit', icon: <Pencil size={12} />, onClick: () => onEdit(t.id) },
                                                ...(t.status === 'In review' ? [
                                                    { label: 'Push Back for Rework', icon: <RotateCcw size={12} />, onClick: () => setPushBackTask(t), variant: 'danger' as const },
                                                ] : []),
                                                ...(t.status !== 'Done' && t.status !== 'Completed' ? [
                                                    { label: t.status === 'In review' ? 'Approve & Mark Done' : 'Mark Done', icon: <CheckCircle2 size={12} />, onClick: () => onMarkDone([t.id]), variant: 'success' as const }
                                                ] : []),
                                                { label: 'Archive', icon: <Trash2 size={12} />, onClick: () => { onArchive([t.id]); setSelectedIds(p => { const n = new Set(p); n.delete(t.id); return n; }); }, variant: 'danger' as const },
                                            ] as const : [
                                                { label: 'View Details', icon: <Eye size={12} />, onClick: () => onView(t.id) },
                                                { label: 'Restore', icon: <CheckCircle2 size={12} />, onClick: () => onRestore?.([t.id]), variant: 'success' as const },
                                                { label: 'Delete Permanently', icon: <Trash2 size={12} />, onClick: () => { onDelete([t.id]); setSelectedIds(p => { const n = new Set(p); n.delete(t.id); return n; }); }, variant: 'danger' as const },
                                            ] as const),
                                        ]}
                                    />
                                </td>
                            </tr>
                        );
                    })}
                </DataTable>
            )}

            {selectedIds.size > 0 && (viewMode === 'table' || tab !== 'active') && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 16px', background: '#f8fafc', border: '0.5px solid #e2e8f0', borderRadius: 8, marginTop: 12, fontSize: 13 }}>
                    <span style={{ fontWeight: 600, color: '#1e293b' }}>{selectedIds.size} selected</span>
                    {tab !== 'bin' && <button onClick={() => { onMarkDone([...selectedIds]); setSelectedIds(new Set()); }} style={{ padding: '4px 10px', borderRadius: 6, border: '0.5px solid #e2e8f0', background: '#fff', fontSize: 12, cursor: 'pointer' }}>Mark done</button>}
                    {tab !== 'bin' && <button onClick={() => { onArchive([...selectedIds]); setSelectedIds(new Set()); }} style={{ padding: '4px 10px', borderRadius: 6, border: '0.5px solid #e2e8f0', background: '#fff', fontSize: 12, cursor: 'pointer', color: '#d97706' }}>Archive</button>}
                    {tab === 'bin' && onRestore && <button onClick={() => { onRestore([...selectedIds]); setSelectedIds(new Set()); }} style={{ padding: '4px 10px', borderRadius: 6, border: '0.5px solid #e2e8f0', background: '#fff', fontSize: 12, cursor: 'pointer' }}>Restore</button>}
                    <button onClick={() => { onDelete([...selectedIds]); setSelectedIds(new Set()); }} style={{ padding: '4px 10px', borderRadius: 6, border: '0.5px solid #e2e8f0', background: '#fff', fontSize: 12, cursor: 'pointer', color: '#dc2626' }}>Delete</button>
                </div>
            )}

            {pushBackTask && (
                <PushBackModal
                    task={pushBackTask}
                    isOpen={!!pushBackTask}
                    onClose={() => setPushBackTask(null)}
                    onSubmit={async (taskId, remarks) => {
                        if (onPushBack) {
                            await onPushBack(taskId, remarks);
                        } else {
                            await api.patch(`/api/Task/${taskId}/review`, {
                                isApproved: false,
                                remarks,
                            });
                        }
                    }}
                />
            )}
        </div>
    );
}
