import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import SpeedexLogo from '../../assets/SpeedexLogo.jpg';
import {
    LayoutDashboard,
    Award,
    ClipboardList,
    UserCircle2,
    CheckCircle2,
    Clock,
    AlertCircle,
    ChevronRight,
    X,
    Save,
    Eye,
    EyeOff,
    Pencil,
    Lock,
    User,
    Phone,
    Loader2,
    Hash,
    Shield,

    FileText,
    Plus,
    ChevronDown,
    ChevronUp,
    ChevronLeft,
    MessageSquare,
    RefreshCw,
    LogOut,
    Mail,
    Activity,
    Search,
    Bell,
    Paperclip,
    Download,
    Lightbulb,
    PauseCircle,
    LayoutGrid,
    LayoutList,
    GripVertical,
    Kanban,
    Truck,
    MapPin,
    Calendar,
    Users,
    Building2,
} from 'lucide-react';
import { formatDeadlineWithRemaining, getDeadlineDiffDays } from '../../utils/dateUtils';
import './OpEmployee_Dashboard.css';
import { usePreventBackNav } from '../../components/Auth/usePreventBackNav';
import { useToast } from '../../components/Toast/Toast';
import AuthenticatorSetupCard from '../../components/AuthenticatorSetupCard/AuthenticatorSetupCard';
import TrustedDevicesCard from '../../components/TrustedDevicesCard/TrustedDevicesCard';
import GlobalHeader, { NotificationItem } from '../../components/GlobalHeader/GlobalHeader';
import Sidebar from '../../components/Sidebar/Sidebar';
import StatusCard from '../../components/StatusCard/StatusCard';

import FormModal from '../../components/FormModal/FormModal';
import EmptyState from '../../components/ui/EmptyState';
import DataTable from '../../components/ui/DataTable';
import Pagination from '../../components/ui/Pagination';
import TaskComments from '../../components/TaskComments/TaskComments';
import TaskRecommendations from '../../components/TaskRecommendations/TaskRecommendations';
import api from '../../api';
import { performLogout, getTabAuthItem, setTabAuthItem } from '../../components/Auth/authRedirect';
import axios from 'axios';
import AnnouncementsTab from '../../components/AnnouncementsTab/AnnouncementsTab';
import AnnouncementBanner from '../../components/AnnouncementsTab/AnnouncementBanner';
import TaskCharts from '../../components/TaskCharts/TaskCharts';
import NotificationsTab from '../../components/NotificationsTab/NotificationsTab';
import SessionsTab from '../../components/SessionsTab/SessionsTab';
import { EmployeeScorecardView } from '../../components/EmployeeScorecard/EmployeeScorecardView';
import { BarChart2 } from 'lucide-react';
import DateRangePicker from '../../components/ui/DateRangePicker';
import TaskView, { TaskViewTask } from '../../components/TaskView/TaskView';
import TaskCalendarView from '../../components/TaskManager/TaskCalendarView';
import type { TMTask } from '../../components/TaskManager/TaskManager';
import '../../components/TaskManager/TaskManager.css';

// --- Helpers ------------------------------------------------------------------

const getAccountIdFromToken = (): string => {
    try {
        const token = getTabAuthItem('authToken');
        if (!token) return '';
        const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '')));
        return payload['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier']
            ?? payload.nameid
            ?? payload.sub
            ?? payload.nameidentifier
            ?? '';
    } catch { return ''; }
};

// --- Types --------------------------------------------------------------------

export type Priority = 'urgent' | 'high' | 'medium' | 'low';
type TaskStatus = 'pending' | 'assigned' | 'in-progress' | 'pending-review' | 'done' | 'completed' | 'on-hold' | 'overdue' | 'cancelled';
type NavTab = 'dashboard' | 'my-tasks' | 'scorecard' | 'my-teams' | 'profile' | 'activity_logs' | 'announcements' | 'notifications' | 'sessions';

export interface Task {
    id: string;
    name: string;
    description: string;
    deadline: string;
    priority: Priority;
    status: TaskStatus;
    progress: number;
    assignedBy: string;
    createdAt?: string;
    remarks?: string;
    category?: string;
    supportingEvidenceUrl?: string;
    referenceNumber?: string;
    isConfidential?: boolean;
    pushBackComment?: string;
    reviewRemarks?: string;
    holdReason?: string;
    cancellationReason?: string;
    isApproved?: boolean;
}

export interface TaskResponseDTO {
    id?: string;
    taskId?: string;
    title?: string;
    taskTitle?: string;
    description?: string;
    taskDescription?: string;
    classification?: number;
    taskCategory?: string;
    priorityLevel?: number | string;
    priority?: string;
    deadline?: string;
    dueAt?: string;
    status?: number | string;
    taskStatus?: string;
    assignees?: { userId?: string; fullName?: string; employeeNumber?: string; role?: string }[];
    assignedEmployee?: string;
    myCompletionPercentage?: number;
    createdByName?: string;
    createdByEmployee?: string;
    createdAt?: string;
    supportingEvidenceUrl?: string;
    taskNumber?: string;
    taskReferenceNumber?: string;
    isConfidential?: boolean;
    pushBackComment?: string;
    reviewRemarks?: string;
    holdReason?: string;
    cancellationReason?: string;
    isApproved?: boolean;
}

interface UserProfile {
    employeeId: string;
    fullName: string;
    phone: string;
    email: string;
    role: string;
    accountStatus: string;
    presenceStatus?: string;
}



const PRIORITY_LABELS: Record<number, string> = { 0: 'Low', 1: 'Medium', 2: 'High', 3: 'Urgent' };
const STATUS_LABELS: Record<number, string> = { 0: 'Assigned', 1: 'In Progress', 2: 'Pending Admin Review', 3: 'Completed', 4: 'On Hold', 5: 'Cancelled' };
const NOTIF_TYPE_MAP: Record<number, string> = {
    0: 'TaskAssigned', 1: 'TaskUpdated', 2: 'TaskOverdue', 3: 'DeadlineWarning',
    4: 'PushBack', 5: 'TaskCancelled', 6: 'TaskResumed', 7: 'TaskOnHold',
    8: 'TaskCompleted', 9: 'TemplateTaskUnassigned'
};

const normalizeStatusString = (rawStatus: any): string => {
    if (typeof rawStatus === 'number') {
        return STATUS_LABELS[rawStatus] ?? 'Assigned';
    }
    if (typeof rawStatus === 'string') {
        const s = rawStatus.trim();
        const sLower = s.toLowerCase();
        if (sLower === 'cancelled' || sLower === 'canceled') return 'Cancelled';
        if (sLower === 'onhold' || sLower === 'on hold') return 'On Hold';
        if (sLower === 'completed' || sLower === 'done') return 'Completed';
        if (sLower === 'inprogress' || sLower === 'in progress' || sLower === 'in-progress') return 'In Progress';
        if (sLower === 'donependingreview' || sLower === 'pending admin review' || sLower === 'pending review' || sLower === 'pending-review') return 'Pending Admin Review';
        if (sLower === 'notstarted' || sLower === 'assigned' || sLower === 'to do' || sLower === 'todo') return 'Assigned';
        if (sLower === 'draft' || sLower === 'pending') return 'Pending';
        return s;
    }
    return 'Assigned';
};

export const normalizeEmployeePriority = (priorityLevel: any, priority?: any): Priority => {
    const raw = (priorityLevel !== undefined && priorityLevel !== null && priorityLevel !== '')
        ? priorityLevel
        : priority;

    if (raw !== undefined && raw !== null) {
        if (typeof raw === 'number') {
            const labels: Record<number, Priority> = { 0: 'low', 1: 'medium', 2: 'high', 3: 'urgent' };
            if (raw in labels) return labels[raw];
        }
        if (typeof raw === 'string' && raw.trim()) {
            const s = raw.trim().toLowerCase();
            if (s === 'low') return 'low';
            if (s === 'medium') return 'medium';
            if (s === 'high') return 'high';
            if (s === 'urgent') return 'urgent';
        }
    }
    return 'medium';
};

export const dtoToTask = (dto: TaskResponseDTO): Task => {
    const taskId = dto.id ?? dto.taskId ?? '';
    const title = dto.title ?? dto.taskTitle ?? '';
    const description = dto.description ?? dto.taskDescription ?? '';
    const priority = normalizeEmployeePriority(dto.priorityLevel, dto.priority);
    const dueAt = dto.deadline ?? dto.dueAt ?? '';
    const rawStatus = dto.status !== undefined ? dto.status : dto.taskStatus;
    const statusStr = normalizeStatusString(rawStatus);
    const assignedEmployee = dto.assignees?.length ? dto.assignees[0].fullName ?? '' : (dto.assignedEmployee ?? '');
    const createdByEmployee = dto.createdByName ?? dto.createdByEmployee ?? '';

    const statusMap: Record<string, TaskStatus> = {
        Draft: 'pending', Pending: 'pending', Assigned: 'assigned',
        'In Progress': 'in-progress', 'Pending Admin Review': 'pending-review',
        Done: 'done', Completed: 'completed',
        'On Hold': 'on-hold', Cancelled: 'cancelled',
    };
    const status: TaskStatus = statusMap[statusStr] ?? (statusStr.toLowerCase() as TaskStatus) ?? 'pending';
    const defaultProgress: Record<TaskStatus, number> = {
        pending: 0, assigned: 0, 'in-progress': 50, 'pending-review': 90, done: 90, completed: 100, overdue: 0, cancelled: 0, 'on-hold': 0,
    };
    return {
        id: taskId,
        name: title,
        description: description,
        deadline: dueAt ? dueAt.split('T')[0] : '',
        priority,
        status,
        // Use the employee's own reported completion percentage when the
        // backend provides it; fall back to the status-derived default.
        progress: dto.myCompletionPercentage !== undefined && dto.myCompletionPercentage !== null
            ? dto.myCompletionPercentage
            : defaultProgress[status],
        assignedBy: createdByEmployee,
        createdAt: dto.createdAt ?? '',
        category: '',
        supportingEvidenceUrl: dto.supportingEvidenceUrl,
        referenceNumber: dto.taskNumber || dto.taskReferenceNumber,
        isConfidential: dto.isConfidential ?? false,
        pushBackComment: dto.pushBackComment,
        reviewRemarks: dto.reviewRemarks,
        holdReason: dto.holdReason,
        cancellationReason: dto.cancellationReason,
        isApproved: dto.isApproved,
    };
};

// --- Helpers ------------------------------------------------------------------

const fmtDate = (d: string): string => {
    if (!d) return '—';
    return new Date(d + 'T00:00:00').toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric',
    });
};

const AUDIT_ACTION_LABELS: Record<string, string> = {
    Login: 'Login', Logout: 'Logout', Create: 'Create', Read: 'Read', Update: 'Update',
    Delete: 'Delete', StatusChange: 'Status Change', Upload: 'Upload', Export: 'Export',
    AccessDenied: 'Access Denied', BlockedAction: 'Blocked Action', DuplicateOverride: 'Duplicate Override',
};

const formatActionType = (raw?: string): string => {
    if (!raw) return '—';
    if (AUDIT_ACTION_LABELS[raw]) return AUDIT_ACTION_LABELS[raw];
    return raw.replace(/([A-Z])/g, ' $1').trim();
};

const getAuditBadgeStyle = (raw: string): { background: string; color: string } => {
    switch (raw) {
        case 'Login': case 'Create':
            return { background: 'var(--status-active-bg)', color: 'var(--status-active)' };
        case 'Logout':
            return { background: 'var(--status-pending-bg)', color: 'var(--status-pending)' };
        case 'Delete': case 'AccessDenied': case 'BlockedAction':
            return { background: 'var(--status-failed-bg)', color: 'var(--status-failed)' };
        case 'DuplicateOverride':
            return { background: '#ede9fe', color: '#6d28d9' };
        default:
            return { background: 'var(--status-new-bg)', color: 'var(--status-new)' };
    }
};

const fmtChangeValue = (v?: string | null): string => {
    if (!v) return '';
    const s = String(v);
    return s.length > 60 ? s.slice(0, 60) + '…' : s;
};

const renderChanges = (oldValue?: string | null, newValue?: string | null) => {
    if (!oldValue && !newValue) return '—';
    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, fontFamily: 'monospace', wordBreak: 'break-word', overflowWrap: 'anywhere' }}>
            {oldValue ? <span title={String(oldValue)} style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>Old: {fmtChangeValue(oldValue)}</span> : null}
            {newValue ? <span title={String(newValue)} style={{ wordBreak: 'break-word', overflowWrap: 'anywhere' }}>New: {fmtChangeValue(newValue)}</span> : null}
        </div>
    );
};

const isEffectivelyOverdue = (t: Task): boolean =>
    t.status !== 'completed' && t.status !== 'done' && t.status !== 'pending-review' && t.status !== 'assigned' && t.status !== 'on-hold' && t.status !== 'cancelled' && !!t.deadline && new Date(t.deadline + 'T00:00:00') < new Date();

const effectiveStatus = (t: Task): TaskStatus =>
    isEffectivelyOverdue(t) ? 'overdue' : t.status;

const ROLE_MAP: Record<number, string> = { 0: 'Manager', 1: 'Coordinator', 2: 'Dispatcher', 3: 'Encoder', 4: 'Courier', 5: 'Accountant' };
const toDisplayRole = (role: any) => {
    if (typeof role === 'number') return ROLE_MAP[role] || String(role);
    if (typeof role === 'string') {
        const num = parseInt(role, 10);
        if (!isNaN(num)) return ROLE_MAP[num] || role;
        return role;
    }
    return String(role || '');
};

const calcDays = (start: string, end: string): number =>
    Math.round((new Date(end).getTime() - new Date(start).getTime()) / 86400000) + 1;

const getInitials = (name: string): string => {
    if (!name) return 'OP';
    const parts = name.trim().split(/\s+/);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return name.slice(0, 2).toUpperCase();
};

// --- Meta Maps ----------------------------------------------------------------

const statusMeta: Record<string, { label: string; cls: string; icon: React.ReactNode }> = {
    pending: { label: 'Pending', cls: 'badge-blue', icon: <Clock size={11} /> },
    assigned: { label: 'Assigned', cls: 'badge-purple', icon: <Clock size={11} /> },
    'in-progress': { label: 'In Progress', cls: 'badge-amber', icon: <Loader2 size={11} /> },
    'pending-review': { label: 'Pending Review', cls: 'badge-teal', icon: <Eye size={11} /> },
    done: { label: 'Pending Review', cls: 'badge-teal', icon: <CheckCircle2 size={11} /> },
    completed: { label: 'Completed', cls: 'badge-green', icon: <CheckCircle2 size={11} /> },
    'on-hold': { label: 'On Hold', cls: 'badge-gray', icon: <PauseCircle size={11} /> },
    overdue: { label: 'Overdue', cls: 'badge-red', icon: <AlertCircle size={11} /> },
    cancelled: { label: 'Cancelled', cls: 'badge-gray', icon: <AlertCircle size={11} /> },
};

const FSM_EMPLOYEE_TRANSITIONS: Record<string, TaskStatus[]> = {
    pending: ['in-progress'],
    assigned: ['in-progress'],
    'in-progress': ['pending-review'],
    'on-hold': [],
    done: [],
    completed: [],
    cancelled: [],
};

export const priorityMeta: Record<Priority, { cls: string; bar: string }> = {
    urgent: { cls: 'prio-urgent', bar: 'bar-red' },
    high: { cls: 'prio-high', bar: 'bar-red' },
    medium: { cls: 'prio-medium', bar: 'bar-amber' },
    low: { cls: 'prio-low', bar: 'bar-green' },
};

// --- Nav Config ---------------------------------------------------------------

const NAV_GROUPS: { label: string; items: { tab: NavTab; icon: React.FC<any>; label: string }[] }[] = [
    {
        label: 'MAIN MENU',
        items: [
            { tab: 'dashboard', icon: LayoutDashboard, label: 'Dashboard' },
            { tab: 'my-tasks', icon: ClipboardList, label: 'My Tasks' },
        ],
    },
    {
        label: 'WORKFLOW',
        items: [
            { tab: 'scorecard', icon: Award, label: 'My Scorecard' },
        ],
    },
    {
        label: 'PERSONAL',
        items: [
            { tab: 'profile', icon: UserCircle2, label: 'Profile' },
            { tab: 'activity_logs', icon: Activity, label: 'Activity Logs' },
        ],
    },
];

// --- Task Detail Modal --------------------------------------------------------

interface TaskDetailProps {
    task: Task;
    onUpdate: () => void;
    onClose: () => void;
}

const TaskDetail: React.FC<TaskDetailProps> = ({ task, onUpdate, onClose }) => {
    const es = effectiveStatus(task);
    const sm = statusMeta[es];
    const pm = priorityMeta[task.priority];
    const [showComments, setShowComments] = useState(false);
    const [showRecommendations, setShowRecommendations] = useState(false);
    const accountId = getAccountIdFromToken();

    // ── Task attachments (view-only for employees) ──
    const [attachments, setAttachments] = useState<{ id: string; fileName: string; fileSize: number; uploadedByName?: string }[]>([]);
    const [attachmentsLoading, setAttachmentsLoading] = useState(true);
    const [downloadError, setDownloadError] = useState('');
    const [previewAttachment, setPreviewAttachment] = useState<{
        id: string;
        url: string;
        fileName: string;
        mimeType: string;
        isImage: boolean;
    } | null>(null);
    const [loadingPreviewId, setLoadingPreviewId] = useState<string | null>(null);
    const token = getTabAuthItem('authToken') ?? '';

    const inferAttachmentMimeType = (fileName: string): string => {
        const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
        const map: Record<string, string> = {
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            svg: 'image/svg+xml',
            pdf: 'application/pdf',
            txt: 'text/plain',
            csv: 'text/csv',
            json: 'application/json',
        };
        return map[ext] || 'application/octet-stream';
    };

    // ── DMS Delivery Details (Integration 1) ──
    const [deliveryDetail, setDeliveryDetail] = useState<{
        recipientName?: string;
        recipientContact?: string;
        deliveryAddress?: string;
        area?: string;
        packageDescription?: string;
        dmsWaybillNo?: string;
        dmsStatus?: string;
    } | null>(null);

    useEffect(() => {
        let cancelled = false;
        api.get(`/api/dms-integration/tasks/${task.id}/delivery-details`)
            .then(res => {
                if (!cancelled) {
                    const data = res?.data?.data ?? res?.data;
                    if (data && (data.recipientName || data.dmsWaybillNo || data.deliveryAddress)) {
                        setDeliveryDetail(data);
                    }
                }
            })
            .catch(() => { });
        return () => { cancelled = true; };
    }, [task.id]);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setAttachmentsLoading(true);
            setDownloadError('');
            try {
                const res = await api.get(`/api/tasks/${task.id}/attachments`, { pageNumber: 1, pageSize: 100 });
                const json = res.data;
                const d = json?.data;
                const items: any[] = Array.isArray(json) ? json : (Array.isArray(d?.items) ? d.items : (Array.isArray(d) ? d : []));
                if (!cancelled) {
                    setAttachments(items.map((a: any) => ({
                        id: a.id ?? '',
                        fileName: a.fileName ?? '',
                        fileSize: a.fileSize ?? 0,
                        uploadedByName: a.uploadedByName ?? '',
                    })));
                }
            } catch {
                if (!cancelled) setAttachments([]);
            } finally {
                if (!cancelled) setAttachmentsLoading(false);
            }
        };
        load();
        return () => { cancelled = true; };
    }, [task.id]);

    const formatFileSize = (bytes: number): string => {
        if (!bytes) return '';
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    const fetchAttachmentBlob = async (attachmentId: string, fileName: string): Promise<{ blob: Blob; mimeType: string }> => {
        const res = await api.get(`/api/attachments/${attachmentId}/download`, undefined, {
            responseType: 'blob',
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        const rawBlob: Blob = res.data instanceof Blob ? res.data : new Blob([res.data]);
        const inferred = inferAttachmentMimeType(fileName);
        const mimeType = rawBlob.type && rawBlob.type !== 'application/octet-stream' ? rawBlob.type : inferred;
        const typedBlob = rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
        return { blob: typedBlob, mimeType };
    };

    const handleDownloadAttachment = async (attachmentId: string, fileName: string) => {
        setDownloadError('');
        try {
            const { blob } = await fetchAttachmentBlob(attachmentId, fileName);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } catch {
            setDownloadError('Unable to download attachment. The file may no longer be available.');
        }
    };

    const handleViewAttachment = async (attachmentId: string, fileName: string) => {
        setDownloadError('');
        setLoadingPreviewId(attachmentId);
        try {
            const { blob, mimeType } = await fetchAttachmentBlob(attachmentId, fileName);
            const url = URL.createObjectURL(blob);
            const isImage = mimeType.startsWith('image/');
            const isInlineSupported = isImage || mimeType === 'application/pdf' || mimeType.startsWith('text/') || mimeType === 'application/json';
            if (isInlineSupported) {
                if (previewAttachment?.url) URL.revokeObjectURL(previewAttachment.url);
                setPreviewAttachment({ id: attachmentId, url, fileName, mimeType, isImage });
            } else {
                window.open(url, '_blank', 'noopener,noreferrer');
                setTimeout(() => URL.revokeObjectURL(url), 60000);
            }
        } catch {
            setDownloadError('Unable to open attachment preview. The file may no longer be available.');
        } finally {
            setLoadingPreviewId(null);
        }
    };

    const closePreviewAttachment = () => {
        if (previewAttachment?.url) URL.revokeObjectURL(previewAttachment.url);
        setPreviewAttachment(null);
    };

    return (
        <FormModal isOpen onClose={onClose} title={task.isConfidential ? `[CONFIDENTIAL] ${task.name}` : task.name} subtitle={sm.label} size="md"
            footer={
                <div style={{ display: 'flex', gap: 8, width: '100%', justifyContent: 'flex-end' }}>
                    <button className="btn" onClick={onClose}>Close</button>
                    {task.status !== 'completed' && task.status !== 'done' && task.status !== 'on-hold' && (
                        <button className="btn btn-primary" onClick={onUpdate}>
                            <Pencil size={13} /> Update Progress
                        </button>
                    )}
                </div>
            }
        >
            {task.description && (
                <div style={{ marginBottom: 16 }}>
                    <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Description</label>
                    <p style={{ margin: '4px 0 0', fontSize: 14 }}>{task.description}</p>
                </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
                {[
                    { label: 'Deadline', value: formatDeadlineWithRemaining(task.deadline, { isEffectivelyOverdue: effectiveStatus(task) === 'overdue', isCompleted: task.status === 'completed' || task.status === 'done' }) },
                    { label: 'Priority', value: task.priority, style: { textTransform: 'capitalize' as const } },
                    { label: 'Assigned by', value: task.assignedBy },
                    { label: 'Progress', value: `${task.progress}%` },
                    ...(task.referenceNumber ? [{ label: 'Ref #', value: task.referenceNumber }] : []),
                    ...(task.category ? [{ label: 'Category', value: task.category }] : []),
                    ...(task.supportingEvidenceUrl ? [{ label: 'Document', value: task.supportingEvidenceUrl ?? '' }] : []),
                ].map(({ label, value, style }: { label: string; value: string; style?: any }) => (
                    <div key={label}>
                        <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>{label}</label>
                        {label === 'Document' ? (
                            <a href={value} target="_blank" rel="noopener noreferrer"
                                style={{ marginTop: 4, fontSize: 13, color: 'var(--primary)', textDecoration: 'underline', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                <FileText size={13} /> {value.split('/').pop() || 'View'}
                            </a>
                        ) : (
                            <p style={{ margin: '4px 0 0', fontSize: 14, ...(style || {}) }}>{value}</p>
                        )}
                    </div>
                ))}
            </div>


            {/* Delivery Destination & Waybill (DMS Integration 1) */}
            {deliveryDetail && (
                <div style={{
                    marginBottom: 14, padding: '12px 14px', borderRadius: 10,
                    background: deliveryDetail.dmsWaybillNo ? 'rgba(0,169,157,0.06)' : 'var(--bg-input, #f8fafc)',
                    border: '1px solid',
                    borderColor: deliveryDetail.dmsWaybillNo ? 'rgba(0,169,157,0.3)' : 'var(--border)',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                        <span style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--primary, #00A99D)', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Truck size={14} /> Delivery & Dispatch Info (DMS)
                        </span>
                        {deliveryDetail.dmsWaybillNo && (
                            <span style={{
                                fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 4,
                                background: 'rgba(5,150,105,0.12)', color: '#059669', fontFamily: 'monospace'
                            }}>
                                Waybill: {deliveryDetail.dmsWaybillNo}
                            </span>
                        )}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
                        {deliveryDetail.recipientName && (
                            <div>
                                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', fontWeight: 600 }}>Recipient</span>
                                <span style={{ fontWeight: 600 }}>{deliveryDetail.recipientName}</span>
                            </div>
                        )}
                        {deliveryDetail.recipientContact && (
                            <div>
                                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', fontWeight: 600 }}>Contact</span>
                                <span>{deliveryDetail.recipientContact}</span>
                            </div>
                        )}
                        {deliveryDetail.deliveryAddress && (
                            <div style={{ gridColumn: '1 / -1' }}>
                                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', fontWeight: 600 }}>Address</span>
                                <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                    <MapPin size={12} color="var(--primary)" /> {deliveryDetail.deliveryAddress}
                                    {deliveryDetail.area && <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>({deliveryDetail.area})</span>}
                                </span>
                            </div>
                        )}
                        {deliveryDetail.packageDescription && (
                            <div style={{ gridColumn: '1 / -1' }}>
                                <span style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', fontWeight: 600 }}>Package</span>
                                <span>{deliveryDetail.packageDescription}</span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {task.status === 'on-hold' && (
                <div style={{
                    marginBottom: 12, padding: '10px 12px', borderRadius: 8,
                    background: 'rgba(217,119,6,0.08)', border: '1px solid rgba(217,119,6,0.25)',
                    display: 'flex', alignItems: 'flex-start', gap: 8,
                }}>
                    <PauseCircle size={14} style={{ color: '#D97706', marginTop: 1, flexShrink: 0 }} />
                    <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#D97706', marginBottom: 2 }}>
                            Task On Hold — read-only
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {task.holdReason
                                ? <>Reason: {task.holdReason}</>
                                : 'This task has been paused by the assigner and cannot be updated until it is resumed.'}
                        </div>
                    </div>
                </div>
            )}

            {task.status === 'cancelled' && (
                <div style={{
                    marginBottom: 12, padding: '10px 12px', borderRadius: 8,
                    background: 'rgba(238,93,80,0.08)', border: '1px solid rgba(238,93,80,0.25)',
                    display: 'flex', alignItems: 'flex-start', gap: 8,
                }}>
                    <AlertCircle size={14} style={{ color: '#EE5D50', marginTop: 1, flexShrink: 0 }} />
                    <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: '#EE5D50', marginBottom: 2 }}>
                            Task Cancelled — read-only
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                            {task.cancellationReason
                                ? <>Reason: {task.cancellationReason}</>
                                : 'This task was cancelled and is no longer active.'}
                        </div>
                    </div>
                </div>
            )}

            {/* Task Attachments (view-only for employees) */}
            <div style={{ marginBottom: 12 }}>
                <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Paperclip size={13} /> Attachments
                    {attachments.length > 0 && (
                        <span className="tv-attach-count">{attachments.length}</span>
                    )}
                </label>
                {attachmentsLoading ? (
                    <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>Loading attachments…</p>
                ) : attachments.length === 0 ? (
                    <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>No attachments.</p>
                ) : (
                    <div className="tv-attach-list">
                        {attachments.map(a => (
                            <div key={a.id} className="tv-attach-item">
                                <FileText size={15} className="tv-attach-icon" />
                                <div className="tv-attach-info">
                                    <span className="tv-attach-name" title={a.fileName}>{a.fileName}</span>
                                    <span className="tv-attach-meta">
                                        {formatFileSize(a.fileSize)}
                                        {a.uploadedByName && <> · by {a.uploadedByName}</>}
                                    </span>
                                </div>
                                <div className="tv-attach-actions">
                                    <button type="button" className="tv-icon-btn tv-attach-btn" title="View"
                                        disabled={loadingPreviewId === a.id}
                                        onClick={() => handleViewAttachment(a.id, a.fileName)}>
                                        {loadingPreviewId === a.id ? <Loader2 size={13} className="spin" /> : <Eye size={13} />}
                                    </button>
                                    <button type="button" className="tv-icon-btn tv-attach-btn" title="Download"
                                        onClick={() => handleDownloadAttachment(a.id, a.fileName)}>
                                        <Download size={13} />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                {downloadError && (
                    <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--status-failed)', display: 'flex', alignItems: 'center', gap: 6 }}>
                        <AlertCircle size={12} /> {downloadError}
                    </p>
                )}
            </div>
            {previewAttachment && (
                <FormModal
                    isOpen
                    onClose={closePreviewAttachment}
                    title={previewAttachment.fileName}
                    subtitle="Attachment Preview"
                    size="lg"
                    footer={
                        <div style={{ display: 'flex', gap: 8, width: '100%', justifyContent: 'flex-end' }}>
                            <button
                                type="button"
                                className="btn btn-primary"
                                onClick={() => handleDownloadAttachment(previewAttachment.id, previewAttachment.fileName)}
                            >
                                <Download size={13} /> Download
                            </button>
                            <button type="button" className="btn" onClick={closePreviewAttachment}>Close</button>
                        </div>
                    }
                >
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 320, maxHeight: '70vh', overflow: 'auto', background: '#f8fafc', borderRadius: 8, padding: 12 }}>
                        {previewAttachment.isImage ? (
                            <img
                                src={previewAttachment.url}
                                alt={previewAttachment.fileName}
                                style={{ maxWidth: '100%', maxHeight: '65vh', objectFit: 'contain', borderRadius: 6 }}
                            />
                        ) : (
                            <iframe
                                src={previewAttachment.url}
                                title={previewAttachment.fileName}
                                style={{ width: '100%', height: '65vh', border: 'none', borderRadius: 6, background: '#fff' }}
                            />
                        )}
                    </div>
                </FormModal>
            )}
            {task.remarks && (
                <div style={{ marginBottom: 12 }}>
                    <label style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 600 }}>Remarks</label>
                    <p style={{ margin: '4px 0 0', fontSize: 14 }}>{task.remarks}</p>
                </div>
            )}
            {task.pushBackComment && (
                <div style={{ marginBottom: 12, padding: 10, background: 'rgba(238,93,80,0.06)', borderRadius: 8, border: '1px solid rgba(238,93,80,0.15)' }}>
                    <label style={{ fontSize: 12, color: 'var(--status-failed)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <RefreshCw size={12} /> Coordinator Push-Back Comment
                    </label>
                    <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--text-primary)' }}>"{task.pushBackComment}"</p>
                </div>
            )}
            {task.reviewRemarks && (
                <div style={{ marginBottom: 12, padding: 10, background: 'rgba(5,205,153,0.06)', borderRadius: 8, border: '1px solid rgba(5,205,153,0.15)' }}>
                    <label style={{ fontSize: 12, color: 'var(--status-active)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <CheckCircle2 size={12} /> Review Remarks
                    </label>
                    <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--text-primary)' }}>{task.reviewRemarks}</p>
                </div>
            )}

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <div
                    style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}
                    onClick={() => setShowComments(v => !v)}
                >
                    <MessageSquare size={16} />
                    <span style={{ fontWeight: 600, fontSize: 14 }}>Comments</span>
                    {showComments ? <ChevronUp size={14} style={{ marginLeft: 'auto' }} /> : <ChevronDown size={14} style={{ marginLeft: 'auto' }} />}
                </div>
                {showComments && (
                    <div style={{ marginTop: 12, maxHeight: 320, overflowY: 'auto' }}>
                        <TaskComments taskId={task.id} currentEmployeeId={accountId} taskReferenceNumber={task.referenceNumber} />
                    </div>
                )}

                <div
                    style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none', marginTop: 12 }}
                    onClick={() => setShowRecommendations(v => !v)}
                >
                    <Lightbulb size={16} />
                    <span style={{ fontWeight: 600, fontSize: 14 }}>Recommendations</span>
                    {showRecommendations ? <ChevronUp size={14} style={{ marginLeft: 'auto' }} /> : <ChevronDown size={14} style={{ marginLeft: 'auto' }} />}
                </div>
                {showRecommendations && (
                    <div style={{ marginTop: 12, maxHeight: 320, overflowY: 'auto' }}>
                        <TaskRecommendations taskId={task.id} />
                    </div>
                )}
            </div>
        </FormModal>
    );
};

// --- Progress Update Modal ----------------------------------------------------

interface ProgressModalProps {
    task: Task;
    onSave: (id: string, status: TaskStatus, progress: number, remarks: string) => Promise<void>;
    onClose: () => void;
}

const ProgressModal: React.FC<ProgressModalProps> = ({ task, onSave, onClose }) => {
    const baseStatus = task.status === 'overdue' ? 'in-progress' : task.status;
    const [status, setStatus] = useState<TaskStatus>(baseStatus);
    const [progress, setProgress] = useState(task.progress);
    const [remarks, setRemarks] = useState(task.remarks ?? '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [fsmError, setFsmError] = useState('');

    const handleStatusChange = (s: TaskStatus) => {
        const validNext = FSM_EMPLOYEE_TRANSITIONS[baseStatus] ?? [];
        if (!validNext.includes(s)) {
            setFsmError(`Invalid transition: cannot move from "${statusMeta[baseStatus]?.label ?? baseStatus}" to "${statusMeta[s]?.label ?? s}". Status sequence violation detected.`);
            return;
        }
        setFsmError('');
        setStatus(s);
        if (s === 'pending-review') setProgress(100);
        if (s === 'in-progress' && progress === 0) setProgress(25);
    };

    const handleSave = async () => {
        if (status === baseStatus && progress === task.progress && (!remarks.trim() || remarks.trim() === (task.remarks ?? '').trim())) {
            setFsmError('No changes detected. Update the status, progress, or remarks to proceed.');
            return;
        }
        setError('');
        setSaving(true);
        try {
            await onSave(task.id, validNext.length > 0 ? status : baseStatus, progress, remarks);
            onClose();
        } catch (err: any) {
            setError(err.message ?? 'Failed to save. Please try again.');
        } finally {
            setSaving(false);
        }
    };

    const validNext = FSM_EMPLOYEE_TRANSITIONS[baseStatus] ?? [];
    const statusOptions: { value: TaskStatus; label: string }[] = validNext.map(s => ({
        value: s,
        label: statusMeta[s]?.label ?? s,
    }));

    return (
        <FormModal isOpen onClose={onClose} title="Update Progress" subtitle={task.name} size="sm"
            footer={
                <div style={{ display: 'flex', gap: 8, width: '100%', justifyContent: 'flex-end' }}>
                    <button className="btn" onClick={onClose} disabled={saving}>Cancel</button>
                    <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
                        {saving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Save</>}
                    </button>
                </div>
            }
        >
            {error && (
                <div className="form-api-error" style={{ marginBottom: 12 }}>
                    <AlertCircle size={14} /><span>{error}</span>
                </div>
            )}
            {fsmError && (
                <div className="form-api-error" style={{ marginBottom: 12 }}>
                    <AlertCircle size={14} /><span>{fsmError}</span>
                </div>
            )}
            {validNext.length === 0 ? (
                <div className="field" style={{ padding: '16px 0', textAlign: 'center', color: 'var(--text-secondary)' }}>
                    <AlertCircle size={18} style={{ marginBottom: 6 }} />
                    <p style={{ fontSize: 13 }}>This task is in "{statusMeta[baseStatus]?.label ?? baseStatus}" status and cannot be updated further. Contact your admin if you need changes.</p>
                </div>
            ) : (
                <>
                    <div className="field">
                        <label>Status — <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>current: {statusMeta[baseStatus]?.label ?? baseStatus}</span></label>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {statusOptions.map(opt => (
                                <button
                                    key={opt.value}
                                    className={`filter-pill${status === opt.value ? ' active' : ''}`}
                                    onClick={() => handleStatusChange(opt.value)}
                                >
                                    {statusMeta[opt.value].icon} {opt.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="field">
                        <label>Progress — {progress}%</label>
                        <input
                            type="range" min={0} max={100} step={5} value={progress}
                            onChange={e => setProgress(Number(e.target.value))}
                            style={{ width: '100%', accentColor: 'var(--primary)' }}
                        />
                        <div className="tc-bar" style={{ marginTop: 6, height: 8 }}>
                            <div
                                className={`tc-fill ${priorityMeta[task.priority].bar}`}
                                style={{ width: `${progress}%`, transition: 'width 0.2s' }}
                            />
                        </div>
                    </div>
                </>
            )}

            <div className="field">
                <label>Remarks <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span></label>
                <textarea
                    className="leave-reason-textarea" rows={3} maxLength={300}
                    placeholder="Add any notes about your progress…"
                    value={remarks}
                    onChange={e => setRemarks(e.target.value)}
                />
                <div className="leave-char-count">{remarks.length} / 300</div>
            </div>
        </FormModal>
    );
};

// --- Employee Progress Card (Embedded in TaskView) ----------------------------

const taskToTaskViewTask = (task: Task, user: UserProfile): TaskViewTask => {
    const es = effectiveStatus(task);
    const statusMap: Record<TaskStatus, TaskViewTask['taskStatus']> = {
        pending: 'Not Started',
        assigned: 'Not Started',
        'in-progress': 'In Progress',
        'pending-review': 'Done/Pending Review',
        done: 'Done/Pending Review',
        completed: 'Completed',
        'on-hold': 'On Hold',
        overdue: 'Overdue',
        cancelled: 'Cancelled',
    };
    const prioMap: Record<Priority, TaskViewTask['priority']> = {
        urgent: 'Urgent',
        high: 'High',
        medium: 'Medium',
        low: 'Low',
    };

    return {
        taskId: task.id,
        taskTitle: task.name,
        taskDescription: task.description,
        priority: prioMap[task.priority] ?? 'Medium',
        dueAt: task.deadline || null,
        taskStatus: statusMap[es] ?? 'Not Started',
        cancellationReason: task.cancellationReason,
        taskRemarks: task.remarks,
        assignedEmployee: user.fullName || 'Employee',
        createdByEmployee: task.assignedBy || 'Coordinator',
        assignedTo: user.fullName || 'Employee',
        createdAt: task.createdAt || '',
        isConfidential: task.isConfidential,
        taskReferenceNumber: task.referenceNumber,
        deliveryDetails: (task as any).deliveryDetails,
        assignees: [
            {
                employeeName: user.fullName || 'You',
                employeeNumber: user.employeeId || undefined,
                completionPercentage: task.progress,
            },
        ],
    } as TaskViewTask;
};

interface EmployeeProgressCardProps {
    task: Task;
    onSave: (id: string, status: TaskStatus, progress: number, remarks: string) => Promise<void>;
}

const EmployeeProgressCard: React.FC<EmployeeProgressCardProps> = ({ task, onSave }) => {
    const baseStatus = task.status === 'overdue' ? 'in-progress' : task.status;
    const [status, setStatus] = useState<TaskStatus>(baseStatus);
    const [progress, setProgress] = useState(task.progress);
    const [remarks, setRemarks] = useState(task.remarks ?? '');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [fsmError, setFsmError] = useState('');
    const [savedMsg, setSavedMsg] = useState('');

    useEffect(() => {
        const nextBase = task.status === 'overdue' ? 'in-progress' : task.status;
        setStatus(nextBase);
        setProgress(task.progress);
        setRemarks(task.remarks ?? '');
        setError('');
        setFsmError('');
    }, [task.id, task.status, task.progress, task.remarks]);

    const validNext = FSM_EMPLOYEE_TRANSITIONS[baseStatus] ?? [];
    const statusOptions: { value: TaskStatus; label: string }[] = validNext.map(s => ({
        value: s,
        label: statusMeta[s]?.label ?? s,
    }));

    const handleStatusChange = (s: TaskStatus) => {
        if (!validNext.includes(s)) {
            setFsmError(`Invalid transition: cannot move from "${statusMeta[baseStatus]?.label ?? baseStatus}" to "${statusMeta[s]?.label ?? s}".`);
            return;
        }
        setFsmError('');
        setSavedMsg('');
        setStatus(s);
        if (s === 'pending-review') setProgress(100);
        if (s === 'in-progress' && progress === 0) setProgress(25);
    };

    const handleSave = async () => {
        if (status === baseStatus && progress === task.progress && (!remarks.trim() || remarks.trim() === (task.remarks ?? '').trim())) {
            setFsmError('No changes detected. Update the status, progress, or remarks to proceed.');
            return;
        }
        setError('');
        setFsmError('');
        setSavedMsg('');
        setSaving(true);
        try {
            await onSave(task.id, validNext.length > 0 ? status : baseStatus, progress, remarks);
            setSavedMsg('Progress updated.');
        } catch (err: any) {
            setError(err?.message ?? 'Failed to save. Please try again.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="tv-card">
            <div className="tv-card-header">
                <div className="tv-card-title">
                    <Activity size={15} color="#00A99D" />
                    <span>Update My Progress</span>
                </div>
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--teal, #00A99D)' }}>{progress}%</span>
            </div>

            {error && (
                <div className="form-api-error" style={{ marginBottom: 10 }}>
                    <AlertCircle size={14} /><span>{error}</span>
                </div>
            )}
            {fsmError && (
                <div className="form-api-error" style={{ marginBottom: 10 }}>
                    <AlertCircle size={14} /><span>{fsmError}</span>
                </div>
            )}
            {savedMsg && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 8, background: '#ecfdf5', color: '#047857', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>
                    <CheckCircle2 size={14} /><span>{savedMsg}</span>
                </div>
            )}

            {validNext.length === 0 ? (
                <div style={{ padding: '10px 0', color: 'var(--text-secondary)', fontSize: 12.5 }}>
                    This task is in <strong>{statusMeta[baseStatus]?.label ?? baseStatus}</strong> status and cannot be updated further.
                </div>
            ) : (
                <>
                    <div className="field" style={{ marginBottom: 12 }}>
                        <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                            Status (current: {statusMeta[baseStatus]?.label ?? baseStatus})
                        </label>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {statusOptions.map(opt => (
                                <button
                                    key={opt.value}
                                    type="button"
                                    className={`filter-pill${status === opt.value ? ' active' : ''}`}
                                    onClick={() => handleStatusChange(opt.value)}
                                >
                                    {statusMeta[opt.value].icon} {opt.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="field" style={{ marginBottom: 12 }}>
                        <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                            Progress — {progress}%
                        </label>
                        <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={progress}
                            onChange={e => { setProgress(Number(e.target.value)); setSavedMsg(''); }}
                            style={{ width: '100%', accentColor: 'var(--teal, #00A99D)' }}
                        />
                        <div className="tc-bar" style={{ marginTop: 6, height: 8 }}>
                            <div
                                className={`tc-fill ${priorityMeta[task.priority].bar}`}
                                style={{ width: `${progress}%`, transition: 'width 0.2s' }}
                            />
                        </div>
                    </div>
                </>
            )}

            <div className="field" style={{ marginBottom: 12 }}>
                <label style={{ display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>
                    Remarks <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(optional)</span>
                </label>
                <textarea
                    className="leave-reason-textarea"
                    rows={3}
                    maxLength={300}
                    placeholder="Add any notes about your progress…"
                    value={remarks}
                    onChange={e => { setRemarks(e.target.value); setSavedMsg(''); }}
                />
                <div className="leave-char-count">{remarks.length} / 300</div>
            </div>

            {validNext.length > 0 && (
                <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={handleSave}
                    disabled={saving}
                    style={{ width: '100%', justifyContent: 'center', height: 34, borderRadius: 'var(--btn-radius, 8px)', background: 'var(--teal, #00A99D)', color: '#fff', borderColor: 'var(--teal, #00A99D)' }}
                >
                    {saving ? <><Loader2 size={13} className="spin" /> Saving…</> : <><Save size={13} /> Save Progress</>}
                </button>
            )}
        </div>
    );
};

// --- Task Card ----------------------------------------------------------------

interface TaskCardProps {
    task: Task;
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
}

const TaskCard: React.FC<TaskCardProps> = ({ task, onView, onUpdate }) => {
    const es = effectiveStatus(task);
    const sm = statusMeta[es] || statusMeta['pending'];
    const od = es === 'overdue';
    const isHold = task.status === 'on-hold';
    const isCompleted = task.status === 'completed';
    const isPendingReview = task.status === 'pending-review' || task.status === 'done';
    const daysLeft = getDeadlineDiffDays(task.deadline);

    const cardToneClass = isCompleted
        ? 'task-card--done'
        : isPendingReview
            ? 'task-card--review'
            : task.status === 'in-progress' || od
                ? 'task-card--in-progress'
                : 'task-card--todo';

    return (
        <div
            className={`task-card ${cardToneClass} task-card-clickable${od ? ' task-card-overdue' : ''}${isHold ? ' on-hold' : ''}`}
            onClick={() => onView(task.id)}
            role="button"
            tabIndex={0}
            onKeyDown={e => e.key === 'Enter' && onView(task.id)}
        >
            <div className="kanban-card-header">
                <span className="kanban-card-ref">#{task.referenceNumber || task.id.slice(0, 8).toUpperCase()}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {task.isConfidential && (
                        <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '1px 5px', borderRadius: 3, whiteSpace: 'nowrap' }}>
                            CONFIDENTIAL
                        </span>
                    )}
                    <span className={`badge ${sm.cls}`} style={{ fontSize: 10, padding: '2px 7px' }}>
                        {sm.icon} {sm.label}
                    </span>
                </div>
            </div>

            <h4 className="task-card-title">{task.name}</h4>
            {task.description && <p className="tc-desc">{task.description}</p>}

            {task.pushBackComment && task.status === 'in-progress' && (
                <div className="kanban-card-pushback">
                    <span style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3 }}>
                        <RefreshCw size={10} /> Returned for Revision:
                    </span>
                    <span>"{task.pushBackComment}"</span>
                </div>
            )}

            {isPendingReview && (
                <div className="kanban-card-review">
                    <Eye size={12} /> Awaiting Coordinator Review
                </div>
            )}

            {isCompleted && (
                <div className="kanban-card-approved">
                    <CheckCircle2 size={12} /> Approved & Completed
                </div>
            )}

            {task.status === 'on-hold' && task.holdReason && (
                <div style={{ fontSize: 11.5, color: '#64748b', background: 'rgba(100, 116, 139, 0.08)', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)' }}>
                    <strong style={{ color: '#475569' }}>Hold Reason:</strong> {task.holdReason}
                </div>
            )}
            {task.status === 'cancelled' && task.cancellationReason && (
                <div style={{ fontSize: 11.5, color: '#b91c1c', background: 'rgba(239, 68, 68, 0.08)', padding: '6px 10px', borderRadius: 6, border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                    <strong style={{ color: '#991b1b' }}>Cancellation Reason:</strong> {task.cancellationReason}
                </div>
            )}

            <div className="kanban-card-meta" style={{ marginTop: 'auto', paddingTop: 8 }}>
                <span className={`tc-deadline${od ? ' overdue-text' : daysLeft !== null && daysLeft <= 2 ? ' warning-text' : ''}`} style={{ fontSize: 11 }}>
                    {formatDeadlineWithRemaining(task.deadline, { isEffectivelyOverdue: od, isCompleted })}
                </span>
                <button
                    className="btn btn-sm btn-primary"
                    onClick={(e) => {
                        e.stopPropagation();
                        onUpdate(task.id);
                    }}
                >
                    Update
                </button>
            </div>
        </div>
    );
};

// --- Dashboard Tab ------------------------------------------------------------

const isLocalMockEmployeeDashboardEnabled = (): boolean =>
    Boolean(
        import.meta.env.DEV &&
        import.meta.env.MODE !== 'test' &&
        import.meta.env.VITE_LOCAL_MOCK_EMPLOYEE_DASHBOARD === 'true'
    );

const getLocalMockEmployeeDashboard = () => {
    if (!isLocalMockEmployeeDashboardEnabled()) return null;
    const mods = (import.meta as any).glob('./employeeDashboardLocalMockData.ts', { eager: true }) as Record<string, any>;
    return mods['./employeeDashboardLocalMockData.ts'] ?? null;
};

interface DashboardTabProps {
    tasks: Task[];
    user: UserProfile;
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
    onGoTasks: () => void;
    isLocalMock?: boolean;
}

const getTimeGreeting = (): string => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
};

const DashboardTab: React.FC<DashboardTabProps> = ({ tasks, user, onView, onUpdate, onGoTasks, isLocalMock = false }) => {
    // My Progress card - paginated, newest first
    const [progressSearch, setProgressSearch] = useState('');
    const [progressStatus, setProgressStatus] = useState('');
    const [progressPage, setProgressPage] = useState(1);
    // High Priority Tasks card - paginated
    const [urgentSearch, setUrgentSearch] = useState('');
    const [urgentStatus, setUrgentStatus] = useState('');
    const [urgentPage, setUrgentPage] = useState(1);

    const URGENT_PAGE_SIZE = 7;
    const PROGRESS_PAGE_SIZE = 8;

    const activeAndCompletedTasks = tasks.filter(t => t.status !== 'cancelled' && t.status !== 'on-hold');
    const total = activeAndCompletedTasks.length;
    const done = activeAndCompletedTasks.filter(t => t.status === 'completed').length;
    const inProg = activeAndCompletedTasks.filter(t => t.status === 'in-progress').length;
    const pendingReview = activeAndCompletedTasks.filter(t => t.status === 'pending-review' || t.status === 'done').length;
    const onHold = tasks.filter(t => t.status === 'on-hold').length;
    const overdue = activeAndCompletedTasks.filter(t => effectiveStatus(t) === 'overdue').length;
    const pct = total ? Math.round(done / total * 100) : 0;
    const avgProgress = total
        ? Math.round(activeAndCompletedTasks.reduce((sum, t) => sum + (Number(t.progress) || 0), 0) / total)
        : 0;
    const firstName = user.fullName ? user.fullName.split(' ')[0] : 'Employee';
    const initials = getInitials(user.fullName);
    const todayLabel = new Date().toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });

    // My Progress - always newest first, searchable + status filter, paginated.
    const progressSource = [...tasks.filter(t => t.status !== 'cancelled')].sort((a, b) =>
        (b.createdAt || '').localeCompare(a.createdAt || ''));
    const progressFiltered = progressSource
        .filter(t => !progressSearch || t.name.toLowerCase().includes(progressSearch.toLowerCase()))
        .filter(t => !progressStatus || effectiveStatus(t) === progressStatus);
    const progressTotalPages = Math.max(1, Math.ceil(progressFiltered.length / PROGRESS_PAGE_SIZE));
    const safeProgressPage = Math.min(progressPage, progressTotalPages);
    const progressItems = progressFiltered.slice((safeProgressPage - 1) * PROGRESS_PAGE_SIZE, safeProgressPage * PROGRESS_PAGE_SIZE);

    // High & Urgent Priority - not completed, cancelled, or on hold, searchable + status filter, paginated.
    const urgentFiltered = tasks
        .filter(t => (t.priority === 'urgent' || t.priority === 'high') && t.status !== 'completed' && t.status !== 'cancelled' && t.status !== 'on-hold')
        .filter(t => !urgentSearch || t.name.toLowerCase().includes(urgentSearch.toLowerCase()))
        .filter(t => !urgentStatus || effectiveStatus(t) === urgentStatus);
    const urgentTotalPages = Math.max(1, Math.ceil(urgentFiltered.length / URGENT_PAGE_SIZE));
    const safeUrgentPage = Math.min(urgentPage, urgentTotalPages);
    const urgentItems = urgentFiltered.slice((safeUrgentPage - 1) * URGENT_PAGE_SIZE, safeUrgentPage * URGENT_PAGE_SIZE);

    const statusFilterOptions = Object.entries(statusMeta).filter(([key]) => key !== 'done');

    const cardSearchInputStyle: React.CSSProperties = {
        width: '100%', height: 34, borderRadius: 8, border: '1px solid #dbe3f0',
        padding: '0 10px 0 32px', fontSize: 12.5, outline: 'none', boxSizing: 'border-box',
        background: '#f8fafc', color: 'var(--text-primary)', fontFamily: 'inherit',
    };
    const cardSelectStyle: React.CSSProperties = {
        height: 34, borderRadius: 8, border: '1px solid #dbe3f0', padding: '0 10px',
        fontSize: 12.5, outline: 'none', cursor: 'pointer', background: '#fff',
        color: 'var(--text-primary)', fontFamily: 'inherit',
    };

    return (
        <div className="tab-content emp-dashboard-tab">
            <div className="welcome-banner">
                <div className="wb-left">
                    <div className="wb-avatar">{initials}</div>
                    <div className="wb-identity">
                        <div className="wb-title-row">
                            <h2 className="wb-name">{getTimeGreeting()}, {firstName}!</h2>
                            <span className={`wb-health-pill ${overdue > 0 ? 'alert' : pct >= 50 ? 'good' : 'neutral'}`}>
                                {overdue > 0 ? `${overdue} Overdue` : pct >= 50 ? 'On Track' : 'Active'}
                            </span>
                            {isLocalMock && (
                                <span className="wb-mock-pill">Local Preview Data</span>
                            )}
                        </div>
                        <div className="wb-meta-row">
                            {toDisplayRole(user.role) && (
                                <>
                                    <span className="wb-sub">{toDisplayRole(user.role)}</span>
                                    <span className="wb-dot">•</span>
                                </>
                            )}
                            <span className="wb-date">{todayLabel}</span>
                        </div>
                    </div>
                </div>
                <div className="wb-right">
                    <div className="wb-ring-wrap">
                        <svg viewBox="0 0 60 60" className="wb-ring">
                            <circle cx="30" cy="30" r="24" className="ring-bg" />
                            <circle
                                cx="30" cy="30" r="24" className="ring-fill"
                                strokeDasharray={`${2 * Math.PI * 24}`}
                                strokeDashoffset={`${2 * Math.PI * 24 * (1 - pct / 100)}`}
                            />
                        </svg>
                        <div className="wb-ring-text">
                            <span className="wb-pct">{pct}%</span>
                            <span className="wb-pct-sub">done</span>
                        </div>
                    </div>
                    <div className="wb-stats">
                        <div className="wb-stat"><span className="wbs-val">{total}</span><span className="wbs-label">Total</span></div>
                        <div className="wb-stat"><span className="wbs-val amber">{inProg}</span><span className="wbs-label">Active</span></div>
                        <div className="wb-stat"><span className="wbs-val sky">{pendingReview}</span><span className="wbs-label">Review</span></div>
                        <div className="wb-stat"><span className="wbs-val green">{done}</span><span className="wbs-label">Done</span></div>
                        <div className="wb-stat"><span className="wbs-val red">{overdue}</span><span className="wbs-label">Overdue</span></div>
                    </div>
                    <button type="button" className="wb-cta-btn" onClick={onGoTasks}>
                        My Tasks <ChevronRight size={14} />
                    </button>
                </div>
            </div>

            <div className="emp-stats-row-5">
                {[
                    { label: 'My Tasks', value: total, icon: <ClipboardList size={20} strokeWidth={2.3} />, variant: 'teal', subtext: 'Active & completed' },
                    { label: 'In Progress', value: inProg, icon: <Loader2 size={20} strokeWidth={2.3} />, variant: 'warning', subtext: 'Currently active' },
                    { label: 'Pending Review', value: pendingReview, icon: <Eye size={20} strokeWidth={2.3} />, variant: 'info', subtext: 'Awaiting coordinator' },
                    { label: 'Completed', value: done, icon: <CheckCircle2 size={20} strokeWidth={2.3} />, variant: 'success', subtext: `${pct}% completion rate` },
                    { label: 'Overdue', value: overdue, icon: <AlertCircle size={20} strokeWidth={2.3} />, variant: 'danger', subtext: overdue > 0 ? 'Needs attention' : 'All on schedule' },
                ].map(s => (
                    <StatusCard key={s.label} icon={s.icon} variant={s.variant} label={s.label} value={s.value} subtext={s.subtext} />
                ))}
            </div>

            <div className="dashboard-grid">
                <div className="card emp-dash-card">
                    <div className="card-header-layout emp-card-header">
                        <div className="emp-card-title-group">
                            <span className="emp-card-icon-badge urgent">
                                <AlertCircle size={15} />
                            </span>
                            <div>
                                <h3>High Priority Tasks <span className="emp-count-pill">{urgentFiltered.length}</span></h3>
                                <p className="emp-card-sub">Urgent and high-priority items requiring action</p>
                            </div>
                        </div>
                        <button className="link-btn" onClick={onGoTasks}>All tasks <ChevronRight size={13} /></button>
                    </div>
                    <div className="emp-card-toolbar">
                        <div style={{ position: 'relative', flex: 1, minWidth: 160 }}>
                            <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                            <input type="text" placeholder="Search priority tasks..." value={urgentSearch}
                                onChange={e => { setUrgentSearch(e.target.value); setUrgentPage(1); }}
                                style={cardSearchInputStyle} />
                        </div>
                        <select value={urgentStatus} onChange={e => { setUrgentStatus(e.target.value); setUrgentPage(1); }} style={cardSelectStyle}>
                            <option value="">All Status</option>
                            {statusFilterOptions.map(([key, meta]) => (
                                <option key={key} value={key}>{meta.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="emp-urgent-list">
                        {urgentItems.length === 0 ? (
                            <div className="empty-state"><CheckCircle2 size={22} /><p>No urgent tasks - great work!</p></div>
                        ) : urgentItems.map(t => {
                            const es = effectiveStatus(t);
                            const isOverdueItem = es === 'overdue';
                            const rowTone = isOverdueItem
                                ? 'tone-overdue'
                                : es === 'pending-review' || es === 'done'
                                    ? 'tone-review'
                                    : es === 'in-progress'
                                        ? 'tone-progress'
                                        : t.priority === 'urgent'
                                            ? 'tone-urgent'
                                            : 'tone-assigned';
                            return (
                                <div
                                    key={t.id}
                                    className={`dash-task-row ${rowTone}`}
                                    onClick={() => onView(t.id)}
                                >
                                    <div className="dtr-left">
                                        <span className={`prio-dot ${priorityMeta[t.priority].cls}`} />
                                        <div className="dtr-info">
                                            <div className="dtr-name-row">
                                                {t.referenceNumber && (
                                                    <span className="dtr-ref">#{t.referenceNumber}</span>
                                                )}
                                                <span className="dtr-name">{t.name}</span>
                                            </div>
                                            <div className="dtr-meta">
                                                <span className={`dtr-date${isOverdueItem ? ' overdue-text' : ''}`}>
                                                    {formatDeadlineWithRemaining(t.deadline, { isEffectivelyOverdue: isOverdueItem, isCompleted: t.status === 'completed' || t.status === 'done' })}
                                                </span>
                                                {t.category && (
                                                    <span className="dtr-cat-chip">{t.category}</span>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="dtr-right">
                                        <span className={`badge ${statusMeta[es].cls}`}>
                                            {statusMeta[es].label}
                                        </span>
                                        {t.status !== 'completed' && t.status !== 'on-hold' && (
                                            <button
                                                className="btn btn-sm btn-primary"
                                                onClick={e => { e.stopPropagation(); onUpdate(t.id); }}
                                            >
                                                Update
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    {urgentFiltered.length > 0 && (
                        <div className="emp-card-pagination-bar">
                            <span className="emp-page-info">
                                Page {safeUrgentPage} of {urgentTotalPages} · {urgentFiltered.length} task{urgentFiltered.length !== 1 ? 's' : ''}
                            </span>
                            <Pagination currentPage={safeUrgentPage} totalPages={urgentTotalPages}
                                onPageChange={setUrgentPage} />
                        </div>
                    )}
                </div>

                <div className="card emp-dash-card">
                    <div className="card-header-layout emp-card-header">
                        <div className="emp-card-title-group">
                            <span className="emp-card-icon-badge progress">
                                <Activity size={15} />
                            </span>
                            <div>
                                <h3>My Progress <span className="emp-count-pill">{progressFiltered.length}</span></h3>
                                <p className="emp-card-sub">Avg completion: {avgProgress}%</p>
                            </div>
                        </div>
                    </div>
                    <div className="emp-card-toolbar">
                        <div style={{ position: 'relative', flex: 1, minWidth: 140 }}>
                            <Search size={13} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                            <input type="text" placeholder="Search progress..." value={progressSearch}
                                onChange={e => { setProgressSearch(e.target.value); setProgressPage(1); }}
                                style={cardSearchInputStyle} />
                        </div>
                        <select value={progressStatus} onChange={e => { setProgressStatus(e.target.value); setProgressPage(1); }} style={cardSelectStyle}>
                            <option value="">All Status</option>
                            {statusFilterOptions.map(([key, meta]) => (
                                <option key={key} value={key}>{meta.label}</option>
                            ))}
                        </select>
                    </div>
                    <div className="progress-summary">
                        {progressItems.length === 0 ? (
                            <div className="empty-state"><ClipboardList size={22} /><p>No tasks to show.</p></div>
                        ) : progressItems.map(t => {
                            const es = effectiveStatus(t);
                            return (
                                <div key={t.id} className="ps-item" onClick={() => onView(t.id)}>
                                    <div className="ps-info">
                                        <span className="ps-name">{t.name}</span>
                                        <span className="ps-pct">{t.progress}%</span>
                                    </div>
                                    <div className="ps-bar">
                                        <div className={`ps-fill ${priorityMeta[t.priority].bar}`} style={{ width: `${t.progress}%` }} />
                                    </div>
                                    <div className="ps-sub-row">
                                        <span className="ps-ref">{t.referenceNumber ? `#${t.referenceNumber}` : 'Task'}</span>
                                        <span className={`ps-status-label ${es}`}>{statusMeta[es].label}</span>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    {progressFiltered.length > 0 && (
                        <div className="emp-card-pagination-bar">
                            <span className="emp-page-info">
                                Page {safeProgressPage} of {progressTotalPages} · {progressFiltered.length} task{progressFiltered.length !== 1 ? 's' : ''}
                            </span>
                            <Pagination currentPage={safeProgressPage} totalPages={progressTotalPages}
                                onPageChange={setProgressPage} />
                        </div>
                    )}
                </div>
            </div>

            {/* ── My Analytics ─────────────────────────────────────────── */}
            <div className="card emp-dash-card">
                <div className="analytics-section-header emp-analytics-header">
                    <div className="emp-card-title-group">
                        <span className="emp-card-icon-badge analytics">
                            <BarChart2 size={16} />
                        </span>
                        <div>
                            <h3 className="analytics-section-title">My Analytics</h3>
                            <p className="analytics-section-sub">Visual breakdown of your assigned tasks and deadlines</p>
                        </div>
                    </div>
                    <div className="emp-analytics-pills">
                        <span className="emp-analytics-pill">{pct}% completion</span>
                        <span className="emp-analytics-pill">{onHold} on hold</span>
                    </div>
                </div>
                <TaskCharts tasks={tasks} />
            </div>
        </div>
    );
};

// --- Kanban Board Components (Employee Side) --------------------------------

interface KanbanCardProps {
    task: Task;
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
    onDragStart: (e: React.DragEvent, task: Task) => void;
    onDragEnd: (e: React.DragEvent) => void;
    isDragging: boolean;
}

const KanbanCard: React.FC<KanbanCardProps> = ({ task, onView, onUpdate, onDragStart, onDragEnd, isDragging }) => {
    const es = effectiveStatus(task);
    const sm = statusMeta[es] || statusMeta['pending'];
    const pm = priorityMeta[task.priority] || priorityMeta['medium'];
    const od = es === 'overdue';
    const isHold = task.status === 'on-hold';
    const isCompleted = task.status === 'completed';
    const isPendingReview = task.status === 'pending-review' || task.status === 'done';

    // Employee can drag if not on-hold and not already completed/pending-review
    const canDrag = !isHold && !isCompleted && !isPendingReview;

    const daysLeft = getDeadlineDiffDays(task.deadline);

    const cardToneClass = isCompleted
        ? 'kanban-card--done'
        : isPendingReview
            ? 'kanban-card--review'
            : task.status === 'in-progress' || od
                ? 'kanban-card--in-progress'
                : 'kanban-card--todo';

    return (
        <div
            className={`kanban-card ${cardToneClass}${isDragging ? ' dragging' : ''}${od ? ' overdue' : ''}${isHold ? ' on-hold' : ''}`}
            draggable={canDrag}
            onDragStart={(e) => onDragStart(e, task)}
            onDragEnd={onDragEnd}
            onClick={() => onView(task.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && onView(task.id)}
            style={{ cursor: canDrag ? 'grab' : 'pointer' }}
        >
            <div className="kanban-card-header">
                <span className="kanban-card-ref">#{task.referenceNumber || task.id.slice(0, 8).toUpperCase()}</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {task.isConfidential && (
                        <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '1px 5px', borderRadius: 3, whiteSpace: 'nowrap' }}>
                            CONFIDENTIAL
                        </span>
                    )}
                    <span className={`badge ${sm.cls}`} style={{ fontSize: 10, padding: '1px 6px' }}>
                        {sm.icon} {sm.label}
                    </span>
                </div>
            </div>

            <div className="kanban-card-title">{task.name}</div>
            {task.description && <div className="kanban-card-desc">{task.description}</div>}

            {/* Push back notice */}
            {task.pushBackComment && task.status === 'in-progress' && (
                <div className="kanban-card-pushback">
                    <span style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 3 }}>
                        <RefreshCw size={10} /> Returned for Revision:
                    </span>
                    <span>"{task.pushBackComment}"</span>
                </div>
            )}

            {/* Pending review notice */}
            {isPendingReview && (
                <div className="kanban-card-review">
                    <Eye size={12} /> Awaiting Coordinator Review
                </div>
            )}

            {/* Completed notice */}
            {isCompleted && (
                <div className="kanban-card-approved">
                    <CheckCircle2 size={12} /> Approved & Completed
                </div>
            )}



            <div className="kanban-card-meta">
                <span className={`tc-deadline${od ? ' overdue-text' : daysLeft !== null && daysLeft <= 2 ? ' warning-text' : ''}`} style={{ fontSize: 11 }}>
                    {formatDeadlineWithRemaining(task.deadline, { isEffectivelyOverdue: od, isCompleted })}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {canDrag && <GripVertical size={13} style={{ color: 'var(--text-muted)' }} title="Drag to move status" />}
                    <button
                        className="btn btn-sm btn-primary"
                        onClick={(e) => {
                            e.stopPropagation();
                            onUpdate(task.id);
                        }}
                    >
                        Update
                    </button>
                </div>
            </div>
        </div>
    );
};

interface EmployeeKanbanBoardProps {
    tasks: Task[];
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
    onKanbanMove: (taskId: string, targetCol: 'todo' | 'in-progress' | 'done') => Promise<void>;
}

const EmployeeKanbanBoard: React.FC<EmployeeKanbanBoardProps> = ({ tasks, onView, onUpdate, onKanbanMove }) => {
    const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
    const [dragOverCol, setDragOverCol] = useState<string | null>(null);

    const todoTasks = useMemo(() => tasks.filter(t => (t.status === 'pending' || t.status === 'assigned') && t.status !== 'cancelled' && t.status !== 'on-hold'), [tasks]);
    const inProgressTasks = useMemo(() => tasks.filter(t => (t.status === 'in-progress' || t.status === 'overdue') && t.status !== 'cancelled' && t.status !== 'on-hold'), [tasks]);
    const doneTasks = useMemo(() => tasks.filter(t => (t.status === 'pending-review' || t.status === 'done' || t.status === 'completed') && t.status !== 'cancelled' && t.status !== 'on-hold'), [tasks]);

    const handleDragStart = (e: React.DragEvent, task: Task) => {
        setDraggingTaskId(task.id);
        e.dataTransfer.setData('text/plain', task.id);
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

    const handleDrop = (e: React.DragEvent, colKey: 'todo' | 'in-progress' | 'done') => {
        e.preventDefault();
        setDragOverCol(null);
        const taskId = e.dataTransfer.getData('text/plain') || draggingTaskId;
        if (taskId) {
            onKanbanMove(taskId, colKey);
        }
        setDraggingTaskId(null);
    };

    const columns: { key: 'todo' | 'in-progress' | 'done'; title: string; count: number; items: Task[]; icon: React.ReactNode; hint: string }[] = [
        {
            key: 'todo',
            title: 'Pending Tasks',
            count: todoTasks.length,
            items: todoTasks,
            icon: <Clock size={15} style={{ color: 'var(--primary)' }} />,
            hint: 'Assigned tasks waiting to be started',
        },
        {
            key: 'in-progress',
            title: 'In Progress',
            count: inProgressTasks.length,
            items: inProgressTasks,
            icon: <Loader2 size={15} style={{ color: '#d97706' }} />,
            hint: 'Currently active tasks',
        },
        {
            key: 'done',
            title: 'Done & Review',
            count: doneTasks.length,
            items: doneTasks,
            icon: <CheckCircle2 size={15} style={{ color: '#059669' }} />,
            hint: 'Submitted for Coordinator review',
        },
    ];

    return (
        <div className="kanban-board-container">
            {columns.map(col => {
                const isOver = dragOverCol === col.key;
                return (
                    <div
                        key={col.key}
                        className={`kanban-column kanban-col--${col.key}${isOver ? ' drag-over' : ''}`}
                        onDragOver={(e) => handleDragOver(e, col.key)}
                        onDragLeave={() => handleDragLeave(col.key)}
                        onDrop={(e) => handleDrop(e, col.key)}
                    >
                        <div className="kanban-column-header">
                            <div className="kanban-column-title-group">
                                {col.icon}
                                <span className="kanban-column-title">{col.title}</span>
                            </div>
                            <span className="kanban-column-count">{col.count}</span>
                        </div>

                        <div className="kanban-column-cards">
                            {col.items.length === 0 ? (
                                <div className="kanban-drop-zone-empty">
                                    <p>No tasks in {col.title}</p>
                                    <span style={{ fontSize: 11, opacity: 0.75 }}>{isOver ? 'Drop task here' : col.hint}</span>
                                </div>
                            ) : (
                                col.items.map(t => (
                                    <KanbanCard
                                        key={t.id}
                                        task={t}
                                        onView={onView}
                                        onUpdate={onUpdate}
                                        onDragStart={handleDragStart}
                                        onDragEnd={handleDragEnd}
                                        isDragging={draggingTaskId === t.id}
                                    />
                                ))
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
};

// --- My Tasks Tab -------------------------------------------------------------

interface MyTasksTabProps {
    tasks: Task[];
    user: UserProfile;
    viewMode: 'board' | 'grid' | 'calendar';
    onViewModeChange: (mode: 'board' | 'grid' | 'calendar') => void;
    loading: boolean;
    error: string;
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
    onKanbanMove: (taskId: string, targetCol: 'todo' | 'in-progress' | 'done') => Promise<void>;
    onRetry: () => void;
}

const MyTasksTab: React.FC<MyTasksTabProps> = ({ tasks, user, viewMode, onViewModeChange, loading, error, onView, onUpdate, onKanbanMove, onRetry }) => {
    const [filter, setFilter] = useState<'all' | TaskStatus>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [priorityFilter, setPriorityFilter] = useState<string>('all');
    const [page, setPage] = useState(1);
    const PAGE_SIZE = 9;

    const filters: { key: 'all' | TaskStatus; label: string; count: number }[] = [
        { key: 'all', label: 'All', count: tasks.filter(t => t.status !== 'cancelled' && t.status !== 'on-hold').length },
        { key: 'pending', label: 'Pending', count: tasks.filter(t => t.status === 'pending').length },
        { key: 'in-progress', label: 'In Progress', count: tasks.filter(t => t.status === 'in-progress').length },
        { key: 'on-hold', label: 'On Hold', count: tasks.filter(t => t.status === 'on-hold').length },
        { key: 'completed', label: 'Completed', count: tasks.filter(t => t.status === 'completed').length },
        { key: 'overdue', label: 'Overdue', count: tasks.filter(t => effectiveStatus(t) === 'overdue').length },
        { key: 'cancelled', label: 'Bin', count: tasks.filter(t => t.status === 'cancelled').length },
    ];

    const isBoardDisallowed = filter === 'on-hold' || filter === 'completed' || filter === 'cancelled';
    const showBoard = viewMode === 'board' && !isBoardDisallowed;

    const baseFiltered = filter === 'all'
        ? tasks.filter(t => t.status !== 'cancelled' && t.status !== 'on-hold')
        : filter === 'overdue'
            ? tasks.filter(t => effectiveStatus(t) === 'overdue')
            : tasks.filter(t => t.status === filter);

    const filtered = baseFiltered
        .filter(t => priorityFilter === 'all' || t.priority === priorityFilter)
        .filter(t => !searchQuery.trim() || t.name.toLowerCase().includes(searchQuery.trim().toLowerCase()));

    // Reset to the first page whenever any filter or the search changes
    useEffect(() => { setPage(1); }, [filter, searchQuery, priorityFilter]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);
    const paged = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

    const calendarTasks = useMemo<TMTask[]>(() => {
        const statusToTM: Record<TaskStatus, TMTask['status']> = {
            pending: 'To do',
            assigned: 'To do',
            'in-progress': 'In progress',
            overdue: 'In progress',
            'pending-review': 'In review',
            done: 'In review',
            completed: 'Done',
            'on-hold': 'To do',
            cancelled: 'Cancelled',
        };
        const prioToTM: Record<Priority, TMTask['priority']> = {
            urgent: 'Urgent',
            high: 'High',
            medium: 'Medium',
            low: 'Low',
        };
        const empName = user.fullName || 'You';
        const empInitials = getInitials(empName);
        return filtered.map(t => ({
            id: t.id,
            name: t.name,
            title: t.name,
            description: t.description,
            referenceNumber: t.referenceNumber,
            taskNumber: t.referenceNumber,
            status: statusToTM[effectiveStatus(t)] ?? 'To do',
            priority: prioToTM[t.priority] ?? 'Medium',
            dueDate: t.deadline || undefined,
            createdAt: t.createdAt,
            assignee: { id: user.employeeId || 'emp', name: empName, initials: empInitials },
            assignees: [{ id: user.employeeId || 'emp', name: empName, initials: empInitials }],
            isConfidential: t.isConfidential,
        } as unknown as TMTask));
    }, [filtered, user.fullName, user.employeeId]);

    if (loading) {
        return (
            <div className="tab-content">
                <div className="card">
                    <div className="empty-state">
                        <Loader2 size={22} className="spin" />
                        <p>Loading your tasks…</p>
                    </div>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="tab-content">
                <div className="card">
                    <div className="empty-state">
                        <AlertCircle size={22} style={{ color: 'var(--danger)' }} />
                        <p>{error}</p>
                        <button className="btn btn-primary" onClick={onRetry} style={{ marginTop: 8 }}>
                            <RefreshCw size={13} /> Retry
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="tab-content emp-my-tasks-tab">
            {/* Top Toolbar: Filter Pills and View Mode Switcher */}
            <div className="emp-my-tasks-top-bar">
                <div className="filter-pills">
                    {filters.map(f => (
                        <button
                            key={f.key}
                            className={`filter-pill${filter === f.key ? ' active' : ''}`}
                            onClick={() => setFilter(f.key)}
                        >
                            {f.label}<span className="fp-count">{f.count}</span>
                        </button>
                    ))}
                </div>

                {/* View Switcher: Board vs Grid vs Calendar */}
                <div className="tm-view-toggle-group" style={{ flexShrink: 0 }}>
                    {!isBoardDisallowed && (
                        <button
                            type="button"
                            className={`tm-view-toggle-btn ${viewMode === 'board' ? 'active' : ''}`}
                            onClick={() => onViewModeChange('board')}
                            title="Board View"
                        >
                            <Kanban size={13} /> Board
                        </button>
                    )}
                    <button
                        type="button"
                        className={`tm-view-toggle-btn ${viewMode === 'grid' || (isBoardDisallowed && viewMode === 'board') ? 'active' : ''}`}
                        onClick={() => onViewModeChange('grid')}
                        title="Grid View"
                    >
                        <LayoutGrid size={13} /> Grid
                    </button>
                    <button
                        type="button"
                        className={`tm-view-toggle-btn ${viewMode === 'calendar' ? 'active' : ''}`}
                        onClick={() => onViewModeChange('calendar')}
                        title="Calendar View"
                    >
                        <Calendar size={13} /> Calendar
                    </button>
                </div>
            </div>

            {/* Search by title + urgency filter */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: 220, maxWidth: 340 }}>
                    <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }} />
                    <input
                        type="text"
                        placeholder="Search by task title…"
                        value={searchQuery}
                        onChange={e => setSearchQuery(e.target.value)}
                        style={{
                            width: '100%', height: 36, borderRadius: 8,
                            border: '1px solid var(--border)', padding: '0 10px 0 32px',
                            fontSize: 12, background: 'var(--bg-card)', color: 'var(--text-primary)',
                            fontFamily: 'inherit', outline: 'none',
                        }}
                    />
                </div>
                <select
                    value={priorityFilter}
                    onChange={e => setPriorityFilter(e.target.value)}
                    style={{
                        height: 36, borderRadius: 8, border: '1px solid var(--border)',
                        padding: '0 10px', fontSize: 12, background: 'var(--bg-card)',
                        color: 'var(--text-primary)', fontFamily: 'inherit', outline: 'none', cursor: 'pointer',
                    }}
                >
                    <option value="all">All Urgency</option>
                    <option value="urgent">Urgent</option>
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                </select>
                <select
                    value={filter}
                    onChange={e => setFilter(e.target.value as any)}
                    style={{
                        height: 36, borderRadius: 8, border: '1px solid var(--border)',
                        padding: '0 10px', fontSize: 12, background: 'var(--bg-card)',
                        color: 'var(--text-primary)', fontFamily: 'inherit', outline: 'none', cursor: 'pointer',
                    }}
                >
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending</option>
                    <option value="in-progress">In Progress</option>
                    <option value="on-hold">On Hold</option>
                    <option value="completed">Completed</option>
                    <option value="overdue">Overdue</option>
                    <option value="cancelled">Cancelled</option>
                </select>
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{filtered.length} task{filtered.length === 1 ? '' : 's'}</span>
            </div>

            {filtered.length === 0 ? (
                <div className="card">
                    <div className="empty-state">
                        <ClipboardList size={22} />
                        <p>
                            {filter === 'on-hold' ? 'No tasks on hold' :
                                filter === 'completed' ? 'No completed tasks' :
                                    filter === 'cancelled' ? 'No cancelled tasks' :
                                        'No tasks match your filters'}
                        </p>
                    </div>
                </div>
            ) : viewMode === 'calendar' ? (
                <TaskCalendarView
                    tasks={calendarTasks}
                    onView={onView}
                    onViewAllTable={() => onViewModeChange('grid')}
                />
            ) : showBoard ? (
                <EmployeeKanbanBoard
                    tasks={filtered}
                    onView={onView}
                    onUpdate={onUpdate}
                    onKanbanMove={onKanbanMove}
                />
            ) : (
                <>
                    <div className="task-grid">
                        {paged.map(t => <TaskCard key={t.id} task={t} onView={onView} onUpdate={onUpdate} />)}
                    </div>
                    {totalPages > 1 && (
                        <div style={{ marginTop: 16 }}>
                            <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
                        </div>
                    )}
                </>
            )}
        </div>
    );
};



// --- Profile Tab --------------------------------------------------------------

interface ProfileTabProps {
    user: UserProfile;
    onUpdateUser: (u: UserProfile) => void;
}

const ProfileTab: React.FC<ProfileTabProps> = ({ user, onUpdateUser }) => {
    const { success, error } = useToast();
    const [passwordGate, setPasswordGate] = useState(false);
    const [gatePassword, setGatePassword] = useState('');
    const [gateError, setGateError] = useState('');
    const [gateLoading, setGateLoading] = useState(false);
    const [showGatePassword, setShowGatePassword] = useState(false);

    const [editMode, setEditMode] = useState(false);
    const [pwdMode, setPwdMode] = useState(false);
    const [form, setForm] = useState({
        firstName: getTabAuthItem('firstName') ?? '',
        middleName: getTabAuthItem('middleName') ?? '',
        lastName: getTabAuthItem('lastName') ?? '',
        contactNumber: user.phone,
        email: getTabAuthItem('email') ?? ''
    });
    const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
    const [profileSaving, setProfileSaving] = useState(false);

    const [pwd, setPwd] = useState({ current: '', next: '', confirm: '' });
    const [showPwd, setShowPwd] = useState({ current: false, next: false, confirm: false });
    const [pwdError, setPwdError] = useState('');
    const [pwdSaving, setPwdSaving] = useState(false);

    useEffect(() => {
        setForm({
            firstName: getTabAuthItem('firstName') ?? '',
            middleName: getTabAuthItem('middleName') ?? '',
            lastName: getTabAuthItem('lastName') ?? '',
            contactNumber: getTabAuthItem('contactNumber') ?? '',
            email: getTabAuthItem('email') ?? ''
        });
    }, [user.fullName, user.phone]);

    const requestSave = () => {
        if (!form.firstName.trim() || !/^[A-Za-z\s]{1,50}$/.test(form.firstName.trim())) { error('Given Name must contain letters only and be up to 50 characters.'); return; }
        if (form.middleName.trim() && !/^[A-Za-z\s.]{1,50}$/.test(form.middleName.trim())) { error('Middle Initial must contain letters, spaces, or periods only.'); return; }
        if (!form.lastName.trim() || !/^[A-Za-z\s]{1,50}$/.test(form.lastName.trim())) { error('Last Name must contain letters only and be up to 50 characters.'); return; }

        const email = form.email.trim();
        if (!email || email.length < 12 || email.length > 64 || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
            error('Enter a valid Email Address (12-64 characters, local-part@domain).'); return;
        }

        if (!form.contactNumber.trim() || !/^[0-9]{11}$/.test(form.contactNumber.trim())) {
            error('Contact Number must be exactly 11 digits.'); return;
        }
        setGatePassword('');
        setGateError('');
        setShowGatePassword(false);
        setPasswordGate(true);
    };

    const handleGateConfirm = async () => {
        if (!gatePassword) { setGateError('Please enter your password.'); return; }
        setGateLoading(true);
        setGateError('');
        try {
            const employeeId = getTabAuthItem('employeeId') ?? '';
            const verifyRes = await api.post('/api/Auth/verify-password', { employeeID: employeeId, password: gatePassword });
            const verifyData = verifyRes.data;
            if (!verifyData.isSuccess) { throw new Error(verifyData.message || verifyData.Message || 'Incorrect password. Please try again.'); }
            setPasswordGate(false);
            setGatePassword('');
            await performSave();
        } catch (err: any) {
            setGateError(err.message ?? 'Incorrect password. Please try again.');
        } finally {
            setGateLoading(false);
        }
    };

    const performSave = async () => {
        setProfileSaving(true);
        try {
            const employeeId = getTabAuthItem('employeeId') ?? '';
            const firstName = form.firstName.trim();
            const lastName = form.lastName.trim();
            const middleName = form.middleName.trim();
            const formData = new FormData();
            formData.append('employeeNumber', employeeId);
            formData.append('firstName', firstName);
            formData.append('middleName', middleName);
            formData.append('lastName', lastName);
            formData.append('contactNumber', form.contactNumber.trim());
            formData.append('email', form.email.trim());

            await api.uploadPut(`/api/Profile/update-profile?employeeNumber=${encodeURIComponent(employeeId)}`, formData);
            const newFullName = [firstName, middleName, lastName].filter(Boolean).join(' ');
            setTabAuthItem('employeeName', newFullName);
            setTabAuthItem('firstName', firstName);
            setTabAuthItem('middleName', middleName);
            setTabAuthItem('lastName', lastName);
            setTabAuthItem('contactNumber', form.contactNumber.trim());
            setTabAuthItem('email', form.email.trim());
            onUpdateUser({ ...user, fullName: newFullName, phone: form.contactNumber.trim() });
            success('Profile updated successfully.');
            setEditMode(false);
        } catch (err: any) {
            error(err?.response?.data?.message ?? 'Something went wrong.');
        } finally {
            setProfileSaving(false);
        }
    };

    const handleCancelEdit = () => {
        setEditMode(false);
        setPwdMode(false);
        setForm({
            firstName: getTabAuthItem('firstName') ?? '',
            middleName: getTabAuthItem('middleName') ?? '',
            lastName: getTabAuthItem('lastName') ?? '',
            contactNumber: user.phone,
            email: getTabAuthItem('email') ?? ''
        });
    };

    const validateField = (key: string, value: string) => {
        let err = '';
        if (key === 'firstName' || key === 'middleName' || key === 'lastName') {
            if (value && !/^[A-Za-z\s]+$/.test(value)) err = 'Letters only (A-Z, a-z)';
            else if (value.length > 50) err = 'Max 50 characters';
            else if ((key === 'firstName' || key === 'lastName') && !value) err = 'Required';
        } else if (key === 'email') {
            if (!value) err = 'Required';
            else if (value.length < 12 || value.length > 64) err = 'Must be 12-64 characters';
            else if (!/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(value)) err = 'Invalid format';
        } else if (key === 'contactNumber') {
            if (value && !/^\d+$/.test(value)) err = 'Numbers only';
            else if (value && value.length !== 11) err = 'Must be exactly 11 digits';
        }
        setValidationErrors(prev => ({ ...prev, [key]: err }));
        return err;
    };

    const setF = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        setForm(prev => ({ ...prev, [k]: val }));
        validateField(k, val);
    };

    const handleChangePwd = async () => {
        setPwdError('');
        if (!pwd.current) { setPwdError('Current password is required.'); return; }
        if (pwd.next.length < 15) { setPwdError('New password must be at least 15 characters.'); return; }
        if (pwd.next !== pwd.confirm) { setPwdError('Passwords do not match.'); return; }
        setPwdSaving(true);
        try {
            await api.post('/api/Auth/change-password', { currentPassword: pwd.current, newPassword: pwd.next, confirmPassword: pwd.confirm });
            setPwdMode(false);
            setPwd({ current: '', next: '', confirm: '' });
        } catch (err: any) {
            setPwdError(err?.response?.data?.message ?? 'Something went wrong.');
        } finally {
            setPwdSaving(false);
        }
    };

    const toggleShow = (k: keyof typeof showPwd) =>
        setShowPwd(prev => ({ ...prev, [k]: !prev[k] }));

    const initials = getInitials(user.fullName);

    return (
        <div className="tab-content">

            {/* Password Gate Modal */}
            <FormModal isOpen={passwordGate} onClose={() => setPasswordGate(false)}
                title="Confirm Your Identity" subtitle="Enter your password to save your profile changes." size="sm"
                footer={
                    <>
                        <button className="btn" onClick={() => setPasswordGate(false)} disabled={gateLoading}>Cancel</button>
                        <button className="btn btn-primary" onClick={handleGateConfirm} disabled={gateLoading || !gatePassword}>
                            {gateLoading
                                ? <><Loader2 size={13} className="spin" /> Verifying…</>
                                : <><Shield size={13} /> Confirm & Save</>
                            }
                        </button>
                    </>
                }
            >
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 0 16px', gap: 8 }}>
                    <div style={{ width: 52, height: 52, borderRadius: '50%', background: 'rgba(67,24,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <Lock size={22} color="var(--primary)" />
                    </div>
                    <p style={{ fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center', margin: 0 }}>
                        For your security, please verify your identity before saving changes.
                    </p>
                </div>
                {gateError && <div className="form-api-error" style={{ marginBottom: 12 }}><AlertCircle size={14} /><span>{gateError}</span></div>}
                <div className="field" style={{ marginBottom: 20 }}>
                    <label>Password</label>
                    <div style={{ position: 'relative' }}>
                        <input type={showGatePassword ? 'text' : 'password'} value={gatePassword}
                            onChange={e => { setGatePassword(e.target.value); setGateError(''); }}
                            onKeyDown={e => e.key === 'Enter' && handleGateConfirm()}
                            placeholder="Enter your current password" style={{ paddingRight: 40, width: '100%' }} autoFocus />
                        <button type="button" onClick={() => setShowGatePassword(p => !p)}
                            style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }} tabIndex={-1}>
                            {showGatePassword ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                    </div>
                </div>
            </FormModal>

            {/* Profile Hero */}
            <div className="profile-hero card">
                <div className="ph-avatar">{initials}</div>
                <div className="ph-info">
                    <h2 className="ph-name">{user.fullName || '—'}</h2>
                    <p className="ph-role">{toDisplayRole(user.role)}</p>
                    <div className="ph-badges">
                        <span className="badge badge-blue">{user.employeeId}</span>
                        {user.accountStatus?.trim() && (
                            <span className={`badge ${user.accountStatus === 'Active' ? 'badge-green' : 'badge-red'}`}>
                                {user.accountStatus}
                            </span>
                        )}
                        <span
                            className={`badge ${user.presenceStatus === 'Online' ? 'badge-green' : 'badge-gray'}`}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
                        >
                            <span style={{
                                display: 'inline-block', width: 7, height: 7, borderRadius: '50%',
                                background: user.presenceStatus === 'Online' ? '#05cd99' : '#a3aed0',
                            }} />
                            {user.presenceStatus ?? 'Offline'}
                        </span>
                    </div>
                </div>
                <button
                    className={`btn ${editMode ? 'btn-danger' : 'btn-primary'} ph-edit-btn`}
                    onClick={editMode ? handleCancelEdit : () => {
                        setEditMode(true);
                        ['firstName', 'middleName', 'lastName', 'email', 'contactNumber'].forEach(k => validateField(k, (form as any)[k]));
                    }}
                >
                    {editMode ? <><X size={13} /> Cancel</> : <><Pencil size={13} /> Edit Profile</>}
                </button>
            </div>

            <div className="profile-grid">
                {/* Basic Information */}
                <div className="card">
                    <div className="card-header-layout">
                        <h3>Basic Information</h3>
                        {editMode && (
                            <button className="btn btn-primary" onClick={requestSave} disabled={profileSaving}>
                                {profileSaving
                                    ? <><Loader2 size={13} className="spin" /> Saving…</>
                                    : <><Save size={13} /> Save</>
                                }
                            </button>
                        )}
                    </div>
                    <div className="info-fields">
                        <div className="info-field">
                            <label>Employee ID</label>
                            <div className="if-value">
                                <span className="if-icon"><Hash size={15} /></span>
                                <span className="read-only-val">{user.employeeId || '—'}</span>
                            </div>
                        </div>
                        {editMode ? (
                            <>
                                <div className="info-field">
                                    <label>Given Name <span style={{ color: 'var(--danger)' }}>*</span></label>
                                    <div className="if-input-wrap" style={validationErrors['firstName'] ? { borderColor: 'var(--danger)' } : {}}>
                                        <span className="if-icon"><User size={15} /></span>
                                        <input type="text" value={form.firstName} onChange={setF('firstName')} placeholder="Given Name" maxLength={50} />
                                    </div>
                                    {validationErrors['firstName'] && <span style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{validationErrors['firstName']}</span>}
                                </div>
                                <div className="info-field">
                                    <label>Middle Initial <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>(optional)</span></label>
                                    <div className="if-input-wrap" style={validationErrors['middleName'] ? { borderColor: 'var(--danger)' } : {}}>
                                        <span className="if-icon"><User size={15} /></span>
                                        <input type="text" value={form.middleName} onChange={setF('middleName')} placeholder="e.g. S" maxLength={50} />
                                    </div>
                                    {validationErrors['middleName'] && <span style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{validationErrors['middleName']}</span>}
                                </div>
                                <div className="info-field">
                                    <label>Last Name <span style={{ color: 'var(--danger)' }}>*</span></label>
                                    <div className="if-input-wrap" style={validationErrors['lastName'] ? { borderColor: 'var(--danger)' } : {}}>
                                        <span className="if-icon"><User size={15} /></span>
                                        <input type="text" value={form.lastName} onChange={setF('lastName')} placeholder="Last Name" maxLength={50} />
                                    </div>
                                    {validationErrors['lastName'] && <span style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{validationErrors['lastName']}</span>}
                                </div>
                            </>
                        ) : (
                            <div className="info-field">
                                <label>Full Name</label>
                                <div className="if-value">
                                    <span className="if-icon"><User size={15} /></span>
                                    <span>{user.fullName || '—'}</span>
                                </div>
                            </div>
                        )}
                        <div className="info-field">
                            <label>Email Address <span style={{ color: 'var(--danger)' }}>*</span></label>
                            {editMode ? (
                                <>
                                    <div className="if-input-wrap" style={validationErrors['email'] ? { borderColor: 'var(--danger)' } : {}}>
                                        <span className="if-icon"><Mail size={15} /></span>
                                        <input type="email" value={form.email} onChange={setF('email')} placeholder="e.g. name@company.com" />
                                    </div>
                                    {validationErrors['email'] && <span style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{validationErrors['email']}</span>}
                                </>
                            ) : (
                                <div className="if-value">
                                    <span className="if-icon"><Mail size={15} /></span>
                                    <span>{form.email || '—'}</span>
                                </div>
                            )}
                        </div>
                        <div className="info-field">
                            <label>Contact Number</label>
                            {editMode ? (
                                <>
                                    <div className="if-input-wrap" style={validationErrors['contactNumber'] ? { borderColor: 'var(--danger)' } : {}}>
                                        <span className="if-icon"><Phone size={15} /></span>
                                        <input type="tel" value={form.contactNumber} onChange={setF('contactNumber')} placeholder="e.g. 09170000000" />
                                    </div>
                                    {validationErrors['contactNumber'] && <span style={{ color: 'var(--danger)', fontSize: 11, marginTop: 4 }}>{validationErrors['contactNumber']}</span>}
                                </>
                            ) : (
                                <div className="if-value">
                                    <span className="if-icon"><Phone size={15} /></span>
                                    <span>{user.phone || '—'}</span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* Account & Security */}
                <div className="card">
                    <div className="card-header-layout"><h3>Account & Security</h3></div>
                    <div className="account-info">
                        <div className="info-field">
                            <label>Role</label>
                            <div className="if-value">
                                <span className="if-icon"><Shield size={15} /></span>
                                <span className="read-only-val">{toDisplayRole(user.role) || '—'}</span>
                            </div>
                        </div>
                        <div className="info-field">
                            <label>Account Status</label>
                            <div className="if-value">
                                <span className={`status-badge ${(user.accountStatus ?? 'active').toLowerCase()}`}>
                                    {user.accountStatus ?? 'Active'}
                                </span>
                            </div>
                        </div>
                    </div>
                    <div className="pwd-section">
                        <div className="pwd-header">
                            <div className="pwd-title"><Lock size={15} /><span>Change Password</span></div>
                            <button
                                className={`btn ${pwdMode ? '' : 'btn-primary'} btn-sm`}
                                onClick={() => { setPwdMode(m => !m); setPwdError(''); setEditMode(false); }}
                            >
                                {pwdMode ? 'Cancel' : 'Change'}
                            </button>
                        </div>
                        {pwdMode && (
                            <div className="pwd-form">
                                {pwdError && (
                                    <div className="form-api-error" style={{ marginBottom: 8 }}>
                                        <AlertCircle size={14} /><span>{pwdError}</span>
                                    </div>
                                )}
                                {(['current', 'next', 'confirm'] as const).map((k, i) => (
                                    <div className="field" key={k}>
                                        <label>
                                            {i === 0 ? 'Current Password' : i === 1 ? 'New Password' : 'Confirm New Password'}
                                        </label>
                                        <div className="pwd-input-wrap">
                                            <input
                                                type={showPwd[k] ? 'text' : 'password'}
                                                value={pwd[k]}
                                                onChange={e => setPwd(p => ({ ...p, [k]: e.target.value }))}
                                                placeholder={
                                                    i === 0 ? 'Enter current password'
                                                        : i === 1 ? 'At least 15 characters'
                                                            : 'Re-enter new password'
                                                }
                                            />
                                            <button className="pwd-toggle" onClick={() => toggleShow(k)} tabIndex={-1}>
                                                {showPwd[k] ? <EyeOff size={14} /> : <Eye size={14} />}
                                            </button>
                                        </div>
                                        {k === 'next' && pwd.next.length > 0 && (
                                            <div style={{ marginTop: 6 }}>
                                                <div style={{ display: 'flex', gap: 4 }}>
                                                    {[1, 2, 3].map(lv => (
                                                        <div key={lv} style={{
                                                            flex: 1, height: 4, borderRadius: 2,
                                                            background: pwd.next.length >= lv * 4
                                                                ? lv === 1 ? '#ee5d50' : lv === 2 ? '#ffb547' : '#05cd99'
                                                                : '#e9edf7',
                                                            transition: 'background 0.2s',
                                                        }} />
                                                    ))}
                                                </div>
                                                <span style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 3, display: 'block' }}>
                                                    {pwd.next.length < 4 ? 'Weak' : pwd.next.length < 8 ? 'Fair' : 'Strong'}
                                                </span>
                                            </div>
                                        )}
                                        {k === 'confirm' && pwd.confirm.length > 0 && (
                                            <span style={{
                                                fontSize: 11,
                                                color: pwd.next === pwd.confirm ? '#05cd99' : 'var(--danger)',
                                                marginTop: 3, display: 'block',
                                            }}>
                                                {pwd.next === pwd.confirm ? '? Passwords match' : 'Passwords do not match'}
                                            </span>
                                        )}
                                    </div>
                                ))}
                                <button
                                    className="btn btn-primary"
                                    style={{ width: '100%', justifyContent: 'center' }}
                                    onClick={handleChangePwd}
                                    disabled={pwdSaving}
                                >
                                    {pwdSaving
                                        ? <><Loader2 size={13} className="spin" /> Saving…</>
                                        : <><Lock size={13} /> Update Password</>
                                    }
                                </button>
                            </div>
                        )}
                    </div>
                    <AuthenticatorSetupCard />
                    <TrustedDevicesCard />
                </div>
            </div>

            {/* Recommendation History — archived recommendations from the assignee's tasks */}
            <RecommendationHistoryCard />
        </div>
    );
};

// --- Recommendation History (Employee side) ----------------------------------

const REC_CATEGORY_LABELS: Record<number, string> = {
    0: 'Timeliness',
    1: 'Work Quality',
    2: 'Communication',
    3: 'Other',
};

const fmtRecDateTime = (d: string): string => {
    if (!d) return '';
    return new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) +
        ' · ' + new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
};

interface RecommendationRecord {
    recommendationId: string;
    category: string;
    notes: string;
    recommendedByName: string;
    taskTitle: string;
    createdAt: string;
}

const RecommendationHistoryCard: React.FC = () => {
    const accountId = getAccountIdFromToken();
    const [records, setRecords] = useState<RecommendationRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCount, setTotalCount] = useState(0);
    const HISTORY_PAGE_SIZE = 6;

    const fetchHistory = useCallback(async (pageOverride?: number) => {
        const targetPage = pageOverride ?? page;
        if (!accountId) { setLoading(false); return; }
        setLoading(true);
        setError('');
        try {
            const res = await api.get(`/api/users/${accountId}/recommendations`, { pageNumber: targetPage, pageSize: HISTORY_PAGE_SIZE });
            const json = res.data;
            const d = json?.data;
            const list: any[] = json.isSuccess && Array.isArray(d?.items) ? d.items : (json.isSuccess && Array.isArray(d) ? d : []);
            setRecords(list.map((r: any) => ({
                recommendationId: r.id ?? r.recommendationId,
                category: REC_CATEGORY_LABELS[r.category as number] ?? String(r.category ?? ''),
                notes: r.notes ?? '',
                recommendedByName: r.coordinatorName ?? '',
                taskTitle: r.taskTitle ?? '',
                createdAt: r.createdAt ?? '',
            })));
            setTotalPages(d?.totalPages || 1);
            setTotalCount(d?.totalCount ?? list.length);
        } catch (err: any) {
            setError(err.response?.data?.message || err.message || 'Failed to load recommendations.');
            setRecords([]);
            setTotalPages(1);
        } finally {
            setLoading(false);
        }
    }, [accountId, page]);

    useEffect(() => { fetchHistory(); }, [fetchHistory]);

    return (
        <div className="card" style={{ marginTop: 20 }}>
            <div className="card-header-layout">
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}><Lightbulb size={15} /> Recommendation History</h3>
                {totalCount > 0 && <span className="badge badge-blue">{totalCount} entries</span>}
            </div>
            {loading ? (
                <div className="empty-state"><Loader2 size={22} className="spin" /><p>Loading recommendations…</p></div>
            ) : error ? (
                <div className="empty-state"><AlertCircle size={22} style={{ color: 'var(--danger)' }} /><p>{error}</p></div>
            ) : records.length === 0 ? (
                <div className="empty-state"><Lightbulb size={22} /><p>No recommendations yet. Recommendations from your Coordinator or Manager will appear here after task review.</p></div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 8 }}>
                    {records.map(r => (
                        <div key={r.recommendationId} style={{ padding: '12px 14px', background: 'var(--bg-main)', borderRadius: 10, border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span style={{ fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 999, background: 'rgba(67, 24, 255, 0.08)', color: 'var(--primary)', textTransform: 'uppercase', letterSpacing: 0.3 }}>
                                    {r.category}
                                </span>
                                <span style={{ fontSize: 10, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                                    {r.createdAt ? fmtRecDateTime(r.createdAt) : ''}
                                </span>
                            </div>
                            <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>{r.notes}</div>
                            <div style={{ fontSize: 10, color: 'var(--text-secondary)', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <span><User size={10} style={{ verticalAlign: 'middle', marginRight: 3 }} />{r.recommendedByName || '—'}</span>
                                <span>·</span>
                                <span>Task: {r.taskTitle || '—'}</span>
                            </div>
                        </div>
                    ))}
                </div>
            )}
            {!loading && !error && records.length > 0 && (
                <div style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 8 }}>
                    <Pagination currentPage={page} totalPages={totalPages} onPageChange={setPage} />
                </div>
            )}
        </div>
    );
};

// --- Task Progress Review Tab -------------------------------------------------

const TaskProgressReviewTab: React.FC<{
    tasks: Task[];
    loading: boolean;
    error: string;
    onView: (id: string) => void;
    onUpdate: (id: string) => void;
    onRetry: () => void;
}> = ({ tasks, loading, error, onView, onUpdate, onRetry }) => {
    const [reviewSubTab, setReviewSubTab] = useState<'all' | 'pending' | 'approved' | 'revision'>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('all');
    const [selectedPreviewId, setSelectedPreviewId] = useState<string | null>(null);
    const [pendingPage, setPendingPage] = useState(1);
    const [revisionPage, setRevisionPage] = useState(1);
    const [approvedPage, setApprovedPage] = useState(1);
    const TPR_PAGE_SIZE = 5;

    const pendingReview = tasks.filter(t => t.status === 'pending-review' || t.status === 'done');
    const pushedBack = tasks.filter(t => t.status === 'in-progress' && !!t.pushBackComment);
    const completed = tasks.filter(t => t.status === 'completed');
    const totalReviewTasks = pendingReview.length + pushedBack.length + completed.length;

    const categories = useMemo(() => {
        const set = new Set<string>();
        [...pendingReview, ...pushedBack, ...completed].forEach(t => {
            if (t.category) set.add(t.category);
        });
        return Array.from(set).sort();
    }, [pendingReview, pushedBack, completed]);

    const matchesFilter = (t: Task): boolean => {
        const q = searchQuery.trim().toLowerCase();
        const matchesSearch = !q
            || t.name.toLowerCase().includes(q)
            || (t.referenceNumber || '').toLowerCase().includes(q);
        const matchesCat = categoryFilter === 'all' || t.category === categoryFilter;
        return matchesSearch && matchesCat;
    };

    const filteredPending = pendingReview.filter(matchesFilter);
    const filteredRevision = pushedBack.filter(matchesFilter);
    const filteredApproved = completed.filter(matchesFilter);

    const pendingTotalPages = Math.max(1, Math.ceil(filteredPending.length / TPR_PAGE_SIZE));
    const safePendingPage = Math.min(pendingPage, pendingTotalPages);
    const pagedPending = filteredPending.slice((safePendingPage - 1) * TPR_PAGE_SIZE, safePendingPage * TPR_PAGE_SIZE);

    const revisionTotalPages = Math.max(1, Math.ceil(filteredRevision.length / TPR_PAGE_SIZE));
    const safeRevisionPage = Math.min(revisionPage, revisionTotalPages);
    const pagedRevision = filteredRevision.slice((safeRevisionPage - 1) * TPR_PAGE_SIZE, safeRevisionPage * TPR_PAGE_SIZE);

    const approvedTotalPages = Math.max(1, Math.ceil(filteredApproved.length / TPR_PAGE_SIZE));
    const safeApprovedPage = Math.min(approvedPage, approvedTotalPages);
    const pagedApproved = filteredApproved.slice((safeApprovedPage - 1) * TPR_PAGE_SIZE, safeApprovedPage * TPR_PAGE_SIZE);

    const allSubmitted = useMemo(() => [...pendingReview, ...pushedBack, ...completed], [pendingReview, pushedBack, completed]);
    const selectedPreviewTask = selectedPreviewId
        ? (allSubmitted.find(t => t.id === selectedPreviewId) ?? null)
        : null;

    if (loading) {
        return (
            <div className="tab-content">
                <div className="card">
                    <div className="empty-state">
                        <Loader2 size={22} className="spin" />
                        <p>Loading review data…</p>
                    </div>
                </div>
            </div>
        );
    }

    if (error) {
        return (
            <div className="tab-content">
                <div className="card">
                    <div className="empty-state">
                        <AlertCircle size={22} style={{ color: 'var(--danger)' }} />
                        <p>{error}</p>
                        <button className="btn btn-primary" onClick={onRetry} style={{ marginTop: 8 }}>
                            <RefreshCw size={13} /> Retry
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    if (totalReviewTasks === 0) {
        return (
            <div className="tab-content">
                <div className="card">
                    <div className="empty-state">
                        <Eye size={22} />
                        <p>No tasks have been submitted for review yet.</p>
                    </div>
                </div>
            </div>
        );
    }

    const showPending = (reviewSubTab === 'all' || reviewSubTab === 'pending') && filteredPending.length > 0;
    const showRevision = (reviewSubTab === 'all' || reviewSubTab === 'revision') && filteredRevision.length > 0;
    const showApproved = (reviewSubTab === 'all' || reviewSubTab === 'approved') && filteredApproved.length > 0;

    const renderReviewRow = (t: Task, tone: 'pending' | 'revision' | 'approved') => {
        const es = effectiveStatus(t);
        const sm = statusMeta[es] || statusMeta['pending'];
        const isSelected = selectedPreviewId === t.id;
        return (
            <div
                key={t.id}
                className={`tpr-row tpr-row--${tone}${isSelected ? ' is-selected' : ''}`}
                onClick={() => setSelectedPreviewId(t.id)}
                role="button"
                tabIndex={0}
                onKeyDown={e => e.key === 'Enter' && setSelectedPreviewId(t.id)}
            >
                <div className="tpr-row-left">
                    <span className={`tpr-row-icon tpr-row-icon--${tone}`}>
                        {tone === 'approved' ? <CheckCircle2 size={16} /> : tone === 'revision' ? <RefreshCw size={15} /> : <ClipboardList size={16} />}
                    </span>
                    <div className="tpr-row-info">
                        <div className="tpr-row-title">
                            <span>{t.name}</span>
                            {t.isConfidential && (
                                <span style={{ fontSize: 9, fontWeight: 700, color: 'var(--status-failed)', background: 'rgba(238,93,80,0.08)', padding: '1px 5px', borderRadius: 3, whiteSpace: 'nowrap' }}>
                                    CONFIDENTIAL
                                </span>
                            )}
                        </div>
                        <div className="tpr-row-sub">
                            <span className="tpr-row-ref">#{t.referenceNumber || t.id.slice(0, 8).toUpperCase()}</span>
                            <span>•</span>
                            <span>{t.category || 'Operations'}</span>
                            {t.deadline && (
                                <>
                                    <span>•</span>
                                    <span>Due {new Date(t.deadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                                </>
                            )}
                        </div>
                        {tone === 'revision' && t.pushBackComment && (
                            <div className="tpr-row-note">
                                Revision note: "{t.pushBackComment}"
                            </div>
                        )}
                        {tone === 'approved' && t.reviewRemarks && (
                            <div className="tpr-row-note tpr-row-note--approved">
                                Coordinator: "{t.reviewRemarks}"
                            </div>
                        )}
                    </div>
                </div>
                <div className="tpr-row-right">
                    <div className="tpr-row-status-col">
                        <span className={`badge ${sm.cls}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            {sm.icon} {tone === 'approved' ? 'Approved' : sm.label}
                        </span>
                        <span className="tpr-row-status-sub">
                            {tone === 'approved' ? 'Reviewed & closed' : tone === 'revision' ? 'Needs update' : 'Coordinator review'}
                        </span>
                    </div>
                    {t.status !== 'completed' && t.status !== 'on-hold' ? (
                        <button
                            type="button"
                            className="btn btn-sm btn-primary tpr-update-btn"
                            onClick={e => { e.stopPropagation(); onUpdate(t.id); }}
                        >
                            Update
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="btn btn-sm tpr-view-btn"
                            onClick={e => { e.stopPropagation(); onView(t.id); }}
                        >
                            View Details <ChevronRight size={13} />
                        </button>
                    )}
                </div>
            </div>
        );
    };

    return (
        <div className="tab-content emp-tpr-tab">
            {/* ── Global StatusCard KPI Row ── */}
            <div className="stats-row">
                <StatusCard
                    icon={<ClipboardList size={20} strokeWidth={2.3} />}
                    variant="teal"
                    label="Total Submitted"
                    value={totalReviewTasks}
                    subtext="All review items"
                />
                <StatusCard
                    icon={<Clock size={20} strokeWidth={2.3} />}
                    variant="info"
                    label="Pending Review"
                    value={pendingReview.length}
                    subtext="Awaiting coordinator"
                />
                <StatusCard
                    icon={<CheckCircle2 size={20} strokeWidth={2.3} />}
                    variant="success"
                    label="Approved"
                    value={completed.length}
                    subtext="Reviewed & closed"
                />
                <StatusCard
                    icon={<RefreshCw size={20} strokeWidth={2.3} />}
                    variant="warning"
                    label="Needs Revision"
                    value={pushedBack.length}
                    subtext={pushedBack.length > 0 ? 'Returned for update' : 'None returned'}
                />
            </div>

            {/* ── Search & Filter Toolbar ── */}
            <div className="tpr-toolbar">
                <div className="tpr-search-wrap">
                    <Search size={14} className="tpr-search-icon" />
                    <input
                        type="text"
                        placeholder="Search tasks by name or ID..."
                        value={searchQuery}
                        onChange={e => {
                            setSearchQuery(e.target.value);
                            setPendingPage(1);
                            setRevisionPage(1);
                            setApprovedPage(1);
                        }}
                        className="tpr-search-input"
                    />
                </div>
                <select
                    value={categoryFilter}
                    onChange={e => {
                        setCategoryFilter(e.target.value);
                        setPendingPage(1);
                        setRevisionPage(1);
                        setApprovedPage(1);
                    }}
                    className="tpr-filter-select"
                    aria-label="Filter by category"
                >
                    <option value="all">All Categories</option>
                    {categories.map(c => (
                        <option key={c} value={c}>{c}</option>
                    ))}
                </select>
            </div>

            {/* ── Sub-tabs ── */}
            <div className="tpr-subtabs">
                <button
                    type="button"
                    className={`tpr-subtab${reviewSubTab === 'all' ? ' active' : ''}`}
                    onClick={() => setReviewSubTab('all')}
                >
                    <LayoutGrid size={14} /> All ({totalReviewTasks})
                </button>
                <button
                    type="button"
                    className={`tpr-subtab${reviewSubTab === 'pending' ? ' active' : ''}`}
                    onClick={() => setReviewSubTab('pending')}
                >
                    <Clock size={14} style={{ color: '#7c3aed' }} /> Pending Review ({pendingReview.length})
                </button>
                <button
                    type="button"
                    className={`tpr-subtab${reviewSubTab === 'approved' ? ' active' : ''}`}
                    onClick={() => setReviewSubTab('approved')}
                >
                    <CheckCircle2 size={14} style={{ color: '#059669' }} /> Approved ({completed.length})
                </button>
                <button
                    type="button"
                    className={`tpr-subtab${reviewSubTab === 'revision' ? ' active' : ''}`}
                    onClick={() => setReviewSubTab('revision')}
                >
                    <RefreshCw size={14} style={{ color: '#d97706' }} /> Needs Revision ({pushedBack.length})
                </button>
            </div>

            {/* ── Workspace: List + Optional Right Details Preview ── */}
            <div className={`tpr-workspace${selectedPreviewTask ? ' has-preview' : ''}`}>
                <div className="tpr-main-col">
                    {showPending && (
                        <div className="tpr-section-card tpr-section--pending">
                            <div className="tpr-section-header">
                                <div className="tpr-section-title-group">
                                    <span className="tpr-section-badge tpr-section-badge--pending">
                                        <Clock size={16} />
                                    </span>
                                    <div>
                                        <h3>Awaiting Review</h3>
                                        <p>{filteredPending.length} task{filteredPending.length === 1 ? '' : 's'} waiting for coordinator review</p>
                                    </div>
                                </div>
                                <span className="tpr-section-count tpr-section-count--pending">
                                    {filteredPending.length} Task{filteredPending.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className="tpr-rows-list">
                                {pagedPending.map(t => renderReviewRow(t, 'pending'))}
                            </div>
                            <div className="tpr-section-footer">
                                <span className="emp-page-info">
                                    Showing {pagedPending.length} of {filteredPending.length} · Page {safePendingPage} of {pendingTotalPages}
                                </span>
                                <Pagination currentPage={safePendingPage} totalPages={pendingTotalPages} onPageChange={setPendingPage} />
                            </div>
                        </div>
                    )}

                    {showRevision && (
                        <div className="tpr-section-card tpr-section--revision">
                            <div className="tpr-section-header">
                                <div className="tpr-section-title-group">
                                    <span className="tpr-section-badge tpr-section-badge--revision">
                                        <RefreshCw size={16} />
                                    </span>
                                    <div>
                                        <h3>Needs Revision</h3>
                                        <p>Returned by your coordinator for updates</p>
                                    </div>
                                </div>
                                <span className="tpr-section-count tpr-section-count--revision">
                                    {filteredRevision.length} Task{filteredRevision.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className="tpr-rows-list">
                                {pagedRevision.map(t => renderReviewRow(t, 'revision'))}
                            </div>
                            <div className="tpr-section-footer">
                                <span className="emp-page-info">
                                    Showing {pagedRevision.length} of {filteredRevision.length} · Page {safeRevisionPage} of {revisionTotalPages}
                                </span>
                                <Pagination currentPage={safeRevisionPage} totalPages={revisionTotalPages} onPageChange={setRevisionPage} />
                            </div>
                        </div>
                    )}

                    {showApproved && (
                        <div className="tpr-section-card tpr-section--approved">
                            <div className="tpr-section-header tpr-section-header--approved">
                                <div className="tpr-section-title-group">
                                    <span className="tpr-section-badge tpr-section-badge--approved">
                                        <CheckCircle2 size={16} />
                                    </span>
                                    <div>
                                        <h3>Approved Tasks</h3>
                                        <p>{filteredApproved.length} task{filteredApproved.length === 1 ? '' : 's'} have been approved</p>
                                    </div>
                                </div>
                                <span className="tpr-section-count tpr-section-count--approved">
                                    {filteredApproved.length} Task{filteredApproved.length === 1 ? '' : 's'}
                                </span>
                            </div>
                            <div className="tpr-rows-list">
                                {pagedApproved.map(t => renderReviewRow(t, 'approved'))}
                            </div>
                            <div className="tpr-section-footer">
                                <span className="emp-page-info">
                                    Showing {pagedApproved.length} of {filteredApproved.length} · Page {safeApprovedPage} of {approvedTotalPages}
                                </span>
                                <Pagination currentPage={safeApprovedPage} totalPages={approvedTotalPages} onPageChange={setApprovedPage} />
                            </div>
                        </div>
                    )}

                    {!showPending && !showRevision && !showApproved && (
                        <div className="card">
                            <div className="empty-state">
                                <ClipboardList size={22} />
                                <p>No tasks match your current filters.</p>
                            </div>
                        </div>
                    )}
                </div>

                {selectedPreviewTask && (
                    <aside className="tpr-detail-panel">
                        <div className="tpr-detail-header">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                <span className="tpr-detail-icon">
                                    <FileText size={16} />
                                </span>
                                <div>
                                    <h4>Task Details</h4>
                                    <span className={`badge ${statusMeta[effectiveStatus(selectedPreviewTask)]?.cls || 'badge-purple'}`} style={{ fontSize: 10, padding: '1px 7px' }}>
                                        {selectedPreviewTask.status === 'completed' ? 'Approved' : statusMeta[effectiveStatus(selectedPreviewTask)]?.label}
                                    </span>
                                </div>
                            </div>
                            <button
                                type="button"
                                className="icon-btn"
                                onClick={() => setSelectedPreviewId(null)}
                                aria-label="Close task details"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="tpr-detail-title">{selectedPreviewTask.name}</div>
                        <div className="tpr-detail-id">
                            Task ID: #{selectedPreviewTask.referenceNumber || selectedPreviewTask.id.slice(0, 8).toUpperCase()}
                        </div>

                        <div className="tpr-detail-section">
                            <div className="tpr-detail-section-label">Submission Information</div>
                            <div className="tpr-detail-kv">
                                <span>Due Date</span>
                                <strong>{selectedPreviewTask.deadline ? new Date(selectedPreviewTask.deadline).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</strong>
                            </div>
                            <div className="tpr-detail-kv">
                                <span>Category</span>
                                <strong>{selectedPreviewTask.category || 'Operations'}</strong>
                            </div>
                            <div className="tpr-detail-kv">
                                <span>Assigned By</span>
                                <strong>{selectedPreviewTask.assignedBy || 'Coordinator'}</strong>
                            </div>
                        </div>

                        <div className="tpr-detail-section">
                            <div className="tpr-detail-section-label">Review Timeline</div>
                            <div className="tpr-timeline">
                                <div className="tpr-tl-item done">
                                    <span className="tpr-tl-dot" />
                                    <div>
                                        <div className="tpr-tl-title">Task Assigned</div>
                                        <div className="tpr-tl-sub">Task was assigned to you.</div>
                                    </div>
                                </div>
                                <div className="tpr-tl-item done">
                                    <span className="tpr-tl-dot" />
                                    <div>
                                        <div className="tpr-tl-title">Progress Submitted ({selectedPreviewTask.progress}%)</div>
                                        <div className="tpr-tl-sub">You submitted your work for review.</div>
                                    </div>
                                </div>
                                <div className={`tpr-tl-item ${selectedPreviewTask.status === 'completed' ? 'done' : 'waiting'}`}>
                                    <span className="tpr-tl-dot" />
                                    <div>
                                        <div className="tpr-tl-title">
                                            {selectedPreviewTask.status === 'completed' ? 'Approved & Completed' : 'Awaiting Coordinator Review'}
                                        </div>
                                        <div className="tpr-tl-sub">
                                            {selectedPreviewTask.status === 'completed'
                                                ? (selectedPreviewTask.reviewRemarks || 'Approved by coordinator.')
                                                : 'Waiting for approval or feedback.'}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <div className="tpr-detail-actions">
                            <button
                                type="button"
                                className="btn btn-sm btn-primary tpr-update-btn"
                                style={{ width: '100%', justifyContent: 'center', height: 34 }}
                                onClick={() => onView(selectedPreviewTask.id)}
                            >
                                {selectedPreviewTask.status !== 'completed' ? 'Open & Update Task' : 'Open Full Task View'}
                            </button>
                            <button
                                type="button"
                                className="btn btn-sm tpr-view-btn"
                                style={{ width: '100%', justifyContent: 'center', height: 34 }}
                                onClick={() => setSelectedPreviewId(null)}
                            >
                                Close Details
                            </button>
                        </div>
                    </aside>
                )}
            </div>
        </div>
    );
};

// --- Root Component -----------------------------------------------------------

export default function EmployeeDashboard() {
    const navigate = useNavigate();
    usePreventBackNav();

    const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
    const [myTasksViewMode, setMyTasksViewMode] = useState<'board' | 'grid' | 'calendar'>('board');
    const SIDEBAR_NAV_GROUPS = React.useMemo(() => [
        {
            label: null,
            items: [
                {
                    label: 'Task Allocation and Review System',
                    icon: 'ti ti-clipboard-list',
                    subItems: [
                        { label: 'Dashboard', onClick: () => setActiveTab('dashboard'), active: activeTab === 'dashboard' },
                        { label: 'My Tasks', onClick: () => setActiveTab('my-tasks'), active: activeTab === 'my-tasks' },
                        { label: 'My Scorecard', onClick: () => setActiveTab('scorecard'), active: activeTab === 'scorecard' },
                        { label: 'My Teams', onClick: () => setActiveTab('my-teams'), active: activeTab === 'my-teams' },
                        { label: 'Activity Logs', onClick: () => setActiveTab('activity_logs'), active: activeTab === 'activity_logs' },
                        { label: 'Announcements', onClick: () => setActiveTab('announcements'), active: activeTab === 'announcements' },
                        { label: 'Notifications', onClick: () => setActiveTab('notifications'), active: activeTab === 'notifications' },
                    ],
                },
                {
                    label: 'General',
                    icon: 'ti ti-settings',
                    subItems: [
                        { label: 'Profile', onClick: () => setActiveTab('profile'), active: activeTab === 'profile' },
                        { label: 'Sessions', onClick: () => setActiveTab('sessions'), active: activeTab === 'sessions' },
                    ],
                },
            ],
        },
    ], [activeTab, setActiveTab]);
    const [myTeams, setMyTeams] = useState<Array<{
        id: string;
        name: string;
        departmentName?: string;
        description?: string;
        teamLeaderId?: string;
        teamLeaderName?: string;
        isActive: boolean;
        memberCount: number;
        members: Array<{
            userId: string;
            fullName: string;
            employeeNumber?: string;
            role?: string;
            department?: string;
            availabilityStatus?: string;
            isAvailable?: boolean;
            isLeader?: boolean;
        }>;
    }>>([]);
    const [myTeamsLoading, setMyTeamsLoading] = useState(false);
    const [myTeamsError, setMyTeamsError] = useState('');

    const fetchMyTeams = useCallback(async () => {
        setMyTeamsLoading(true);
        setMyTeamsError('');
        try {
            const res = await api.get('/api/Team/my-teams');
            const rd = res.data;
            const raw = Array.isArray(rd?.data) ? rd.data : (Array.isArray(rd) ? rd : rd?.data?.items ?? []);
            setMyTeams(raw.map((t: any) => ({
                id: String(t.id ?? t.Id ?? ''),
                name: t.name ?? t.Name ?? 'Unnamed Team',
                departmentName: t.departmentName ?? t.DepartmentName ?? '',
                description: t.description ?? t.Description ?? '',
                teamLeaderId: t.teamLeaderId ?? t.TeamLeaderId,
                teamLeaderName: t.teamLeaderName ?? t.TeamLeaderName,
                isActive: t.isActive ?? t.IsActive ?? true,
                memberCount: t.memberCount ?? t.MemberCount ?? (t.members?.length ?? 0),
                members: (t.members ?? t.Members ?? []).map((m: any) => ({
                    userId: String(m.userId ?? m.UserId ?? m.id ?? ''),
                    fullName: m.fullName ?? m.FullName ?? 'Unknown',
                    employeeNumber: m.employeeNumber ?? m.EmployeeNumber ?? '',
                    role: m.role ?? m.Role ?? '',
                    department: m.department ?? m.Department ?? '',
                    availabilityStatus: m.availabilityStatus ?? m.AvailabilityStatus ?? 'Active',
                    isAvailable: m.isAvailable ?? m.IsAvailable ?? true,
                    isLeader: m.isLeader ?? m.IsLeader ?? false,
                })),
            })));
        } catch (err: any) {
            setMyTeamsError(err?.response?.data?.message || err?.message || 'Unable to load your teams.');
        } finally {
            setMyTeamsLoading(false);
        }
    }, []);

    useEffect(() => {
        if (activeTab === 'my-teams') {
            fetchMyTeams();
        }
    }, [activeTab, fetchMyTeams]);

    const [tasks, setTasks] = useState<Task[]>([]);
    const [tasksLoading, setTasksLoading] = useState(true);
    const [tasksError, setTasksError] = useState('');
    const [viewingId, setViewingId] = useState<string | null>(null);
    const [updatingId, setUpdatingId] = useState<string | null>(null);
    const [loadingUser, setLoadingUser] = useState(true);


    const [user, setUser] = useState<UserProfile>({
        employeeId: getTabAuthItem('employeeId') ?? '',
        fullName: getTabAuthItem('employeeName') ?? '',
        phone: getTabAuthItem('contactNumber') ?? '',
        email: getTabAuthItem('email') ?? '',
        role: getTabAuthItem('role') ?? '',
        accountStatus: 'Active',
    });

    // -- Notifications --
    const [headerNotifications, setHeaderNotifications] = useState<NotificationItem[]>([]);

    const mapToHeaderNotification = useCallback((n: any): NotificationItem => {
        const typeLabels: Record<string, NotificationItem['type']> = {
            TaskAssigned: 'info', TaskUpdated: 'info', TaskOverdue: 'alert', DeadlineWarning: 'alert',
            TaskCancelled: 'system', TaskCompleted: 'success',
        };
        const type = typeof n.type === 'number' ? ['TaskAssigned', 'TaskUpdated', 'TaskOverdue', 'DeadlineWarning', 'PushBack', 'TaskCancelled', 'TaskResumed', 'TaskOnHold', 'TaskCompleted', 'TemplateTaskUnassigned'][n.type] || 'Unknown' : n.type || '';
        const createdAt = n.createdAt ?? '';
        const createdDate = new Date(createdAt);
        const now = new Date();
        const isToday = createdDate.toDateString() === now.toDateString();
        const timeStr = createdDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        const rawTitle = n.title || n.Title || '';
        const rawMsg = n.message || n.Message || n.description || n.Description || '';
        const titleText = rawTitle || rawMsg || 'Notification';
        const descText = rawTitle && rawMsg ? rawMsg : (n.description || n.Description || '');
        const isFollowUp = titleText.includes('Delivery Follow-up') || titleText.includes('Follow-up');
        return {
            id: String(n.id ?? n.notificationId ?? ''),
            title: titleText,
            description: descText,
            timestamp: timeStr,
            date: isToday ? 'Today' : createdDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
            createdAt: createdAt,
            read: n.isRead ?? false,
            type: isFollowUp ? 'alert' : (typeLabels[type] || 'info'),
            category: isFollowUp ? 'logistics' : 'system',
            isToday,
            source: 'System',
            actionLabel: (n.relatedTaskId ?? n.taskId) ? (isFollowUp ? 'View Follow-up' : 'View Task') : undefined,
            relatedEntityId: n.relatedTaskId ?? n.taskId ?? null,
            relatedEntityType: n.relatedTaskId || n.taskId ? 'task' as const : undefined,
        };
    }, []);

    const fetchHeaderNotifications = useCallback(async () => {
        try {
            const res = await api.get('/api/Notification', { pageNumber: 1, pageSize: 10 });
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setHeaderNotifications(d.items.map(mapToHeaderNotification));
            }
        } catch { /* fallback to dummy */ }
    }, [mapToHeaderNotification]);

    useEffect(() => { fetchHeaderNotifications(); }, [fetchHeaderNotifications]);

    // ── Full Notifications Tab ──
    const NOTIF_PAGE_SIZE = 10;
    const [allNotifications, setAllNotifications] = useState<any[]>([]);
    const [notifLoading, setNotifLoading] = useState(false);
    const [notifPage, setNotifPage] = useState(1);
    const [notifTotalPages, setNotifTotalPages] = useState(1);
    const [notifTotalRecords, setNotifTotalRecords] = useState(0);

    // ── Awaiting Review (derived from tasks in pending review) ──
    const awaitingReviewNotifs = useMemo<NotificationItem[]>(() => {
        const pendingReview = tasks.filter(t => t.status === 'pending-review' || t.status === 'done');
        const now = new Date();
        const nowStr = now.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        return pendingReview.map(t => {
            const name = t.name.length > 50 ? t.name.slice(0, 50) + '...' : t.name;
            return {
                id: `review-${t.id}`,
                title: 'Awaiting Review',
                description: `Task '${name}' is awaiting review.`,
                timestamp: nowStr,
                date: 'Today',
                createdAt: new Date().toISOString(),
                read: false,
                type: 'info',
                category: 'system',
                isToday: true,
                source: 'System',
                relatedEntityId: t.id,
                relatedEntityType: 'task' as const,
            };
        });
    }, [tasks]);

    const mergedHeaderNotifications = useMemo(
        () => [...awaitingReviewNotifs, ...headerNotifications],
        [awaitingReviewNotifs, headerNotifications]
    );

    // The notification page shows ONLY the server-paginated feed so every page has
    // the same number of records. Derived rows (awaiting review) are computed from
    // live task state and would inflate page 1 differently from later pages, so they
    // stay in the header dropdown (mergedHeaderNotifications) only.
    const mergedAllNotifications = useMemo(() => allNotifications, [allNotifications]);

    const fetchAllNotifications = useCallback(async (page: number) => {
        setNotifLoading(true);
        try {
            const res = await api.get('/api/Notification', { pageNumber: page, pageSize: NOTIF_PAGE_SIZE });
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setAllNotifications(d.items.map((n: any) => ({
                    notificationId: n.id ?? n.notificationId,
                    taskId: n.relatedTaskId ?? n.taskId ?? null,
                    notificationType: typeof n.type === 'number' ? NOTIF_TYPE_MAP[n.type] || 'Unknown' : n.type || '',
                    message: n.message ?? n.title ?? '',
                    isRead: n.isRead ?? false,
                    createdAt: n.createdAt ?? '',
                })));
                setNotifPage(d.pageNumber || page);
                setNotifTotalPages(d.totalPages || 1);
                setNotifTotalRecords(d.totalCount ?? d.items.length);
            } else {
                setAllNotifications([]);
                setNotifTotalRecords(0);
            }
        } catch {
            setAllNotifications([]);
            setNotifTotalRecords(0);
        } finally {
            setNotifLoading(false);
        }
    }, []);

    useEffect(() => {
        if (activeTab === 'notifications') {
            fetchAllNotifications(1);
        }
    }, [activeTab, fetchAllNotifications]);

    // -- Activity Logs --
    const [activityLogs, setActivityLogs] = useState<any[]>([]);
    const [activityLogPage, setActivityLogPage] = useState(1);
    const [activityLogTotalPages, setActivityLogTotalPages] = useState(1);
    const [activityLogTotalRecords, setActivityLogTotalRecords] = useState(0);
    const [activityLogLoading, setActivityLogLoading] = useState(false);
    const [activityLogSearch, setActivityLogSearch] = useState('');
    const [activityLogType, setActivityLogType] = useState('');
    const [activityLogDateFrom, setActivityLogDateFrom] = useState('');
    const [activityLogDateTo, setActivityLogDateTo] = useState('');
    const ACTIVITY_LOG_PAGE_SIZE = 15;

    const hasActiveActivityLogFilter = Boolean(
        activityLogSearch || activityLogType || activityLogDateFrom || activityLogDateTo
    );

    const fetchActivityLogs = useCallback(async (page: number, silent = false) => {
        if (!silent) setActivityLogLoading(true);
        try {
            const params: any = {
                pageNumber: hasActiveActivityLogFilter ? 1 : page,
                pageSize: hasActiveActivityLogFilter ? 100 : ACTIVITY_LOG_PAGE_SIZE,
            };
            const res = await api.get('/api/audit-logs/my', params);
            const json = res.data;
            const d = json?.data;
            if (json?.isSuccess && d?.items) {
                setActivityLogs(d.items);
                setActivityLogPage(d.pageNumber || page);
                setActivityLogTotalPages(d.totalPages || 1);
                setActivityLogTotalRecords(d.totalCount ?? d.items.length);
            } else {
                setActivityLogs([]);
                setActivityLogTotalRecords(0);
            }
        } catch {
            setActivityLogs([]);
            setActivityLogTotalRecords(0);
        } finally {
            if (!silent) setActivityLogLoading(false);
        }
    }, [hasActiveActivityLogFilter]);

    const filteredActivityLogs = useMemo(() => {
        return activityLogs.filter((log: any) => {
            if (activityLogType) {
                const logType = String(log.actionType ?? log.activityType ?? '').toLowerCase();
                if (logType !== activityLogType.toLowerCase()) return false;
            }
            const logDateRaw = log.timestamp || log.createdAt;
            if ((activityLogDateFrom || activityLogDateTo) && logDateRaw) {
                const logTime = new Date(logDateRaw).getTime();
                if (!Number.isNaN(logTime)) {
                    if (activityLogDateFrom) {
                        const fromTime = new Date(`${activityLogDateFrom}T00:00:00`).getTime();
                        if (logTime < fromTime) return false;
                    }
                    if (activityLogDateTo) {
                        const toTime = new Date(`${activityLogDateTo}T23:59:59.999`).getTime();
                        if (logTime > toTime) return false;
                    }
                }
            }
            if (!activityLogSearch) return true;
            const q = activityLogSearch.toLowerCase().trim();
            return (
                (log.actorName || '').toLowerCase().includes(q) ||
                (log.actorRole || '').toLowerCase().includes(q) ||
                (log.actionType || log.activityType || '').toLowerCase().includes(q) ||
                (log.description || '').toLowerCase().includes(q) ||
                (log.targetEntity || '').toLowerCase().includes(q) ||
                (log.ipAddress || '').toLowerCase().includes(q)
            );
        });
    }, [activityLogs, activityLogSearch, activityLogType, activityLogDateFrom, activityLogDateTo]);

    const handleLogout = async () => {
        await performLogout();
    };

    const fetchTasks = async (silent = false) => {
        const localMock = getLocalMockEmployeeDashboard();
        if (localMock?.LOCAL_MOCK_EMPLOYEE_DASHBOARD_TASKS) {
            setTasks(localMock.LOCAL_MOCK_EMPLOYEE_DASHBOARD_TASKS);
            setTasksError('');
            setTasksLoading(false);
            return;
        }
        if (!silent) setTasksLoading(true);
        setTasksError('');
        try {
            const res = await api.get('/api/Task?pageNumber=1&pageSize=200');
            const json = res.data;
            const rawList: TaskResponseDTO[] = Array.isArray(json) ? json : (Array.isArray(json?.data?.items) ? json.data.items : (Array.isArray(json?.data) ? json.data : []));
            setTasks(rawList.map(dtoToTask));
        } catch {
            if (!silent) setTasks([]);
        } finally {
            if (!silent) setTasksLoading(false);
        }
    };

    useEffect(() => {
        const token = getTabAuthItem('authToken');
        const employeeId = getTabAuthItem('employeeId');
        if (!token || !employeeId) {
            setLoadingUser(false);
            if (isLocalMockEmployeeDashboardEnabled()) {
                fetchTasks();
            }
            return;
        }

        const hasCachedProfile = Boolean(
            getTabAuthItem('firstName') &&
            getTabAuthItem('lastName') &&
            getTabAuthItem('email')
        );
        if (hasCachedProfile) {
            setLoadingUser(false);
        } else {
            api.get('/api/Auth/me')
                .then((res: any) => {
                    const resJson = res.data;
                    if (!resJson || !resJson.isSuccess || !resJson.data) throw new Error('Invalid response structure');
                    const data = resJson.data;
                    const fetchedFullName = (data.firstName || data.lastName)
                        ? [data.firstName, data.middleName, data.lastName, data.suffix].map(s => (s ?? '').trim()).filter(Boolean).join(' ')
                        : (data.employeeName ?? getTabAuthItem('employeeName') ?? '');

                    const fetched: UserProfile = {
                        employeeId: data.employeeNumber ?? employeeId,
                        fullName: fetchedFullName,
                        phone: data.contactNumber ?? getTabAuthItem('contactNumber') ?? '',
                        email: data.email ?? getTabAuthItem('email') ?? '',
                        role: data.role ?? getTabAuthItem('role') ?? '',
                        accountStatus: data.accountStatus ?? 'Active',
                        presenceStatus: data.presenceStatus ?? 'Offline',
                    };
                    setUser(fetched);
                    setTabAuthItem('employeeName', fetched.fullName);
                    setTabAuthItem('contactNumber', fetched.phone);
                    setTabAuthItem('email', fetched.email);
                    setTabAuthItem('role', fetched.role);

                    setTabAuthItem('firstName', data.firstName ?? '');
                    setTabAuthItem('middleName', data.middleName ?? '');
                    setTabAuthItem('lastName', data.lastName ?? '');
                    setTabAuthItem('suffix', data.suffix ?? '');
                })
                .catch(err => console.warn('Could not fetch profile:', err))
                .finally(() => setLoadingUser(false));
        }

        fetchTasks();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Re-fetch activity logs whenever the Activity Logs tab becomes active
    useEffect(() => {
        if (activeTab === 'activity_logs') {
            fetchActivityLogs(1);
        }
    }, [activeTab, fetchActivityLogs]);

    // Poll activity logs while the Activity Logs tab is open so new entries
    // appear without reloading the page
    useEffect(() => {
        if (activeTab !== 'activity_logs') return;
        const interval = setInterval(() => {
            fetchActivityLogs(activityLogPage, true);
        }, 15000);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, activityLogPage]);

    useEffect(() => {
        const interval = setInterval(() => {
            fetchHeaderNotifications();
            fetchTasks(true);
        }, 30000);
        return () => clearInterval(interval);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const toBackendStatus = (status: TaskStatus): string => ({
        pending: 'Pending', assigned: 'Assigned', 'in-progress': 'In Progress',
        'pending-review': 'Pending Admin Review', done: 'Done', completed: 'Completed', overdue: 'In Progress',
    }[status] ?? 'Assigned');

    const STATUS_TO_BACKEND: Record<string, number> = {
        assigned: 0, 'in-progress': 1, 'pending-review': 2, done: 2, completed: 3,
    };

    const pendingMoveIdsRef = useRef<Set<string>>(new Set());

    const handleSaveProgress = async (
        id: string, status: TaskStatus, progress: number, remarks: string
    ): Promise<void> => {
        const task = tasks.find(t => t.id === id);
        const currentTaskStatus = task ? (task.status === 'overdue' ? 'in-progress' : task.status) : 'in-progress';
        const newStatus = STATUS_TO_BACKEND[status] ?? 1;
        const currentBackendStatus = STATUS_TO_BACKEND[currentTaskStatus] ?? 0;
        const finalProgress = status === 'done' || status === 'completed' || status === 'pending-review' ? 100 : progress;
        const isStatusChanging = status !== currentTaskStatus && newStatus !== currentBackendStatus;

        // Snapshot previous state for optimistic rollback on failure
        const previousTask = task ? { ...task } : null;

        // Optimistically update local state immediately
        setTasks(ts => ts.map(t => t.id === id ? {
            ...t,
            status: status === 'overdue' ? 'in-progress' : status,
            progress: finalProgress,
            remarks: remarks.trim() || t.remarks,
        } : t));

        if (isLocalMockEmployeeDashboardEnabled()) {
            toast.success('Progress updated (Local Preview)');
            return;
        }

        try {
            if (isStatusChanging) {
                // Single-request status + completionPercentage update
                await api.patch(`/api/Task/${id}/status`, {
                    newStatus,
                    progressNotes: remarks.trim() || undefined,
                    completionPercentage: finalProgress,
                });
            } else {
                // Progress-only update when status is unchanged
                await api.patch(`/api/Task/${id}/progress`, { completionPercentage: finalProgress });
            }
        } catch (err: any) {
            if (previousTask) {
                setTasks(ts => ts.map(t => t.id === id ? previousTask : t));
            }
            const msg = err?.response?.data?.message || err?.response?.data?.Message || 'Failed to update task progress.';
            throw new Error(msg);
        }
    };

    const { success: toastSuccess, error: toastError } = useToast();

    const handleKanbanMove = async (taskId: string, targetCol: 'todo' | 'in-progress' | 'done') => {
        if (pendingMoveIdsRef.current.has(taskId)) return;
        const task = tasks.find(t => t.id === taskId);
        if (!task) return;

        if (task.status === 'on-hold') {
            toastError('This task is currently On Hold by your coordinator and cannot be moved.');
            return;
        }

        const currentStatus = task.status;

        // FSM rule 1: Moving to To Do
        if (targetCol === 'todo') {
            if (currentStatus === 'pending' || currentStatus === 'assigned') {
                return;
            }
            toastError('Tasks in progress or completed cannot be moved back to To Do.');
            return;
        }

        // FSM rule 2: Moving to In Progress
        if (targetCol === 'in-progress') {
            if (currentStatus === 'in-progress' || currentStatus === 'overdue') {
                return;
            }
            if (currentStatus === 'pending-review' || currentStatus === 'done' || currentStatus === 'completed') {
                toastError('Tasks awaiting review or already approved cannot be moved back to In Progress.');
                return;
            }
            pendingMoveIdsRef.current.add(taskId);
            try {
                const initialProgress = task.progress > 0 ? task.progress : 25;
                await handleSaveProgress(task.id, 'in-progress', initialProgress, task.remarks || '');
                toastSuccess(`Task "${task.name}" moved to In Progress.`);
            } catch (err: any) {
                toastError(err.message || 'Failed to update task status.');
            } finally {
                pendingMoveIdsRef.current.delete(taskId);
            }
            return;
        }

        // FSM rule 3: Moving to Done (Submit for review)
        if (targetCol === 'done') {
            if (currentStatus === 'pending-review' || currentStatus === 'done' || currentStatus === 'completed') {
                return;
            }
            if (currentStatus === 'pending' || currentStatus === 'assigned') {
                toastError('FSM Rule: Cannot jump directly from To Do to Done. Please move the task to In Progress first.');
                return;
            }
            pendingMoveIdsRef.current.add(taskId);
            try {
                await handleSaveProgress(task.id, 'pending-review', 100, task.remarks || '');
                toastSuccess(`Task "${task.name}" submitted for Coordinator review.`);
            } catch (err: any) {
                toastError(err.message || 'Failed to submit task for review.');
            } finally {
                pendingMoveIdsRef.current.delete(taskId);
            }
            return;
        }
    };

    const localMockDashboard = getLocalMockEmployeeDashboard();
    const isUsingLocalDashboardMock = Boolean(localMockDashboard?.LOCAL_MOCK_EMPLOYEE_DASHBOARD_TASKS);
    const dashboardTasks: Task[] = tasks.length > 0
        ? tasks
        : (isUsingLocalDashboardMock ? localMockDashboard.LOCAL_MOCK_EMPLOYEE_DASHBOARD_TASKS : []);

    const activeTaskId = viewingId ?? updatingId;
    const selectedTask = activeTaskId != null
        ? (tasks.find(t => t.id === activeTaskId) ?? dashboardTasks.find(t => t.id === activeTaskId) ?? null)
        : null;
    const viewingTask = null;
    const updatingTask = null;
    const initials = getInitials(user.fullName);

    const pageTitles: Record<NavTab, string> = {
        dashboard: 'My Dashboard',
        'my-tasks': 'My Tasks',
        scorecard: 'My KPI Scorecard',
        'my-teams': 'My Teams',
        profile: 'My Profile',
        activity_logs: 'Activity Logs',
        announcements: 'Announcements',
        notifications: 'Notifications',
        sessions: 'Sessions',
    };

    const today = new Date().toLocaleDateString('en-US', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    });

    return (
        <div className="dashboard-container">

            {/* -- Sidebar -- */}
            <Sidebar
                logoUrl={SpeedexLogo}
                logoText="SPEEDEX"
                navGroups={SIDEBAR_NAV_GROUPS}
                profile={{
                    name: user.fullName || 'Employee',
                    role: toDisplayRole(user.role) || 'Employee',
                    avatarInitials: initials,
                }}
                onProfileClick={() => setActiveTab('profile')}
                onLogout={handleLogout}
            />

            {/* -- Main -- */}
            <main className="main-viewport">
                <GlobalHeader
                    title={pageTitles[activeTab]}
                    breadcrumbs={[{ label: 'Employee' }, { label: pageTitles[activeTab] }]}
                    notifications={mergedHeaderNotifications}
                    profile={{
                        name: user.fullName || 'Employee',
                        role: toDisplayRole(user.role) || 'Employee',
                        avatarInitials: initials,
                    }}
                    onSettings={() => setActiveTab('profile')}
                    onLogout={handleLogout}
                    onViewAllNotifications={() => setActiveTab('notifications')}
                    onNotificationsUpdate={(items) => {
                        // GlobalHeader pushes back the full merged list (derived
                        // pins + real notifications). Keep only the real rows to
                        // avoid duplicating the pins when the list is re-merged.
                        setHeaderNotifications((items as NotificationItem[]).filter(n => {
                            const id = String(n.id ?? '');
                            return !id.startsWith('review-') && !id.startsWith('overdue-');
                        }));
                    }}
                    onNotificationAction={n => {
                        const taskId = n.relatedEntityId
                            || (n as any).relatedTaskId
                            || (n as any).taskId
                            || (typeof n.id === 'string' && (n.id.startsWith('review-') || n.id.startsWith('overdue-'))
                                ? n.id.replace('review-', '').replace('overdue-', '')
                                : null);
                        if (taskId) {
                            setActiveTab('my-tasks');
                            setViewingId(taskId);
                            return;
                        }
                        if (n.relatedEntityType === 'announcement') setActiveTab('announcements');
                        else setActiveTab('notifications');
                    }}
                />

                {selectedTask && (activeTab === 'dashboard' || activeTab === 'my-tasks') ? (
                    <div className="tab-content">
                        <TaskView
                            task={taskToTaskViewTask(selectedTask, user)}
                            backLabel={
                                activeTab === 'dashboard'
                                    ? 'Back to Dashboard'
                                    : 'Back to My Tasks'
                            }
                            breadcrumbRoot={
                                activeTab === 'dashboard'
                                    ? 'Dashboard'
                                    : 'My Tasks'
                            }
                            hideEditButton={true}
                            isEmployeeView={true}
                            onClose={() => { setViewingId(null); setUpdatingId(null); }}
                            employeeProgressContent={
                                <EmployeeProgressCard
                                    task={selectedTask}
                                    onSave={handleSaveProgress}
                                />
                            }
                        />
                    </div>
                ) : (
                    <>
                        {activeTab === 'dashboard' && (
                            <>
                                <div className="dashboard-content" style={{ paddingTop: 0, paddingBottom: 0, marginBottom: 0 }}>
                                    <AnnouncementBanner variant="strip" onNavigateToAnnouncements={() => setActiveTab('announcements')} />
                                </div>
                                <DashboardTab
                                    tasks={dashboardTasks} user={user}
                                    onView={setViewingId} onUpdate={setUpdatingId}
                                    onGoTasks={() => setActiveTab('my-tasks')}
                                    isLocalMock={isUsingLocalDashboardMock}
                                />
                            </>
                        )}

                        {activeTab === 'my-tasks' && (
                            <MyTasksTab
                                tasks={tasks} user={user}
                                viewMode={myTasksViewMode} onViewModeChange={setMyTasksViewMode}
                                loading={tasksLoading} error={tasksError}
                                onView={setViewingId} onUpdate={setUpdatingId}
                                onKanbanMove={handleKanbanMove}
                                onRetry={fetchTasks}
                            />
                        )}
                    </>
                )}
                {activeTab === 'scorecard' && (
                    <EmployeeScorecardView />
                )}
                {activeTab === 'profile' && (
                    <ProfileTab user={user} onUpdateUser={setUser} />
                )}
                {activeTab === 'activity_logs' && (
                    <div className="dashboard-content" style={{ padding: '20px 28px 28px' }}>
                        <DataTable
                            title=""
                            headers={['User ID', 'Action', 'Timestamp', 'Activity Description', 'Affected Record', 'IP Address']}
                            searchQuery={activityLogSearch}
                            onSearchChange={val => setActivityLogSearch(val)}
                            searchPlaceholder="Search by user, action, or record…"
                            filterElements={
                                <>
                                    <select
                                        value={activityLogType}
                                        onChange={e => setActivityLogType(e.target.value)}
                                        style={{ height: 36, borderRadius: 8, border: '1px solid var(--border)', padding: '0 12px', fontSize: 13, outline: 'none', background: '#fff', cursor: 'pointer' }}
                                        aria-label="Filter by action type"
                                    >
                                        <option value="">All Action Types</option>
                                        {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
                                            <option key={value} value={value}>{label}</option>
                                        ))}
                                    </select>
                                    <DateRangePicker
                                        startDate={activityLogDateFrom}
                                        endDate={activityLogDateTo}
                                        onChange={(start, end) => {
                                            setActivityLogDateFrom(start);
                                            setActivityLogDateTo(end);
                                        }}
                                        onClear={() => {
                                            setActivityLogDateFrom('');
                                            setActivityLogDateTo('');
                                        }}
                                        placeholder="Filter by date range…"
                                        ariaLabel="Filter audit logs by date range"
                                    />
                                    {(activityLogSearch || activityLogType || activityLogDateFrom || activityLogDateTo) && (
                                        <button
                                            className="btn btn-sm"
                                            onClick={() => {
                                                setActivityLogSearch('');
                                                setActivityLogType('');
                                                setActivityLogDateFrom('');
                                                setActivityLogDateTo('');
                                            }}
                                            style={{ height: 36, whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}
                                        >
                                            <X size={13} /> Clear Filters
                                        </button>
                                    )}
                                </>
                            }
                            loading={activityLogLoading}
                            emptyMessage="No audit logs found."
                            emptyIcon={<Activity size={24} />}
                            totalRecords={hasActiveActivityLogFilter ? filteredActivityLogs.length : (activityLogTotalRecords || filteredActivityLogs.length)}
                            currentPage={hasActiveActivityLogFilter ? 1 : activityLogPage}
                            totalPages={hasActiveActivityLogFilter ? 1 : activityLogTotalPages}
                            onPageChange={p => fetchActivityLogs(p)}
                        >
                            {filteredActivityLogs.map((log: any) => {
                                const badge = getAuditBadgeStyle(log.actionType ?? '');
                                const displayName = log.actorName || [log.firstName, log.lastName].filter(Boolean).join(' ') || 'System';
                                const shortId = log.userId ? `${String(log.userId).slice(0, 8)}…` : '—';
                                const createdAt = log.timestamp || log.createdAt;
                                const affectedId = log.targetEntityId ? `${String(log.targetEntityId).slice(0, 8)}…` : null;

                                return (
                                    <tr key={log.id || log.activityLogId || `${createdAt}-${log.actionType}`}>
                                        <td style={{ fontSize: 13 }}>
                                            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                                {displayName}
                                                {log.actorRole && (
                                                    <span style={{ fontWeight: 400, color: 'var(--text-secondary)', marginLeft: 4 }}>
                                                        · {log.actorRole}
                                                    </span>
                                                )}
                                            </div>
                                            <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace', marginTop: 2 }}>
                                                {shortId}
                                            </div>
                                        </td>
                                        <td>
                                            <span style={{
                                                display: 'inline-flex', alignItems: 'center', gap: 4,
                                                padding: '3px 10px', borderRadius: 999,
                                                fontSize: '0.72rem', fontWeight: 700,
                                                background: badge.background, color: badge.color,
                                            }}>
                                                {formatActionType(log.actionType)}
                                            </span>
                                        </td>
                                        <td style={{ whiteSpace: 'nowrap' }}>
                                            {createdAt ? (
                                                <>
                                                    <div style={{ fontSize: 13, color: 'var(--text-primary)', fontWeight: 500 }}>
                                                        {new Date(createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                                                    </div>
                                                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 1 }}>
                                                        {new Date(createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                                                    </div>
                                                </>
                                            ) : '—'}
                                        </td>
                                        <td style={{
                                            fontSize: 13,
                                            color: 'var(--text-primary)',
                                            maxWidth: 340,
                                            minWidth: 180,
                                            verticalAlign: 'middle',
                                            wordBreak: 'break-word',
                                            overflowWrap: 'anywhere',
                                            whiteSpace: 'normal',
                                        }}>
                                            <div style={{
                                                fontWeight: 500,
                                                lineHeight: 1.45,
                                                wordBreak: 'break-word',
                                                overflowWrap: 'anywhere',
                                                whiteSpace: 'normal',
                                            }}>
                                                {log.description || '—'}
                                            </div>
                                        </td>
                                        <td style={{ fontSize: 13 }}>
                                            {log.targetEntity ? (
                                                <>
                                                    <div style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
                                                        {log.targetEntity}
                                                    </div>
                                                    {affectedId && (
                                                        <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace', marginTop: 2 }}>
                                                            ID: {affectedId}
                                                        </div>
                                                    )}
                                                </>
                                            ) : (
                                                <span style={{ color: 'var(--text-muted)' }}>—</span>
                                            )}
                                        </td>
                                        <td style={{ fontSize: 12, fontFamily: 'monospace', color: log.ipAddress ? 'var(--text-primary)' : 'var(--text-muted)' }}>
                                            {log.ipAddress || '—'}
                                        </td>
                                    </tr>
                                );
                            })}
                        </DataTable>
                    </div>
                )}
                {activeTab === 'announcements' && (
                    <div className="dashboard-content" style={{ padding: '20px 28px 28px' }}>
                        <AnnouncementsTab canCreate={false} />
                    </div>
                )}
                {activeTab === 'notifications' && (
                    <div className="dashboard-content" style={{ padding: '20px 28px 28px' }}>
                        <NotificationsTab
                            extraNotifications={mergedHeaderNotifications as any}
                            onViewTask={(taskId) => {
                                const found = tasks.find(t => t.id === taskId);
                                setActiveTab('my-tasks');
                                if (found) setViewingId(found.id);
                                else setViewingId(taskId);
                            }}
                        />
                    </div>
                )}
                {activeTab === 'sessions' && (
                    <div className="dashboard-content" style={{ padding: '20px 28px 28px' }}>
                        <SessionsTab hideStatusCards={true} />
                    </div>
                )}
                {activeTab === 'my-teams' && (
                    <div className="dashboard-content emp-my-teams-wrap">
                        <div className="emp-my-teams-header">
                            <div>
                                <h2 className="emp-my-teams-title">My Teams</h2>
                                <p className="emp-my-teams-sub">View the team you belong to, your team leader, and fellow members.</p>
                            </div>
                            <button
                                type="button"
                                className="btn btn-outline btn-sm"
                                onClick={fetchMyTeams}
                                disabled={myTeamsLoading}
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                            >
                                <RefreshCw size={14} className={myTeamsLoading ? 'spin' : ''} />
                                Refresh
                            </button>
                        </div>

                        {myTeamsError && (
                            <div className="emp-my-teams-error">
                                <AlertCircle size={16} />
                                <span>{myTeamsError}</span>
                            </div>
                        )}

                        {myTeamsLoading ? (
                            <div className="card" style={{ padding: 48, display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10 }}>
                                <Loader2 size={20} className="spin" />
                                <span>Loading your team information...</span>
                            </div>
                        ) : myTeams.length === 0 ? (
                            <div className="card" style={{ padding: 48 }}>
                                <EmptyState
                                    icon={<Users size={36} />}
                                    message="You are not assigned to any team yet. Contact your Manager or Team Leader if you need to be added to a team."
                                />
                            </div>
                        ) : (
                            <div className="emp-my-teams-grid">
                                {myTeams.map(team => {
                                    const currentUserId = getTabAuthItem('userId') || getTabAuthItem('accountId') || '';
                                    return (
                                        <div key={team.id} className="card emp-team-card">
                                            <div className="emp-team-card-header">
                                                <div className="emp-team-card-title-row">
                                                    <div className="emp-team-icon">
                                                        <Users size={18} />
                                                    </div>
                                                    <div>
                                                        <h3 className="emp-team-name">{team.name}</h3>
                                                        <div className="emp-team-meta">
                                                            {team.departmentName && (
                                                                <span className="emp-team-dept">
                                                                    <Building2 size={12} /> {team.departmentName}
                                                                </span>
                                                            )}
                                                            <span className="emp-team-count">
                                                                <Users size={12} /> {team.memberCount} {team.memberCount === 1 ? 'Member' : 'Members'}
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>
                                                <span className={`emp-team-status ${team.isActive ? 'active' : 'inactive'}`}>
                                                    {team.isActive ? 'Active' : 'Inactive'}
                                                </span>
                                            </div>

                                            {team.description && (
                                                <p className="emp-team-desc">{team.description}</p>
                                            )}

                                            {team.teamLeaderName && (
                                                <div className="emp-team-leader-bar">
                                                    <Award size={14} />
                                                    <span>Team Leader: <strong>{team.teamLeaderName}</strong></span>
                                                </div>
                                            )}

                                            <div className="emp-team-members-section">
                                                <div className="emp-team-members-label">Team Members ({team.members.length})</div>
                                                <div className="emp-team-members-grid">
                                                    {team.members.map(member => {
                                                        const isLeader = member.isLeader || (team.teamLeaderId && member.userId === team.teamLeaderId);
                                                        const isSelf = (currentUserId && member.userId === currentUserId) || (user.employeeId && member.employeeNumber === user.employeeId);
                                                        const memberInitials = member.fullName.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase();
                                                        return (
                                                            <div key={member.userId} className={`emp-team-member-item${isSelf ? ' is-self' : ''}`}>
                                                                <div className="emp-team-member-avatar">{memberInitials}</div>
                                                                <div className="emp-team-member-info">
                                                                    <div className="emp-team-member-name">
                                                                        <span>{member.fullName}</span>
                                                                        {isSelf && <span className="emp-team-badge self">You</span>}
                                                                        {isLeader && <span className="emp-team-badge leader">Leader</span>}
                                                                    </div>
                                                                    <div className="emp-team-member-sub">
                                                                        {member.employeeNumber ? `#${member.employeeNumber}` : ''}
                                                                        {member.employeeNumber && member.role ? ' · ' : ''}
                                                                        {member.role || 'Member'}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}
            </main>

            {/* -- Modals -- */}
            {viewingTask && (
                <TaskDetail
                    task={viewingTask}
                    onUpdate={() => { setUpdatingId(viewingTask.id); setViewingId(null); }}
                    onClose={() => setViewingId(null)}
                />
            )}
            {updatingTask && (
                <ProgressModal
                    task={updatingTask}
                    onSave={handleSaveProgress}
                    onClose={() => setUpdatingId(null)}
                />
            )}
        </div>
    );
}
